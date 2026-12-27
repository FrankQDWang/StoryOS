//! The facts of an applied Acceptance that its Author Undo reads (ADR 0076, ADR 0116).

use std::collections::{HashMap, HashSet};

use storyos_application::ProjectCommandError;

use super::{AcceptanceFacts, FirstOperation, LoadedAcceptance};
use crate::author_edit::{ObservedProseFrontier, load_revision_evidence, sha256_hex};
use crate::command_sequence::unavailable;
use crate::manuscript_block::blocks_from_stored_payload;
use crate::statement_cache::Client;
use crate::undo_compensation::UndoRequest;

/// Reads the evidence of the Acceptance at `sequence` in one group.
pub(super) async fn load_acceptance(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<LoadedAcceptance>, ProjectCommandError> {
    let (revision, accepted, only_rejections_undone, members) = tokio::join!(
        biased;
        load_revision_evidence(client, command, sequence),
        read_accepted(client, command, sequence),
        only_rejections_undone(client, command, sequence),
        read_members(client, command, sequence),
    );
    let revision = revision?;
    let (accepted, only_rejections_undone, members) =
        (accepted?, only_rejections_undone?, members?);
    Ok(revision.map(|revision| {
        loaded(
            revision,
            accepted.as_ref(),
            only_rejections_undone,
            &members,
        )
    }))
}

fn loaded(
    revision: ObservedProseFrontier,
    accepted: Option<&tokio_postgres::Row>,
    only_rejections_undone: bool,
    members: &HashMap<String, Vec<String>>,
) -> LoadedAcceptance {
    let members = |revision_id: &str| members.get(revision_id).map_or(&[][..], Vec::as_slice);
    let prior_members = members(&revision.prior_revision_id);
    let prior_ids: HashSet<&String> = prior_members.iter().collect();
    let resulting_members = members(&revision.resulting_revision_id);
    let mut loaded = LoadedAcceptance {
        prior_evidence_usable: false,
        split_added_blocks: resulting_members
            .iter()
            .any(|block_id| !prior_ids.contains(block_id)),
        prior_members_mismatch: false,
        // The reader gives no Block when the members and the payload disagree.
        prior_blocks: (revision.prior_payload.as_deref())
            .map(|payload| blocks_from_stored_payload(payload, prior_members))
            .unwrap_or_default(),
        facts: None,
        revision,
    };
    let Some(row) = accepted else {
        return loaded;
    };
    let first_operation = row
        .get::<_, Option<String>>(/*idx*/ 14)
        .zip(row.get(/*idx*/ 15))
        .zip(row.get(/*idx*/ 16));
    let block_ids: Vec<String> = row.get(/*idx*/ 7);
    let facts = AcceptanceFacts {
        acceptance_receipt_id: row.get(/*idx*/ 0),
        proposal_id: row.get(/*idx*/ 1),
        proposal_revision_id: row.get(/*idx*/ 2),
        candidate_text: row.get(/*idx*/ 3),
        manuscript_block_id: row.get(/*idx*/ 4),
        reopening_head_revision_id: row
            .get::<_, Option<String>>(/*idx*/ 5)
            .filter(|_| only_rejections_undone),
        source_run_replaced: row.get(/*idx*/ 12),
        selected_operation_ids: row.get(/*idx*/ 6),
        reservation_blocked: block_ids.is_empty() || row.get(/*idx*/ 13),
        block_ids,
        removed_block_ids: row.get(/*idx*/ 8),
        first_operation: first_operation.map(|((operation_id, block_id), candidate_text)| {
            FirstOperation {
                operation_id,
                manuscript_block_id: block_id,
                candidate_text,
            }
        }),
    };
    loaded.prior_evidence_usable = evidence_usable(
        &loaded,
        &facts,
        row.get(/*idx*/ 9),
        row.get(/*idx*/ 10),
        row.get(/*idx*/ 11),
        members(&loaded.revision.current_head_revision_id),
    );
    loaded.prior_members_mismatch = !facts.removed_block_ids.is_empty()
        && loaded.revision.prior_payload.is_some()
        && loaded.prior_blocks.is_empty();
    loaded.facts = Some(facts);
    loaded
}

fn evidence_usable(
    loaded: &LoadedAcceptance,
    facts: &AcceptanceFacts,
    current_envelope: Option<&str>,
    current_payload: Option<&str>,
    prior_envelope: Option<&str>,
    current_members: &[String],
) -> bool {
    let revision = &loaded.revision;
    // A stored empty Chapter payload is usable prior evidence.
    let (Some(prior_payload), Some(current_payload)) =
        (revision.prior_payload.as_deref(), current_payload)
    else {
        return false;
    };
    if facts.block_ids.is_empty() || !digest_agrees(prior_payload, prior_envelope) {
        return false;
    }
    if revision.current_head_revision_id == revision.resulting_revision_id {
        return current_envelope == Some(sha256_hex(current_payload.as_bytes()).as_str());
    }
    if !digest_agrees(current_payload, current_envelope) {
        return false;
    }
    let current_blocks = blocks_from_stored_payload(current_payload, current_members);
    // A Block that the Acceptance removed is not on a Head that restores it (ADR 0116).
    facts.block_ids.iter().all(|block_id| {
        (loaded.prior_blocks.iter()).any(|block| &block.manuscript_block_id == block_id)
            && (facts.removed_block_ids.contains(block_id)
                || current_blocks
                    .iter()
                    .any(|block| &block.manuscript_block_id == block_id))
    })
}

fn digest_agrees(payload: &str, envelope: Option<&str>) -> bool {
    envelope.is_none_or(|digest| sha256_hex(payload.as_bytes()) == digest)
}

async fn read_accepted(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<tokio_postgres::Row>, ProjectCommandError> {
    client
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
                            " AS later WHERE later.run_id > proposal.source_run_id),
                    EXISTS (SELECT 1 FROM storyos.proposal_operations AS accepted
                              JOIN storyos.proposal_operations AS reservation
                                ON (reservation.owner_user_id, reservation.project_id,
                                    reservation.manuscript_block_id) =
                                   (accepted.owner_user_id, accepted.project_id,
                                    accepted.manuscript_block_id)
                               AND reservation.reservation_state = 'unresolved'
                             WHERE accepted.owner_user_id = acceptance.owner_user_id
                               AND accepted.project_id = acceptance.project_id
                               AND accepted.proposal_id = acceptance.proposal_id
                               AND accepted.operation_id = ANY (acceptance.selected_operation_ids)),
                    first.operation_id::text, first.manuscript_block_id::text, first.candidate_text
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
               LEFT JOIN storyos.authoritative_commits AS commit
                 ON (commit.owner_user_id, commit.project_id, commit.authoritative_commit_id) =
                    (action.owner_user_id, action.project_id, action.authoritative_commit_id)
               LEFT JOIN storyos.authoritative_heads AS chapter
                 ON (chapter.owner_user_id, chapter.project_id, chapter.manuscript_object_id) =
                    (commit.owner_user_id, commit.project_id, commit.manuscript_object_id)
               LEFT JOIN LATERAL (
                     SELECT operation.operation_id, operation.manuscript_block_id,
                            operation.candidate_text
                       FROM storyos.proposal_operations AS operation
                      WHERE operation.owner_user_id = acceptance.owner_user_id
                        AND operation.project_id = acceptance.project_id
                        AND operation.proposal_id = acceptance.proposal_id
                        AND operation.operation_id = ANY (acceptance.selected_operation_ids)
                      ORDER BY operation.operation_id
                      LIMIT 1
                    ) AS first ON true
               LEFT JOIN storyos.authoritative_revision_envelopes AS current_envelope
                 ON (current_envelope.owner_user_id, current_envelope.project_id,
                     current_envelope.manuscript_object_id, current_envelope.revision_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id,
                     chapter.current_revision_id)
               LEFT JOIN storyos.authoritative_revision_envelopes AS prior_envelope
                 ON (prior_envelope.owner_user_id, prior_envelope.project_id,
                     prior_envelope.manuscript_object_id, prior_envelope.revision_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id,
                     commit.prior_revision_id)
               LEFT JOIN storyos.authoritative_revisions AS current_authoritative
                 ON (current_authoritative.owner_user_id, current_authoritative.project_id,
                     current_authoritative.manuscript_object_id, current_authoritative.revision_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id, chapter.current_revision_id)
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
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)
}

/// Whether each Revision from the head of the Proposal back to the accepted Revision is the one that
/// the Undo of a Rejection appended (ADR 0157). A head on the accepted Revision has none.
async fn only_rejections_undone(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<bool, ProjectCommandError> {
    Ok(client
        .query_one(
            "WITH RECURSIVE accepted AS (
               SELECT acceptance.proposal_id, acceptance.proposal_revision_id,
                      head.current_revision_id
                 FROM storyos.author_action_entries AS action
                 JOIN storyos.acceptance_receipts AS acceptance
                   ON (acceptance.owner_user_id, acceptance.project_id,
                       acceptance.acceptance_receipt_id) =
                      (action.owner_user_id, action.project_id, action.receipt_id)
                 JOIN storyos.proposal_heads AS head
                   ON (head.owner_user_id, head.project_id, head.proposal_id) =
                      (acceptance.owner_user_id, acceptance.project_id, acceptance.proposal_id)
                WHERE action.owner_user_id = $1::text::uuid
                  AND action.project_id = $2::text::uuid
                  AND action.author_action_sequence = $3::text::numeric
             ), undone(revision_id) AS (
               SELECT current_revision_id FROM accepted
               UNION ALL
               SELECT appended.parent_revision_id
                 FROM undone
                 JOIN storyos.proposal_revisions AS appended
                   ON appended.owner_user_id = $1::text::uuid
                  AND appended.project_id = $2::text::uuid
                  AND appended.proposal_id = (SELECT proposal_id FROM accepted)
                  AND appended.revision_id = undone.revision_id
                WHERE undone.revision_id <> (SELECT proposal_revision_id FROM accepted)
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
             SELECT EXISTS (SELECT 1 FROM undone
                             WHERE revision_id = (SELECT proposal_revision_id FROM accepted))",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)?
        .get(/*idx*/ 0))
}

/// The ordered Block members of the prior and the resulting Revision of the Acceptance, and of the
/// Head of its Chapter. A Revision with no members has no entry.
async fn read_members(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<HashMap<String, Vec<String>>, ProjectCommandError> {
    let rows = client
        .query(
            "SELECT member.revision_id::text,
                    array_agg(member.manuscript_block_id::text ORDER BY member.block_order)
               FROM storyos.author_action_entries AS action
               JOIN storyos.authoritative_commits AS commit
                 ON (commit.owner_user_id, commit.project_id, commit.authoritative_commit_id) =
                    (action.owner_user_id, action.project_id, action.authoritative_commit_id)
               JOIN storyos.authoritative_heads AS head
                 ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                    (commit.owner_user_id, commit.project_id, commit.manuscript_object_id)
               JOIN storyos.manuscript_revision_members AS member
                 ON (member.owner_user_id, member.project_id, member.manuscript_object_id) =
                    (commit.owner_user_id, commit.project_id, commit.manuscript_object_id)
                AND member.revision_id IN (commit.prior_revision_id, commit.resulting_revision_id,
                                           head.current_revision_id)
              WHERE action.owner_user_id = $1::text::uuid
                AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
              GROUP BY member.revision_id",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(rows
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect())
}
