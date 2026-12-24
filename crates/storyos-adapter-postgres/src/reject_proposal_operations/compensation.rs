//! The Rejection Compensation of Author Undo (ADR 0157).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, ProjectScope, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

use crate::accept_proposal::reservation_blocked;
use crate::author_edit_proposal::{
    decode_proposal_compensation, proposal_receipt_payload, settle_proposal_compensation,
};
use crate::command_replay::ReplayFault;
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, UndoRequest,
    allocate_compensation_action,
};
use crate::undo_latest_author_action::undo_database_error;

/// Opens the rejected Operations again on a new Proposal Revision that copies the head. When they
/// cannot open again, the Compensation writes only its Author Action.
pub(crate) struct RejectionCompensation;

pub(crate) struct ObservedRejection {
    pub sequence: u64,
    pub chapter_id: String,
    proposal_id: String,
    operation_ids: Vec<String>,
    current_revision_id: String,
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
                            rejected.block_ids,
                            revision.closure = 'open' AND NOT EXISTS (SELECT 1 FROM ",
                    crate::agent_run_path::turn_versions!(
                        "proposal.owner_user_id",
                        "proposal.project_id",
                        "proposal.source_run_id"
                    ),
                    " AS later WHERE later.run_id > proposal.source_run_id)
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
                                array_agg(operation.manuscript_block_id::text) AS block_ids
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
            .map_err(undo_database_error)?
        else {
            return Ok(None);
        };
        let block_ids: Vec<String> = row.get(/*idx*/ 4);
        let reopens = row.get::<_, bool>(/*idx*/ 5)
            && !reservation_blocked(client, command, &block_ids).await?;
        Ok(Some(ObservedRejection {
            sequence,
            chapter_id: row.get(/*idx*/ 0),
            proposal_id: row.get(/*idx*/ 1),
            current_revision_id: row.get(/*idx*/ 2),
            operation_ids: row.get(/*idx*/ 3),
            reopening_revision_id: reopens.then(|| Uuid::now_v7().to_string()),
        }))
    }

    fn frontier_kind(_evidence: &ObservedRejection) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleProposalAction
    }

    async fn allocate(
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<CompensationAction, ProjectCommandError> {
        allocate_compensation_action(client, scope).await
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
        match &evidence.reopening_revision_id {
            Some(revision_id) => reopen(client, command, evidence, revision_id).await?,
            // The empty payload keeps no Activity position, so an exact retry gives 0.
            None => sequences.project_activity_position = 0,
        }
        settle_proposal_compensation(
            client,
            command,
            sequences,
            source_sequence,
            evidence.reopening_revision_id.clone(),
        )
        .await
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

/// Appends `revision_id`, a copy of the head with its Validation Receipt, and opens the Operations.
async fn reopen(
    client: &Client,
    command: &UndoRequest,
    evidence: &ObservedRejection,
    revision_id: &str,
) -> Result<(), ProjectCommandError> {
    let owner = command.project_scope.owner_user_id.as_ref();
    let project = command.project_scope.project_id.as_ref();
    let (proposal_id, head) = (&evidence.proposal_id, &evidence.current_revision_id);
    client
        .execute(
            "INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id, parent_revision_id,
                candidate_blocks)
             SELECT owner_user_id, project_id, proposal_id, $5::text::uuid, generation, validation,
                    closure, candidate_text, base_authoritative_revision_id, revision_id,
                    candidate_blocks
               FROM storyos.proposal_revisions
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid AND revision_id = $4::text::uuid",
            &[&owner, &project, proposal_id, head, &revision_id],
        )
        .await
        .map_err(undo_database_error)?;
    client
        .execute(
            "INSERT INTO storyos.validation_receipts
               (owner_user_id, project_id, validation_receipt_id, proposal_id,
                proposal_revision_id, result, base_authoritative_revision_id,
                manuscript_block_id, candidate_text, reservation_state)
             SELECT owner_user_id, project_id, $6::text::uuid, proposal_id, $5::text::uuid, result,
                    base_authoritative_revision_id, manuscript_block_id, candidate_text,
                    'unresolved'
               FROM storyos.validation_receipts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid AND proposal_revision_id = $4::text::uuid",
            &[
                &owner,
                &project,
                proposal_id,
                head,
                &revision_id,
                &Uuid::now_v7().to_string(),
            ],
        )
        .await
        .map_err(undo_database_error)?;
    let moved = client
        .execute(
            "UPDATE storyos.proposal_heads SET current_revision_id = $5::text::uuid
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid AND current_revision_id = $4::text::uuid",
            &[&owner, &project, proposal_id, head, &revision_id],
        )
        .await
        .map_err(undo_database_error)?;
    let opened = client
        .execute(
            "UPDATE storyos.proposal_operations
                SET resolution = 'pending', reservation_state = 'unresolved'
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid AND operation_id = ANY($4::text[]::uuid[])
                AND resolution = 'rejected'",
            &[&owner, &project, proposal_id, &evidence.operation_ids],
        )
        .await
        .map_err(undo_database_error)?;
    if moved != 1 || opened != evidence.operation_ids.len() as u64 {
        return Err(ProjectCommandError::BindingConflict);
    }
    Ok(())
}
