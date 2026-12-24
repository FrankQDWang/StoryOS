//! The author withdrawal Compensation of Author Undo (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, ProjectScope, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

use crate::author_edit_proposal::{
    append_head_copy, decode_proposal_compensation, proposal_receipt_payload,
    settle_proposal_compensation,
};
use crate::command_replay::ReplayFault;
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, UndoRequest,
    allocate_compensation_action,
};
use crate::undo_frontier::proposal_head_restores;
use crate::undo_latest_author_action::undo_database_error;

/// Reopens a Proposal that the author withdrew. No command can withdraw a withdrawn Proposal,
/// so no producer Withdrawal comes after it (ADR 0098).
pub(crate) struct AuthorWithdrawalCompensation;

impl CompensationAdapter for AuthorWithdrawalCompensation {
    type Forward = ();
    type Evidence = ObservedAuthorWithdrawal;
    type Sequences = CompensationAction;

    async fn load(
        client: &Client,
        command: &UndoRequest,
        _forward: (),
        sequence: u64,
    ) -> Result<Option<ObservedAuthorWithdrawal>, ProjectCommandError> {
        load_author_withdrawal(client, command, sequence).await
    }

    fn frontier_kind(_evidence: &ObservedAuthorWithdrawal) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleProposalAction
    }

    async fn allocate(
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<CompensationAction, ProjectCommandError> {
        allocate_compensation_action(client, scope).await
    }

    fn receipt_payload(
        evidence: &ObservedAuthorWithdrawal,
        project_activity_position: u64,
    ) -> serde_json::Map<String, serde_json::Value> {
        proposal_receipt_payload(
            &evidence.compensation_revision_id,
            &evidence.current_revision_id,
            project_activity_position,
        )
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        evidence: &ObservedAuthorWithdrawal,
        sequences: CompensationAction,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        let revision_id = &evidence.compensation_revision_id;
        append_head_copy(
            client,
            command,
            &evidence.proposal_id,
            &evidence.current_revision_id,
            revision_id,
            &evidence.current_revision_id,
        )
        .await?;
        settle_proposal_compensation(
            client,
            command,
            sequences,
            source_sequence,
            Some(revision_id.clone()),
        )
        .await
    }

    /// The Activity position is the one that the Receipt payload records (issue 1031).
    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        let proposal_revision_id = match replay.receipt_payload.get("proposal_revision_id") {
            Some(serde_json::Value::String(text)) => text.clone(),
            _ => {
                return Err(ReplayFault::Unavailable(
                    "a withdrawal Compensation has no Proposal Revision".into(),
                ));
            }
        };
        decode_proposal_compensation(replay, Some(proposal_revision_id))
    }
}

pub(crate) struct ObservedAuthorWithdrawal {
    pub sequence: u64,
    /// The Proposal Revision that the Compensation appends.
    pub compensation_revision_id: String,
    pub chapter_id: String,
    proposal_id: String,
    current_revision_id: String,
}

async fn load_author_withdrawal(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<ObservedAuthorWithdrawal>, ProjectCommandError> {
    let row = client
        .query_opt(
            "SELECT proposal.chapter_id::text,
                    head.current_revision_id::text,
                    withdrawal.proposal_id::text,
                    withdrawal.proposal_revision_id::text
               FROM storyos.author_action_entries AS action
               JOIN storyos.domain_receipts AS receipt
                 ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                    (action.owner_user_id, action.project_id, action.receipt_id)
               JOIN storyos.proposal_withdrawals AS withdrawal
                 ON (withdrawal.owner_user_id, withdrawal.project_id, withdrawal.withdrawal_receipt_id) =
                    (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
                AND withdrawal.author_action_sequence = action.author_action_sequence
                AND withdrawal.withdrawal_reason = 'author_withdrew'
               JOIN storyos.proposal_heads AS head
                 ON (head.owner_user_id, head.project_id, head.proposal_id) =
                    (withdrawal.owner_user_id, withdrawal.project_id, withdrawal.proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
                AND revision.closure = 'withdrawn'
               JOIN storyos.proposals AS proposal
                 ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                    (withdrawal.owner_user_id, withdrawal.project_id, withdrawal.proposal_id)
              WHERE action.owner_user_id = $1::text::uuid
                AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
                AND action.disposition = 'forward'
                AND receipt.command_kind = 'withdrawProposal'",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(undo_database_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let chapter_id: Option<String> = row.get(/*idx*/ 0);
    let Some(chapter_id) = chapter_id else {
        return Ok(None);
    };
    let current_revision_id: String = row.get(/*idx*/ 1);
    let proposal_id: String = row.get(/*idx*/ 2);
    let withdrawn_revision_id: String = row.get(/*idx*/ 3);
    // Only later Proposal Compensations can explain a head that moved after the withdrawal
    // (ADR 0068).
    if current_revision_id != withdrawn_revision_id
        && !proposal_head_restores(
            client,
            command,
            &proposal_id,
            &current_revision_id,
            &withdrawn_revision_id,
        )
        .await?
    {
        return Ok(None);
    }
    Ok(Some(ObservedAuthorWithdrawal {
        sequence,
        compensation_revision_id: Uuid::now_v7().to_string(),
        chapter_id,
        proposal_id,
        current_revision_id,
    }))
}
