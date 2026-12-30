use storyos_application::{
    BlockProposalRecord, ProjectReadError, ProjectScope, ProposalOperationRecord,
};
use storyos_core::{
    ExactRevisionTexts, ManuscriptBlock, RevisionComparisonAccess, inspect_revision_comparison,
};

use super::{PostgresProjectReader, read_error, set_scope};
use crate::validation_history::{HistoryExtent, history_is_damaged};

impl PostgresProjectReader {
    /// One current Block Proposal as the author sees it. A Proposal of another Project or User reads
    /// as `None`.
    pub async fn open_proposal(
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
        let present = HistoryExtent::PresentRevision(proposal_id);
        if history_is_damaged(&transaction, scope, present)
            .await
            .map_err(read_error)?
        {
            return Err(ProjectReadError::unavailable(std::io::Error::other(
                "the validation history of the Proposal Revision is unavailable",
            )));
        }
        let latest_acceptance_refusal =
            crate::acceptance_refusal::read_latest_refusal(&transaction, scope, proposal_id)
                .await?;
        let base_blocks = match row.as_ref() {
            Some(row) => {
                load_exact_base_blocks(
                    &transaction,
                    scope,
                    &row.get::<_, String>(8),
                    &row.get::<_, String>(10),
                )
                .await?
            }
            None => Vec::new(),
        };
        let mut operations =
            read_operations(&transaction, scope, proposal_id, &base_blocks).await?;
        transaction.commit().await.map_err(read_error)?;
        row.map(|row| {
            let kind: String = row.get(1);
            // A version of a turn took such an Operation out of the open Proposal (ADR 0139).
            if row.get::<_, &str>(5) == "open" {
                operations.retain(|operation| {
                    operation.resolution != "pending" || operation.reservation_state != "resolved"
                });
            }
            // A Reversal Proposal undoes an Acceptance, so the explanation of the source Decision
            // is not its reason.
            if kind == "reversal" {
                for operation in &mut operations {
                    operation.explanation.clear();
                    operation.text_run_id = None;
                }
            }
            Ok(BlockProposalRecord {
                proposal_id: row.get(0),
                kind,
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
                    base_block(&base_blocks, &row.get::<_, String>(9)),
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
    base_blocks: &[ManuscriptBlock],
) -> Result<Vec<ProposalOperationRecord>, ProjectReadError> {
    let rows = client
        .query(
            "WITH RECURSIVE holder AS (
               -- Each Proposal with an Operation of this Proposal: this one, and its source or its Derived copies.
               SELECT DISTINCT other.proposal_id
                 FROM storyos.proposal_operations AS own
                 JOIN storyos.proposal_operations AS other USING (owner_user_id, project_id, operation_id)
                WHERE own.owner_user_id = $1::text::uuid AND own.project_id = $2::text::uuid
                  AND own.proposal_id = $3::text::uuid
             ), chain AS (
               -- The Revisions of each holder, from its head through its parents.
               SELECT head.proposal_id, head.current_revision_id AS revision_id, 0 AS depth
                 FROM storyos.proposal_heads AS head
                WHERE head.owner_user_id = $1::text::uuid AND head.project_id = $2::text::uuid
                  AND head.proposal_id IN (SELECT proposal_id FROM holder)
               UNION ALL
               SELECT revision.proposal_id, revision.parent_revision_id, chain.depth + 1
                 FROM chain
                 JOIN storyos.proposal_revisions AS revision
                   ON revision.owner_user_id = $1::text::uuid AND revision.project_id = $2::text::uuid
                  AND (revision.proposal_id, revision.revision_id) = (chain.proposal_id, chain.revision_id)
                WHERE revision.parent_revision_id IS NOT NULL
             ), run AS (
               SELECT proposal.source_run_id AS run_id FROM storyos.proposals AS proposal
                WHERE proposal.owner_user_id = $1::text::uuid AND proposal.project_id = $2::text::uuid
                  AND proposal.proposal_id IN (SELECT proposal_id FROM holder)
               UNION
               SELECT generation.run_id FROM storyos.proposal_generations AS generation
                WHERE generation.owner_user_id = $1::text::uuid AND generation.project_id = $2::text::uuid
                  AND generation.proposal_id IN (SELECT proposal_id FROM holder)
             ), location AS (
               -- Each location of a settled Decision of these Runs, in both stored forms.
               SELECT item #>> '{outcome,operation_id}' AS operation_id,
                      item #>> '{outcome,revision_id}' AS revision_id, item ->> 'explanation' AS explanation,
                      attempt.run_id, attempt.decision_position, attempt.model_attempt_id, item_index
                 FROM storyos.model_attempts AS attempt,
                      jsonb_array_elements(COALESCE(attempt.payload #> '{decision,locations}', '[]'::jsonb)
                                           || COALESCE(attempt.payload #> '{proposed_edit,locations}', '[]'::jsonb))
                        WITH ORDINALITY AS located(item, item_index)
                WHERE attempt.owner_user_id = $1::text::uuid AND attempt.project_id = $2::text::uuid
                  AND attempt.run_id IN (SELECT run_id FROM run)
                  AND attempt.dispatch_state = 'settled' AND attempt.decision_id IS NOT NULL
                  -- A version of the turn took this change back (ADR 0139).
                  AND NOT COALESCE(attempt.payload #> '{proposed_edit,put_back}', '{}'::jsonb)
                          ? COALESCE(item #>> '{outcome,operation_id}', '')
                  AND (attempt.payload ? 'proposed_edit' OR attempt.payload #> '{decision,locations}' IS NOT NULL)
             ), latest AS (
               -- The Decision of the Revision nearest the head: of this Proposal first, then of the other holders.
               -- In one Revision, the later Decision of its Run and the later location of its payload.
               SELECT DISTINCT ON (location.operation_id) location.operation_id, location.explanation,
                      location.run_id, chain.proposal_id, chain.depth
                 FROM location JOIN chain ON chain.revision_id::text = location.revision_id
                ORDER BY location.operation_id, chain.proposal_id <> $3::text::uuid, chain.depth, chain.proposal_id,
                         location.decision_position DESC, location.item_index DESC, location.model_attempt_id DESC
             )
             SELECT operation.operation_id::text, operation.manuscript_block_id::text, operation.resolution,
                    operation.reservation_state, operation.candidate_text, operation.operation_kind,
                    COALESCE(latest.explanation, ''),
                    CASE WHEN operation.resolution = 'pending' AND latest.proposal_id = operation.proposal_id
                          AND NOT EXISTS (
                            SELECT 1 FROM chain JOIN storyos.proposal_revisions AS edit
                              ON edit.owner_user_id = $1::text::uuid AND edit.project_id = $2::text::uuid
                             AND (edit.proposal_id, edit.revision_id) = (chain.proposal_id, chain.revision_id)
                             WHERE chain.proposal_id = operation.proposal_id AND chain.depth < latest.depth
                               AND edit.edited_operation_id = operation.operation_id)
                    THEN latest.run_id::text END
               FROM storyos.proposal_operations AS operation
               LEFT JOIN latest ON latest.operation_id = operation.operation_id::text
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
                base_text: base_block(base_blocks, &row.get::<_, String>(1))
                    .map(|block| block.text.clone()),
                operation_id: row.get(0),
                manuscript_block_id: row.get(1),
                resolution: row.get(2),
                reservation_state: row.get(3),
                explanation: row.get(/*idx*/ 6),
                text_run_id: row.get(/*idx*/ 7),
            })
        })
        .collect()
}

fn base_block<'a>(
    blocks: &'a [ManuscriptBlock],
    manuscript_block_id: &str,
) -> Option<&'a ManuscriptBlock> {
    blocks
        .iter()
        .find(|block| block.manuscript_block_id == manuscript_block_id)
}

/// The Blocks of the base Revision, or none when the Chapter does not have that Revision.
async fn load_exact_base_blocks(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    chapter_id: &str,
    base_revision_id: &str,
) -> Result<Vec<ManuscriptBlock>, ProjectReadError> {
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
        return Ok(Vec::new());
    };
    let body: String = row.get(0);
    crate::manuscript_block::load_revision_blocks(
        client,
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        chapter_id,
        base_revision_id,
        &body,
    )
    .await
    .map_err(read_error)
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
