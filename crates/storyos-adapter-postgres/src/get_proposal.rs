use storyos_application::{
    BlockProposalRecord, ProjectReadError, ProjectScope, ProposalOperationRecord, ProposalReader,
};
use storyos_core::{
    ExactRevisionTexts, ManuscriptBlock, RevisionComparisonAccess, inspect_revision_comparison,
};

use super::{PostgresProjectReader, read_error, set_scope};

impl ProposalReader for PostgresProjectReader {
    async fn read_proposal(
        &self,
        scope: &ProjectScope,
        proposal_id: &str,
    ) -> Result<Option<BlockProposalRecord>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let row = transaction
            .query_opt(
                "SELECT proposal.proposal_id::text, proposal.kind, revision.revision_id::text,
                        revision.generation, COALESCE(failure.validation, revision.validation), revision.closure,
                        operation.operation_id::text, operation.resolution,
                        proposal.chapter_id::text, proposal.manuscript_block_id::text,
                        revision.base_authoritative_revision_id::text,
                        operation.reservation_state, revision.candidate_text,
                        proposal.source_run_id::text, proposal.source_decision_id::text,
                        receipt.validation_receipt_id::text, receipt.result,
                        failure.conflict_id::text,
                        failure.condition_kind,
                        jsonb_build_object(
                          'kind','agent_run_decision','run_id',proposal.source_run_id::text,
                          'decision_id',proposal.source_decision_id::text)::text,
                        proposal.bundle_policy
                   FROM storyos.proposals AS proposal
                   JOIN storyos.proposal_heads AS head
                     ON (head.owner_user_id, head.project_id, head.proposal_id) =
                        (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                   JOIN storyos.proposal_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                         revision.revision_id) =
                        (head.owner_user_id, head.project_id, head.proposal_id,
                         head.current_revision_id)
                   JOIN LATERAL (
                     SELECT operation.operation_id, operation.resolution, operation.reservation_state
                       FROM storyos.proposal_operations AS operation
                      WHERE (operation.owner_user_id, operation.project_id, operation.proposal_id) =
                            (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                      ORDER BY operation.operation_id
                      LIMIT 1
                   ) AS operation ON true
                   LEFT JOIN storyos.proposal_validation_conditions AS failure
                     ON (failure.owner_user_id, failure.project_id, failure.proposal_id,
                         failure.proposal_revision_id) =
                        (revision.owner_user_id, revision.project_id, revision.proposal_id, revision.revision_id)
                   LEFT JOIN storyos.validation_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id, receipt.proposal_id,
                         receipt.proposal_revision_id) =
                        (revision.owner_user_id, revision.project_id, revision.proposal_id,
                         revision.revision_id)
                  WHERE proposal.owner_user_id = $1::text::uuid
                    AND proposal.project_id = $2::text::uuid
                    AND proposal.proposal_id = $3::text::uuid",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &proposal_id,
                ],
            )
            .await
            .map_err(read_error)?;
        let unavailable = crate::validation_history::unavailable_revisions(&transaction, scope)
            .await
            .map_err(read_error)?;
        if row
            .as_ref()
            .is_some_and(|row| unavailable.contains(&row.get::<_, String>(2)))
        {
            return Err(ProjectReadError::unavailable(std::io::Error::other(
                "the validation history of the Proposal Revision is unavailable",
            )));
        }
        let latest_acceptance_refusal =
            crate::acceptance_refusal::read_latest_refusal(&transaction, scope, proposal_id)
                .await?;
        let operations = read_operations(&transaction, scope, proposal_id).await?;
        let base_block = match row.as_ref() {
            Some(row) => {
                load_exact_base_block(
                    &transaction,
                    scope,
                    &row.get::<_, String>(8),
                    &row.get::<_, String>(10),
                    &row.get::<_, String>(9),
                )
                .await?
            }
            None => None,
        };
        transaction.commit().await.map_err(read_error)?;
        row.map(|row| {
            Ok(BlockProposalRecord {
                project_scope: scope.clone(),
                proposal_id: row.get(0),
                kind: row.get(1),
                revision_id: row.get(2),
                generation: row.get(3),
                validation: row.get(4),
                closure: row.get(5),
                operation_id: row.get(6),
                operation_resolution: row.get(7),
                operations,
                bundle_policy: row.get(/*idx*/ 20),
                chapter_id: row.get(8),
                manuscript_block_id: row.get(9),
                base_authoritative_revision_id: row.get(10),
                reservation_state: row.get(11),
                candidate_text: row.get(12),
                source: serde_json::from_str(&row.get::<_, String>(/*idx*/ 19))
                    .map_err(ProjectReadError::unavailable)?,
                validation_receipt_id: row.get(15),
                validation_receipt_result: row.get(16),
                condition_refs: row.get::<_, Option<String>>(17).into_iter().collect(),
                source_condition: source_condition(
                    row.get::<_, Option<String>>(18),
                    row.get::<_, Option<String>>(17),
                ),
                latest_acceptance_refusal,
                revision_comparison: bound_comparison(
                    &row.get::<_, String>(1),
                    &row.get::<_, String>(2),
                    &row.get::<_, String>(6),
                    &row.get::<_, String>(10),
                    &row.get::<_, String>(12),
                    base_block.as_ref(),
                ),
            })
        })
        .transpose()
    }
}

fn source_condition(
    condition_kind: Option<String>,
    conflict_id: Option<String>,
) -> storyos_contracts::ProposalSourceConditionInspect {
    match (condition_kind.as_deref(), conflict_id) {
        (Some("proposal_conflict"), Some(proposal_conflict_ref)) => {
            storyos_contracts::ProposalSourceConditionInspect::ProposalConflict {
                proposal_conflict_ref,
            }
        }
        (Some("proposal_recovery_conflict"), Some(proposal_recovery_conflict_ref)) => {
            storyos_contracts::ProposalSourceConditionInspect::ProposalRecoveryConflict {
                proposal_recovery_conflict_ref,
            }
        }
        _ => storyos_contracts::ProposalSourceConditionInspect::Absent,
    }
}

async fn read_operations(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    proposal_id: &str,
) -> Result<Vec<ProposalOperationRecord>, ProjectReadError> {
    let rows = client
        .query(
            "SELECT operation.operation_id::text, operation.manuscript_block_id::text, operation.resolution,
                    operation.reservation_state, operation.candidate_text, operation.operation_kind,
                    CASE WHEN proposal.kind = 'reversal' THEN '' ELSE COALESCE((
                      -- The latest settled Decision that records the Operation: the call that opened it,
                      -- a growth that joined it, or a revision. A Derived copy has the same Operation ID.
                      SELECT location ->> 'explanation'
                        FROM storyos.model_attempts AS attempt,
                             jsonb_array_elements(attempt.payload #> '{proposed_edit,locations}') AS location
                       WHERE (attempt.owner_user_id, attempt.project_id) =
                             (operation.owner_user_id, operation.project_id)
                         AND attempt.decision_id IS NOT NULL
                         AND attempt.run_id IN (
                           SELECT holder_proposal.source_run_id
                             FROM storyos.proposal_operations AS holder
                             JOIN storyos.proposals AS holder_proposal USING (owner_user_id, project_id, proposal_id)
                            WHERE (holder.owner_user_id, holder.project_id, holder.operation_id) =
                                  (operation.owner_user_id, operation.project_id, operation.operation_id)
                           UNION
                           SELECT generation.run_id
                             FROM storyos.proposal_operations AS holder
                             JOIN storyos.proposal_generations AS generation USING (owner_user_id, project_id, proposal_id)
                            WHERE (holder.owner_user_id, holder.project_id, holder.operation_id) =
                                  (operation.owner_user_id, operation.project_id, operation.operation_id))
                         AND location #>> '{outcome,operation_id}' = operation.operation_id::text
                       ORDER BY attempt.model_attempt_id DESC
                       LIMIT 1), '') END
               FROM storyos.proposal_operations AS operation
               JOIN storyos.proposals AS proposal USING (owner_user_id, project_id, proposal_id)
              WHERE operation.owner_user_id = $1::text::uuid
                AND operation.project_id = $2::text::uuid
                AND operation.proposal_id = $3::text::uuid
              ORDER BY operation.operation_id",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &proposal_id,
            ],
        )
        .await
        .map_err(read_error)?;
    rows.into_iter()
        .map(|row| {
            Ok(ProposalOperationRecord {
                kind: storyos_core::ProposalOperationKind::from_code(row.get(/*idx*/ 5))
                    .ok_or_else(|| {
                        ProjectReadError::unavailable(std::io::Error::other(
                            "the Proposal Operation has an unknown kind",
                        ))
                    })?,
                candidate_text: row.get(/*idx*/ 4),
                operation_id: row.get(0),
                manuscript_block_id: row.get(1),
                resolution: row.get(2),
                reservation_state: row.get(3),
                explanation: row.get(/*idx*/ 6),
            })
        })
        .collect()
}

async fn load_exact_base_block(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    chapter_id: &str,
    base_revision_id: &str,
    manuscript_block_id: &str,
) -> Result<Option<ManuscriptBlock>, ProjectReadError> {
    let row = client
        .query_opt(
            "SELECT convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_revisions AS revision
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE revision.owner_user_id = $1::text::uuid
                AND revision.project_id = $2::text::uuid
                AND revision.manuscript_object_id = $3::text::uuid
                AND revision.revision_id = $4::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
                &base_revision_id,
            ],
        )
        .await
        .map_err(read_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let body: String = row.get(0);
    let blocks = crate::manuscript_block::load_revision_blocks(
        client,
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        chapter_id,
        base_revision_id,
        &body,
    )
    .await
    .map_err(read_error)?;
    Ok(blocks
        .into_iter()
        .find(|block| block.manuscript_block_id == manuscript_block_id))
}

fn bound_comparison(
    kind: &str,
    revision_id: &str,
    operation_id: &str,
    base_revision_id: &str,
    candidate_text: &str,
    block: Option<&ManuscriptBlock>,
) -> Option<storyos_core::RevisionComparison> {
    let base_text = match kind {
        "block_edit" | "reversal" => block?.text.clone(),
        _ => return None,
    };
    inspect_revision_comparison(
        RevisionComparisonAccess::SameScope,
        &ExactRevisionTexts {
            base_revision_id: base_revision_id.to_owned(),
            candidate_revision_id: revision_id.to_owned(),
            operation_id: operation_id.to_owned(),
            base_text,
            candidate_text: candidate_text.to_owned(),
        },
    )
}
