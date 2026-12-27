//! The Rejection Compensation of Author Undo (ADR 0157).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, UndoRecords};
use storyos_core::{
    AuthorUndoFrontierKind, UndoRejectionLink, UndoRejectionLinkFacts, undo_rejection_link,
};
use uuid::Uuid;

use crate::author_edit_proposal::{
    HeadCopy, append_head_copy, decode_proposal_compensation, proposal_receipt_payload,
    settle_proposal_compensation,
};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{CommitCounters, unavailable};
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, UndoRequest,
};

/// Opens the rejected Operations again on a new Proposal Revision that copies the head. When they
/// cannot open again, the Compensation writes only its Author Action.
pub(crate) struct RejectionCompensation;

pub(crate) struct ObservedRejection {
    pub sequence: u64,
    pub chapter_id: String,
    proposal_id: String,
    operation_ids: Vec<String>,
    current_revision_id: String,
    head_has_receipt: bool,
    /// The head at the Rejection. Each later act is undone, so the Chapter has the text of that
    /// time, and the base of this Revision is exact. The Undo of an Acceptance moved the one of
    /// the head.
    rejected_revision_id: String,
    /// The Revision that opens the Operations again. `None` when they cannot open again.
    reopening_revision_id: Option<String>,
}

impl CompensationAdapter for RejectionCompensation {
    type Forward = ();
    type Evidence = ObservedRejection;
    type Sequences = CompensationAction;

    async fn load(
        client: &Client,
        command: &UndoRequest,
        (): (),
        sequence: u64,
    ) -> Result<Option<ObservedRejection>, ProjectCommandError> {
        let Some(row) = client
            .query_opt(
                concat!(
                    "SELECT proposal.chapter_id::text, proposal.proposal_id::text,
                            head.current_revision_id::text, rejected.operation_ids,
                            EXISTS (
                              SELECT 1 FROM storyos.proposal_operations AS reservation
                               WHERE reservation.owner_user_id = rejection.owner_user_id
                                 AND reservation.project_id = rejection.project_id
                                 AND reservation.manuscript_block_id = ANY(rejected.block_ids)
                                 AND reservation.reservation_state = 'unresolved'
                            ),
                            rejection.proposal_revision_id::text,
                            revision.closure = 'open', proposal.kind = 'reversal',
                            EXISTS (SELECT 1 FROM ",
                    crate::agent_run_path::turn_versions!(
                        "proposal.owner_user_id",
                        "proposal.project_id",
                        "proposal.source_run_id"
                    ),
                    " AS later WHERE later.run_id > proposal.source_run_id),
                            EXISTS (
                              SELECT 1 FROM storyos.validation_receipts AS validation
                               WHERE (validation.owner_user_id, validation.project_id,
                                      validation.proposal_id, validation.proposal_revision_id) =
                                     (head.owner_user_id, head.project_id, head.proposal_id,
                                      head.current_revision_id)
                            )
                       FROM storyos.author_action_entries AS action
                       JOIN storyos.proposal_rejection_receipts AS rejection
                         ON (rejection.owner_user_id, rejection.project_id,
                             rejection.rejection_receipt_id) =
                            (action.owner_user_id, action.project_id, action.receipt_id)
                       JOIN storyos.proposals AS proposal
                         ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                            (rejection.owner_user_id, rejection.project_id, rejection.proposal_id)
                       JOIN storyos.proposal_heads AS head
                         ON (head.owner_user_id, head.project_id, head.proposal_id) =
                            (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                       JOIN storyos.proposal_revisions AS revision
                         ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                             revision.revision_id) =
                            (head.owner_user_id, head.project_id, head.proposal_id,
                             head.current_revision_id)
                 CROSS JOIN LATERAL (
                         SELECT array_agg(operation.operation_id::text) AS operation_ids,
                                array_agg(operation.manuscript_block_id) AS block_ids
                           FROM storyos.proposal_operation_resolutions AS resolution
                           JOIN storyos.proposal_operations AS operation
                             ON (operation.owner_user_id, operation.project_id,
                                 operation.proposal_id, operation.operation_id) =
                                (resolution.owner_user_id, resolution.project_id,
                                 resolution.proposal_id, resolution.operation_id)
                          WHERE resolution.owner_user_id = rejection.owner_user_id
                            AND resolution.project_id = rejection.project_id
                            AND resolution.rejection_receipt_id = rejection.rejection_receipt_id
                       ) AS rejected
                      WHERE action.owner_user_id = $1::text::uuid
                        AND action.project_id = $2::text::uuid
                        AND action.author_action_sequence = $3::text::numeric
                        AND action.disposition = 'forward'
                        AND proposal.chapter_id IS NOT NULL
                        AND rejected.operation_ids IS NOT NULL"
                ),
                &[
                    &command.project_scope.owner_user_id.as_ref(),
                    &command.project_scope.project_id.as_ref(),
                    &sequence.to_string(),
                ],
            )
            .await
            .map_err(unavailable)?
        else {
            return Ok(None);
        };
        let link = undo_rejection_link(UndoRejectionLinkFacts {
            head_open: row.get(/*idx*/ 6),
            reversal: row.get(/*idx*/ 7),
            source_run_replaced: row.get(/*idx*/ 8),
            reservation_blocked: row.get(/*idx*/ 4),
        });
        Ok(Some(ObservedRejection {
            sequence,
            chapter_id: row.get(/*idx*/ 0),
            proposal_id: row.get(/*idx*/ 1),
            current_revision_id: row.get(/*idx*/ 2),
            head_has_receipt: row.get(/*idx*/ 9),
            rejected_revision_id: row.get(/*idx*/ 5),
            operation_ids: row.get(/*idx*/ 3),
            reopening_revision_id: (link == UndoRejectionLink::Reopen)
                .then(|| Uuid::now_v7().to_string()),
        }))
    }

    fn frontier_kind(_evidence: &ObservedRejection) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleProposalAction
    }

    fn allocate(counters: &mut CommitCounters) -> CompensationAction {
        CompensationAction::new(counters)
    }

    fn receipt_payload(
        evidence: &ObservedRejection,
        project_activity_position: u64,
    ) -> serde_json::Map<String, serde_json::Value> {
        evidence
            .reopening_revision_id
            .as_ref()
            .map(|revision_id| {
                proposal_receipt_payload(
                    revision_id,
                    &evidence.current_revision_id,
                    project_activity_position,
                )
            })
            .unwrap_or_default()
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        evidence: &ObservedRejection,
        mut sequences: CompensationAction,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        let reopening = evidence.reopening_revision_id.as_deref();
        if reopening.is_none() {
            // The empty payload keeps no Activity position, so an exact retry gives 0.
            sequences.project_activity_position = 0;
        }
        let reopened = async {
            match reopening {
                Some(revision_id) => reopen(client, command, evidence, revision_id).await,
                None => Ok(()),
            }
        };
        let records = settle_proposal_compensation(
            client,
            command,
            sequences,
            source_sequence,
            reopening.map(str::to_owned),
        );
        let (reopened, records) = tokio::join!(biased; reopened, records);
        reopened?;
        records
    }

    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        let revision_id = replay
            .receipt_payload
            .get("proposal_revision_id")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        decode_proposal_compensation(replay, revision_id)
    }
}

/// Appends `revision_id`, a copy of the head, and opens the Operations.
async fn reopen(
    client: &Client,
    command: &UndoRequest,
    evidence: &ObservedRejection,
    revision_id: &str,
) -> Result<(), ProjectCommandError> {
    let owner = command.project_scope.owner_user_id.as_ref();
    let project = command.project_scope.project_id.as_ref();
    let copied = append_head_copy(
        client,
        command,
        HeadCopy {
            proposal_id: &evidence.proposal_id,
            head_revision_id: &evidence.current_revision_id,
            head_has_receipt: evidence.head_has_receipt,
            revision_id,
            base_of_revision_id: &evidence.rejected_revision_id,
        },
    );
    let opened = async {
        client
            .execute(
                "UPDATE storyos.proposal_operations
                    SET resolution = 'pending', reservation_state = 'unresolved'
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid AND operation_id = ANY($4::text[]::uuid[])
                    AND resolution = 'rejected'",
                &[
                    &owner,
                    &project,
                    &evidence.proposal_id,
                    &evidence.operation_ids,
                ],
            )
            .await
    };
    let (copied, opened) = tokio::join!(biased; copied, opened);
    copied?;
    if opened.map_err(unavailable)? != evidence.operation_ids.len() as u64 {
        return Err(ProjectCommandError::BindingConflict);
    }
    Ok(())
}
