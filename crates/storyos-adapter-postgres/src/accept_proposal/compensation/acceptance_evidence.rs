//! The facts of an applied Acceptance that its Author Undo reads (ADR 0076, ADR 0116).

use storyos_application::ProjectCommandError;

use super::{
    AcceptanceFacts, LoadedAcceptance, database_error, evidence_usable, reservation_blocked,
};
use crate::undo_compensation::UndoRequest;

pub(super) async fn enrich(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    mut loaded: LoadedAcceptance,
) -> Result<LoadedAcceptance, ProjectCommandError> {
    let Some(row) = client
        .query_opt(
            concat!("SELECT acceptance.acceptance_receipt_id::text,
                    acceptance.proposal_id::text,
                    acceptance.proposal_revision_id::text,
                    revision.candidate_text,
                    proposal.manuscript_block_id::text,
                    CASE WHEN current_revision.closure = 'open'
                         THEN head.current_revision_id::text END,
                    COALESCE((SELECT array_agg(selected.id::text)
                                FROM unnest(acceptance.selected_operation_ids) AS selected(id)),
                             ARRAY[]::text[]),
                    COALESCE((SELECT array_agg(operation.manuscript_block_id::text)
                                FROM storyos.proposal_operations AS operation
                               WHERE operation.owner_user_id = acceptance.owner_user_id
                                 AND operation.project_id = acceptance.project_id
                                 AND operation.proposal_id = acceptance.proposal_id
                                 AND operation.operation_id = ANY (acceptance.selected_operation_ids)),
                             ARRAY[]::text[]),
                    COALESCE((SELECT array_agg(operation.manuscript_block_id::text)
                                FROM storyos.proposal_operations AS operation
                               WHERE operation.owner_user_id = acceptance.owner_user_id
                                 AND operation.project_id = acceptance.project_id
                                 AND operation.proposal_id = acceptance.proposal_id
                                 AND operation.operation_id = ANY (acceptance.selected_operation_ids)
                                 AND operation.operation_kind = 'removal'),
                             ARRAY[]::text[]),
                    current_envelope.payload_digest,
                    convert_from(current_payload.canonical_bytes, 'UTF8'),
                    prior_envelope.payload_digest,
                    EXISTS (SELECT 1 FROM ", crate::agent_run_path::turn_versions!(
                                "proposal.owner_user_id", "proposal.project_id", "proposal.source_run_id"),
                            " AS later WHERE later.run_id > proposal.source_run_id)
               FROM storyos.author_action_entries AS action
               JOIN storyos.domain_receipts AS receipt
                 ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                    (action.owner_user_id, action.project_id, action.receipt_id)
               JOIN storyos.acceptance_receipts AS acceptance
                 ON (acceptance.owner_user_id, acceptance.project_id, acceptance.acceptance_receipt_id) =
                    (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
               JOIN storyos.proposals AS proposal
                 ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                    (acceptance.owner_user_id, acceptance.project_id, acceptance.proposal_id)
               JOIN storyos.proposal_heads AS head
                 ON (head.owner_user_id, head.project_id, head.proposal_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.proposal_id, revision.revision_id) =
                    (acceptance.owner_user_id, acceptance.project_id, acceptance.proposal_id,
                     acceptance.proposal_revision_id)
               JOIN storyos.proposal_revisions AS current_revision
                 ON (current_revision.owner_user_id, current_revision.project_id,
                     current_revision.proposal_id, current_revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
               LEFT JOIN storyos.authoritative_revision_envelopes AS current_envelope
                 ON (current_envelope.owner_user_id, current_envelope.project_id,
                     current_envelope.manuscript_object_id, current_envelope.revision_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id,
                     $5::text::uuid)
               LEFT JOIN storyos.authoritative_revision_envelopes AS prior_envelope
                 ON (prior_envelope.owner_user_id, prior_envelope.project_id,
                     prior_envelope.manuscript_object_id, prior_envelope.revision_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id,
                     $4::text::uuid)
               LEFT JOIN storyos.authoritative_revisions AS current_authoritative
                 ON (current_authoritative.owner_user_id, current_authoritative.project_id,
                     current_authoritative.manuscript_object_id, current_authoritative.revision_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id, $5::text::uuid)
               LEFT JOIN storyos.authoritative_payloads AS current_payload
                 ON (current_payload.owner_user_id, current_payload.project_id, current_payload.payload_id) =
                    (current_authoritative.owner_user_id, current_authoritative.project_id,
                     current_authoritative.payload_id)
              WHERE action.owner_user_id = $1::text::uuid
                AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
                AND action.disposition = 'forward'
                AND receipt.command_kind = 'acceptProposal'"),
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &loaded.revision.sequence.to_string(),
                &loaded.revision.prior_revision_id,
                &loaded.revision.current_head_revision_id,
            ],
        )
        .await
        .map_err(database_error)?
    else {
        return Ok(loaded);
    };
    let proposal_id: String = row.get(/*idx*/ 1);
    let proposal_revision_id: String = row.get(/*idx*/ 2);
    let reopening_head_revision_id = match row.get::<_, Option<String>>(/*idx*/ 5) {
        Some(head)
            if head == proposal_revision_id
                || only_rejections_undone(
                    client,
                    command,
                    &proposal_id,
                    &head,
                    &proposal_revision_id,
                )
                .await? =>
        {
            Some(head)
        }
        _ => None,
    };
    let block_ids: Vec<String> = row.get(/*idx*/ 7);
    let facts = AcceptanceFacts {
        acceptance_receipt_id: row.get(/*idx*/ 0),
        proposal_id,
        proposal_revision_id,
        candidate_text: row.get(/*idx*/ 3),
        manuscript_block_id: row.get(/*idx*/ 4),
        reopening_head_revision_id,
        source_run_replaced: row.get(/*idx*/ 12),
        selected_operation_ids: row.get(/*idx*/ 6),
        reservation_blocked: reservation_blocked(client, command, &block_ids).await?,
        block_ids,
        removed_block_ids: row.get(/*idx*/ 8),
    };
    loaded.prior_blocks = crate::manuscript_block::load_revision_blocks(
        client,
        command.project_scope.owner_user_id.as_ref(),
        command.project_scope.project_id.as_ref(),
        &loaded.revision.chapter_id,
        &loaded.revision.prior_revision_id,
        loaded.revision.prior_payload.as_deref().unwrap_or_default(),
    )
    .await
    .map_err(database_error)?;
    let current_envelope = row.get::<_, Option<String>>(/*idx*/ 9);
    let current_payload = row.get::<_, Option<String>>(/*idx*/ 10);
    let prior_envelope = row.get::<_, Option<String>>(/*idx*/ 11);
    loaded.prior_evidence_usable = evidence_usable(
        client,
        command,
        &loaded,
        &facts,
        current_envelope,
        prior_envelope,
        current_payload,
    )
    .await?;
    loaded.prior_members_mismatch =
        prior_members_mismatch(client, command, &loaded, &facts.removed_block_ids).await?;
    loaded.facts = Some(facts);
    Ok(loaded)
}

/// Whether each Revision from the head back to the accepted Revision is the one that the Undo of a
/// Rejection appended (ADR 0157).
async fn only_rejections_undone(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    proposal_id: &str,
    head_revision_id: &str,
    accepted_revision_id: &str,
) -> Result<bool, ProjectCommandError> {
    Ok(client
        .query_one(
            "WITH RECURSIVE undone(revision_id) AS (
               SELECT $4::text::uuid
               UNION ALL
               SELECT appended.parent_revision_id
                 FROM undone
                 JOIN storyos.proposal_revisions AS appended
                   ON appended.owner_user_id = $1::text::uuid
                  AND appended.project_id = $2::text::uuid
                  AND appended.proposal_id = $3::text::uuid
                  AND appended.revision_id = undone.revision_id
                WHERE undone.revision_id <> $5::text::uuid
                  AND EXISTS (
                    SELECT 1 FROM storyos.proposal_rejection_receipts AS rejection
                      JOIN storyos.author_action_entries AS source
                        ON (source.owner_user_id, source.project_id, source.receipt_id) =
                           (rejection.owner_user_id, rejection.project_id,
                            rejection.rejection_receipt_id)
                      JOIN storyos.author_action_entries AS undo
                        ON (undo.owner_user_id, undo.project_id,
                            undo.compensated_source_sequence) =
                           (source.owner_user_id, source.project_id,
                            source.author_action_sequence)
                       AND undo.disposition = 'compensation'
                      JOIN storyos.domain_receipts AS receipt
                        ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                           (undo.owner_user_id, undo.project_id, undo.receipt_id)
                     WHERE (rejection.owner_user_id, rejection.project_id, rejection.proposal_id) =
                           (appended.owner_user_id, appended.project_id, appended.proposal_id)
                       AND receipt.result_payload->>'proposal_revision_id' =
                           appended.revision_id::text)
             )
             SELECT EXISTS (SELECT 1 FROM undone WHERE revision_id = $5::text::uuid)",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &proposal_id,
                &head_revision_id,
                &accepted_revision_id,
            ],
        )
        .await
        .map_err(database_error)?
        .get(/*idx*/ 0))
}

/// Whether the ordered member Blocks of the prior Revision are not the ordered Blocks of its
/// stored payload. Only an Acceptance with a removal and a loaded prior payload reads them.
async fn prior_members_mismatch(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    loaded: &LoadedAcceptance,
    removed_block_ids: &[String],
) -> Result<bool, ProjectCommandError> {
    let Some(prior_payload) = &loaded.revision.prior_payload else {
        return Ok(false);
    };
    if removed_block_ids.is_empty() {
        return Ok(false);
    }
    let members: Vec<String> = client
        .query(
            "SELECT manuscript_block_id::text FROM storyos.manuscript_revision_members
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = $3::text::uuid AND revision_id = $4::text::uuid
              ORDER BY block_order",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &loaded.revision.chapter_id,
                &loaded.revision.prior_revision_id,
            ],
        )
        .await
        .map_err(database_error)?
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
    // The Revision reader gives no Block when the members and the payload disagree.
    Ok(crate::manuscript_block::blocks_from_stored_payload(prior_payload, &members).is_empty())
}
