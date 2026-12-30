//! The Proposal, Operation, and Chapter facts that one Acceptance classifies. The request has the key
//! of each read, so the reads go in one trip to the database.

use std::time::SystemTime;

use storyos_application::{
    AcceptProposalInput, ProjectCommandEnvelope, ProjectCommandError, ProjectScope,
};
use storyos_core::{
    AcceptedChange, ManuscriptBlock, ProposalOperationKind, StoredChapter, accepted_chapter_blocks,
    held_by_store, stored_chapter,
};

use crate::command_sequence::unavailable;
use crate::manuscript_block::blocks_from_stored_payload;
use crate::statement_cache::Client;
use crate::validation_history::{HistoryExtent, history_is_damaged};

pub(crate) struct AcceptanceReads {
    /// `None` when the Project has no such Proposal.
    pub(super) proposal: Option<LoadedProposal>,
    /// Whether the Editor Session has the client binding of the request. `None` when the Project
    /// has no such Editor Session.
    pub(super) session_is_bound: Option<bool>,
}

pub(super) struct LoadedProposal {
    pub(super) current_revision_id: String,
    pub(super) generation: String,
    pub(super) closure: String,
    pub(super) validation: String,
    /// The validation and the kind of the Acceptance condition of the current Revision.
    pub(super) condition: Option<(String, Option<String>)>,
    pub(super) candidate_text: String,
    pub(super) chapter_id: String,
    pub(super) operations: Vec<LoadedOperation>,
    pub(super) bundle_policy: String,
    pub(super) receipt_id: Option<String>,
    pub(super) receipt_result: Option<String>,
    pub(super) receipt_revision_id: Option<String>,
    receipt_block_id: Option<String>,
    receipt_candidate_text: Option<String>,
    /// The Revision base and the Validation Receipt base are the Chapter Head.
    pub(super) base_is_head: bool,
    /// The Validation Receipt base is the Revision base.
    pub(super) receipt_base_matches_revision: bool,
    /// The count of the Block members of the Chapter Head.
    pub(super) member_count: usize,
    chapter_blocks: Vec<ManuscriptBlock>,
    manuscript_block_id: String,
    /// The due time of the capture of the Chapter.
    pub(super) capture_due_at: SystemTime,
}

pub(super) struct LoadedOperation {
    pub(super) operation_id: String,
    manuscript_block_id: String,
    pub(super) resolution: String,
    candidate_text: String,
    kind: ProposalOperationKind,
    pub(super) predecessor_operation_ids: Vec<String>,
}

impl LoadedProposal {
    /// Each selected Operation targets a Block of the current Chapter Head.
    pub(super) fn target_blocks_present(&self, selected_ids: &[String]) -> bool {
        self.operations
            .iter()
            .filter(|operation| selected_ids.contains(&operation.operation_id))
            .all(|operation| {
                self.chapter_blocks
                    .iter()
                    .any(|block| block.manuscript_block_id == operation.manuscript_block_id)
            })
    }

    /// The Validation Receipt identifies the current candidate of its Block, and the candidate
    /// of the Revision is the candidate of the primary Operation. The current candidate of a
    /// Block is the candidate of its Operation, or else the candidate of the Revision.
    pub(super) fn candidate_unaltered(&self) -> bool {
        let operation_candidate = |block_id: &str| {
            self.operations
                .iter()
                .find(|operation| operation.manuscript_block_id == block_id)
                .map(|operation| operation.candidate_text.as_str())
        };
        let revision_matches = operation_candidate(&self.manuscript_block_id)
            .is_none_or(|candidate| candidate == self.candidate_text);
        let receipt_matches = self.receipt_block_id.as_deref().is_some_and(|block_id| {
            self.receipt_candidate_text.as_deref()
                == Some(operation_candidate(block_id).unwrap_or(&self.candidate_text))
        });
        revision_matches && receipt_matches
    }

    /// The Chapter after the Acceptance of `selected_ids` (`accepted_chapter_blocks`).
    pub(super) fn accepted_chapter(&self, selected_ids: &[String]) -> AcceptedChapter {
        let selected: std::collections::BTreeSet<&str> =
            selected_ids.iter().map(String::as_str).collect();
        if self.chapter_blocks.is_empty() {
            // A Chapter Head with no Blocks has no Block identity to keep, so nothing splits.
            let payload = self
                .operations
                .iter()
                .find(|operation| selected.contains(operation.operation_id.as_str()))
                .map(|operation| operation.candidate_text.clone())
                .unwrap_or_else(|| self.candidate_text.clone());
            return AcceptedChapter {
                payload: held_by_store(payload),
                split_blocks: None,
            };
        }
        // The first selected Operation of a Block gives its change.
        let mut changes = std::collections::BTreeMap::new();
        for operation in self
            .operations
            .iter()
            .filter(|operation| selected.contains(operation.operation_id.as_str()))
        {
            changes
                .entry(operation.manuscript_block_id.as_str())
                .or_insert(match operation.kind {
                    ProposalOperationKind::Replacement => {
                        AcceptedChange::Replacement(operation.candidate_text.as_str())
                    }
                    ProposalOperationKind::Removal => AcceptedChange::Removal,
                });
        }
        let blocks = accepted_chapter_blocks(
            &self.chapter_blocks,
            |block_id| changes.get(block_id).copied(),
            || uuid::Uuid::now_v7().to_string(),
        );
        let members_changed = !blocks
            .iter()
            .map(|block| &block.manuscript_block_id)
            .eq(self
                .chapter_blocks
                .iter()
                .map(|block| &block.manuscript_block_id));
        match stored_chapter(blocks) {
            Some(StoredChapter { blocks, bytes }) => AcceptedChapter {
                payload: Some(bytes),
                split_blocks: members_changed.then_some(blocks),
            },
            None => AcceptedChapter {
                payload: None,
                split_blocks: None,
            },
        }
    }
}

/// The payload of the new Revision of an Acceptance, and its Blocks when a split or a removal
/// changed the Block members.
pub(super) struct AcceptedChapter {
    /// The stored form, or `None` when the store does not hold the Chapter (ADR 0136).
    pub(super) payload: Option<String>,
    /// `None` keeps the Block members of the expected Chapter Head.
    pub(super) split_blocks: Option<Vec<ManuscriptBlock>>,
}

pub(super) async fn read_acceptance(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &AcceptProposalInput,
) -> Result<AcceptanceReads, ProjectCommandError> {
    let scope = &envelope.project_scope;
    let (row, operations, history_is_damaged, session_is_bound) = tokio::join!(
        biased;
        load_proposal(client, scope, input),
        load_operations(
            client,
            scope.owner_user_id.as_ref(),
            scope.project_id.as_ref(),
            &input.proposal_id,
        ),
        history_is_damaged(client, scope, HistoryExtent::PresentRevision(&input.proposal_id)),
        session_is_bound(client, envelope, input),
    );
    let (row, operations) = (row?, operations?);
    if history_is_damaged.map_err(unavailable)? {
        return Err(unavailable(
            "the validation history of the Proposal Revision is unavailable",
        ));
    }
    Ok(AcceptanceReads {
        proposal: row.map(|row| loaded_proposal(&row, operations)),
        session_is_bound: session_is_bound?,
    })
}

async fn session_is_bound(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &AcceptProposalInput,
) -> Result<Option<bool>, ProjectCommandError> {
    let binding = &envelope.client_binding;
    let session = client
        .query_opt(
            "SELECT client_session_binding_ref = $4
                    AND client_session_generation = $5::text::numeric
                    AND client_contract_revision = $6 AND security_policy_revision = $7
               FROM storyos.editor_sessions
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND editor_session_id = $3::text::uuid",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &input.editor_session_id.as_ref(),
                &binding.binding_ref,
                &binding.session_generation.to_string(),
                &binding.client_contract_revision,
                &binding.security_policy_revision,
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(session.map(|session| session.get(/*idx*/ 0)))
}

async fn load_proposal(
    client: &Client,
    scope: &ProjectScope,
    input: &AcceptProposalInput,
) -> Result<Option<tokio_postgres::Row>, ProjectCommandError> {
    client
        .query_opt(
            "SELECT head.current_revision_id::text, revision.generation, revision.closure,
                    revision.candidate_text, proposal.chapter_id::text,
                    receipt.validation_receipt_id::text, receipt.result,
                    receipt.proposal_revision_id::text, receipt.candidate_text,
                    revision.validation,
                    COALESCE(receipt.base_authoritative_revision_id = chapter_head.current_revision_id
                      AND revision.base_authoritative_revision_id = chapter_head.current_revision_id, false),
                    convert_from(payload.canonical_bytes, 'UTF8'),
                    proposal.manuscript_block_id::text, proposal.bundle_policy,
                    receipt.manuscript_block_id::text,
                    COALESCE(receipt.base_authoritative_revision_id =
                      revision.base_authoritative_revision_id, false),
                    condition.validation, condition.condition_kind,
                    ARRAY(SELECT member.manuscript_block_id::text
                            FROM storyos.manuscript_revision_members AS member
                           WHERE (member.owner_user_id, member.project_id,
                                  member.manuscript_object_id, member.revision_id) =
                                 (chapter_head.owner_user_id, chapter_head.project_id,
                                  chapter_head.manuscript_object_id,
                                  chapter_head.current_revision_id)
                           ORDER BY member.block_order),
                    clock_timestamp(),
                    (SELECT max(capture.started_at) FROM storyos.memory_captures AS capture
                      WHERE (capture.owner_user_id, capture.project_id, capture.chapter_id) =
                            (proposal.owner_user_id, proposal.project_id, proposal.chapter_id))
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head
                 ON (head.owner_user_id, head.project_id, head.proposal_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id,
                     head.current_revision_id)
               LEFT JOIN storyos.proposal_validation_conditions AS condition
                 ON (condition.owner_user_id, condition.project_id, condition.proposal_id,
                     condition.proposal_revision_id) =
                    (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.revision_id)
               LEFT JOIN storyos.validation_receipts AS receipt
                 ON (receipt.owner_user_id, receipt.project_id, receipt.validation_receipt_id) =
                    (proposal.owner_user_id, proposal.project_id, $4::text::uuid)
               LEFT JOIN storyos.authoritative_heads AS chapter_head
                 ON (chapter_head.owner_user_id, chapter_head.project_id,
                     chapter_head.manuscript_object_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.chapter_id)
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                   WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                         (proposal.owner_user_id, proposal.project_id, proposal.chapter_id)
                )
               LEFT JOIN storyos.authoritative_revisions AS chapter_revision
                 ON (chapter_revision.owner_user_id, chapter_revision.project_id,
                     chapter_revision.manuscript_object_id, chapter_revision.revision_id) =
                    (chapter_head.owner_user_id, chapter_head.project_id,
                     chapter_head.manuscript_object_id, chapter_head.current_revision_id)
               LEFT JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (chapter_revision.owner_user_id, chapter_revision.project_id,
                     chapter_revision.payload_id)
              WHERE proposal.owner_user_id = $1::text::uuid
                AND proposal.project_id = $2::text::uuid
                AND proposal.proposal_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &input.proposal_id,
                &input.validation_receipt_id,
            ],
        )
        .await
        .map_err(unavailable)
}

fn loaded_proposal(row: &tokio_postgres::Row, operations: Vec<LoadedOperation>) -> LoadedProposal {
    let chapter_body: Option<String> = row.get(/*idx*/ 11);
    let member_ids: Vec<String> = row.get(/*idx*/ 18);
    LoadedProposal {
        current_revision_id: row.get(/*idx*/ 0),
        generation: row.get(/*idx*/ 1),
        closure: row.get(/*idx*/ 2),
        candidate_text: row.get(/*idx*/ 3),
        chapter_id: row.get(/*idx*/ 4),
        operations,
        bundle_policy: row.get(/*idx*/ 13),
        receipt_id: row.get(/*idx*/ 5),
        receipt_result: row.get(/*idx*/ 6),
        receipt_revision_id: row.get(/*idx*/ 7),
        receipt_block_id: row.get(/*idx*/ 14),
        receipt_candidate_text: row.get(/*idx*/ 8),
        validation: row.get(/*idx*/ 9),
        condition: row
            .get::<_, Option<String>>(/*idx*/ 16)
            .map(|validation| (validation, row.get(/*idx*/ 17))),
        base_is_head: row.get(/*idx*/ 10),
        receipt_base_matches_revision: row.get(/*idx*/ 15),
        member_count: member_ids.len(),
        chapter_blocks: blocks_from_stored_payload(&chapter_body.unwrap_or_default(), &member_ids),
        manuscript_block_id: row.get::<_, Option<String>>(/*idx*/ 12).unwrap_or_default(),
        capture_due_at: storyos_core::chapter_capture_due(row.get(/*idx*/ 19), row.get(/*idx*/ 20)),
    }
}

async fn load_operations(
    client: &Client,
    owner_user_id: &str,
    project_id: &str,
    proposal_id: &str,
) -> Result<Vec<LoadedOperation>, ProjectCommandError> {
    let rows = client
        .query(
            concat!(
                "SELECT operation_id::text, manuscript_block_id::text, resolution, candidate_text,
                        COALESCE(predecessor_operation_ids::text[], '{}'), operation_kind
                   FROM storyos.proposal_operations AS operation
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid AND ",
                crate::open_candidates::in_open_proposal!("operation"),
                " ORDER BY operation_id"
            ),
            &[&owner_user_id, &project_id, &proposal_id],
        )
        .await
        .map_err(unavailable)?;
    rows.into_iter()
        .map(|row| -> Result<_, ProjectCommandError> {
            Ok(LoadedOperation {
                operation_id: row.get(/*idx*/ 0),
                manuscript_block_id: row.get(/*idx*/ 1),
                resolution: row.get(/*idx*/ 2),
                candidate_text: row.get(/*idx*/ 3),
                predecessor_operation_ids: row.get(/*idx*/ 4),
                kind: ProposalOperationKind::from_code(row.get(/*idx*/ 5))
                    .ok_or_else(|| unavailable("the Proposal Operation has an unknown kind"))?,
            })
        })
        .collect()
}
