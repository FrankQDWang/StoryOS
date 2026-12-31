use std::collections::HashMap;

use storyos_application::{EditorSessionId, ProjectCommandError, ProjectScope};
use storyos_core::AuthorUndoFrontierKind;

use crate::accept_proposal::{AcceptanceCompensation, LoadedAcceptance};
use crate::author_edit::{ObservedProseFrontier, ProseCompensation};
use crate::author_edit_proposal::{ObservedProposalFrontier, ProposalEditCompensation};
use crate::command_sequence::unavailable;
use crate::open_author_action::OpenAuthorAction;
use crate::put_back::put_back_revision;
use crate::refuse_replacement::{ObservedRefusal, RefusalCompensation};
use crate::reject_proposal_operations::{ObservedRejection, RejectionCompensation};
use crate::replace_all_matches::{ObservedReplacement, load_replacement};
use crate::statement_cache::Client;
use crate::structural_authority_settlement::{ObservedStructureFrontier, StructureCompensation};
use crate::undo_compensation::{CompensationAdapter, UndoDisposition, UndoRequest};
use crate::withdraw_proposal::{AuthorWithdrawalCompensation, ObservedAuthorWithdrawal};

pub(crate) enum ObservedFrontier {
    Acceptance(Box<LoadedAcceptance>),
    Prose(ObservedProseFrontier),
    Structure(ObservedStructureFrontier),
    Proposal(ObservedProposalFrontier),
    AuthorWithdrawal(ObservedAuthorWithdrawal),
    Rejection(ObservedRejection),
    Replacement(ObservedReplacement),
    ReplacementRefusal(ObservedRefusal),
    Barrier { sequence: u64 },
}

/// Reads the evidence of the latest open Author Action. Each statement finds its rows from the sequence
/// of the action. The read of that action and this one use the snapshot of one Serializable
/// transaction, so they agree.
pub(crate) async fn load_observed_frontier(
    client: &Client,
    command: &UndoRequest,
    action: &OpenAuthorAction,
) -> Result<ObservedFrontier, ProjectCommandError> {
    let sequence = action.sequence;
    let observed = match action.disposition() {
        UndoDisposition::Prose => ProseCompensation::load(client, command, (), sequence)
            .await?
            .map(ObservedFrontier::Prose),
        UndoDisposition::Acceptance => AcceptanceCompensation::load(client, command, (), sequence)
            .await?
            .map(|loaded| ObservedFrontier::Acceptance(Box::new(loaded))),
        UndoDisposition::ProposalEdit => {
            ProposalEditCompensation::load(client, command, (), sequence)
                .await?
                .map(ObservedFrontier::Proposal)
        }
        UndoDisposition::Structure(forward) => {
            StructureCompensation::load(client, command, forward, sequence)
                .await?
                .map(ObservedFrontier::Structure)
        }
        UndoDisposition::AuthorWithdrawal => {
            AuthorWithdrawalCompensation::load(client, command, (), sequence)
                .await?
                .map(ObservedFrontier::AuthorWithdrawal)
        }
        UndoDisposition::Rejection => RejectionCompensation::load(client, command, (), sequence)
            .await?
            .map(ObservedFrontier::Rejection),
        UndoDisposition::Replacement => load_replacement(client, command, sequence)
            .await?
            .map(ObservedFrontier::Replacement),
        UndoDisposition::ReplacementRefusal => {
            RefusalCompensation::load(client, command, (), sequence)
                .await?
                .map(ObservedFrontier::ReplacementRefusal)
        }
        // The walk of the open actions passes over each switch of the Chapter.
        UndoDisposition::CurrentChapter | UndoDisposition::Barrier => None,
    };
    Ok(observed.unwrap_or(ObservedFrontier::Barrier { sequence }))
}

impl ObservedFrontier {
    pub(crate) fn sequence(&self) -> u64 {
        match self {
            Self::Acceptance(frontier) => frontier.revision.sequence,
            Self::Prose(frontier) => frontier.sequence,
            Self::Structure(frontier) => frontier.sequence,
            Self::Proposal(frontier) => frontier.sequence,
            Self::AuthorWithdrawal(frontier) => frontier.sequence,
            Self::Rejection(frontier) => frontier.sequence,
            Self::Replacement(frontier) => frontier.sequence,
            Self::ReplacementRefusal(frontier) => frontier.sequence,
            Self::Barrier { sequence } => *sequence,
        }
    }

    pub(crate) fn kind(&self) -> AuthorUndoFrontierKind {
        match self {
            Self::Acceptance(frontier) => AcceptanceCompensation::frontier_kind(frontier),
            Self::Prose(frontier) => ProseCompensation::frontier_kind(frontier),
            Self::Structure(frontier) => StructureCompensation::frontier_kind(frontier),
            Self::Proposal(frontier) => ProposalEditCompensation::frontier_kind(frontier),
            Self::AuthorWithdrawal(frontier) => {
                AuthorWithdrawalCompensation::frontier_kind(frontier)
            }
            Self::Rejection(frontier) => RejectionCompensation::frontier_kind(frontier),
            Self::Replacement(frontier) => frontier.frontier_kind(),
            Self::ReplacementRefusal(frontier) => RefusalCompensation::frontier_kind(frontier),
            Self::Barrier { .. } => AuthorUndoFrontierKind::Barrier,
        }
    }

    /// The Chapter Revision that the Undo replaces, with its current Head and lineage.
    pub(crate) fn revision(&self) -> Option<&ObservedProseFrontier> {
        match self {
            Self::Acceptance(frontier) => Some(&frontier.revision),
            Self::Prose(frontier) => Some(frontier),
            Self::Structure(_)
            | Self::Proposal(_)
            | Self::AuthorWithdrawal(_)
            | Self::Rejection(_)
            | Self::Replacement(_)
            | Self::ReplacementRefusal(_)
            | Self::Barrier { .. } => None,
        }
    }
}

/// The lineage Revision of the Head of each Chapter that the Author Action at `sequence` changed (ADR
/// 0067), by the identity of the Chapter. The Receipt of an action names its commits, one for each
/// changed Chapter. A Compensation Revision restores the prior Revision of its source Forward Commit, so the
/// walk goes to that prior Revision and continues. The walk stops at a Revision that a Forward action
/// or the Chapter creation wrote.
pub(crate) async fn head_lineage_revisions(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<HashMap<String, String>, ProjectCommandError> {
    let rows = client
        .query(
            "WITH RECURSIVE lineage(chapter_id, revision_id, depth) AS (
                 SELECT head.manuscript_object_id, head.current_revision_id, 0
                   FROM storyos.author_action_entries AS action
                   JOIN storyos.authoritative_commits AS changed
                     ON (changed.owner_user_id, changed.project_id, changed.receipt_id) =
                        (action.owner_user_id, action.project_id, action.receipt_id)
                   JOIN storyos.authoritative_heads AS head
                     ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                        (changed.owner_user_id, changed.project_id, changed.manuscript_object_id)
                  WHERE action.owner_user_id = $1::text::uuid
                    AND action.project_id = $2::text::uuid
                    AND action.author_action_sequence = $3::text::numeric
               UNION ALL
                 SELECT lineage.chapter_id, source_commit.prior_revision_id, lineage.depth + 1
                   FROM lineage
                   JOIN storyos.authoritative_commits AS commit
                     ON commit.owner_user_id = $1::text::uuid
                    AND commit.project_id = $2::text::uuid
                    AND commit.manuscript_object_id = lineage.chapter_id
                    AND commit.resulting_revision_id = lineage.revision_id
                   JOIN storyos.author_action_entries AS compensation
                     ON (compensation.owner_user_id, compensation.project_id,
                         compensation.receipt_id) =
                        (commit.owner_user_id, commit.project_id, commit.receipt_id)
                    AND compensation.disposition = 'compensation'
                   JOIN storyos.author_action_entries AS source
                     ON (source.owner_user_id, source.project_id, source.author_action_sequence) =
                        (compensation.owner_user_id, compensation.project_id,
                         compensation.compensated_source_sequence)
                   JOIN storyos.authoritative_commits AS source_commit
                     ON (source_commit.owner_user_id, source_commit.project_id,
                         source_commit.receipt_id, source_commit.manuscript_object_id) =
                        (source.owner_user_id, source.project_id, source.receipt_id,
                         commit.manuscript_object_id)
             ) CYCLE revision_id SET looped USING path
             SELECT DISTINCT ON (chapter_id) chapter_id::text, revision_id::text
               FROM lineage
              WHERE NOT looped AND revision_id IS NOT NULL
              ORDER BY chapter_id, depth DESC",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok((rows.iter())
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect())
}

/// Whether the Revision that the Author Action at `sequence` edited or withdrew is a Proposal Head
/// Lineage Revision of the head of its Proposal (ADR 0067). Only later Proposal Compensations can
/// explain a head that moved after the action, so the walk goes back through them from the head:
///
/// - The Undo Receipt names the Revision that the Compensation appended and its parent. The Receipt
///   of a save that is a Compensation (ADR 0150) binds its Revision.
/// - The step goes to the prior Revision of the compensated Forward action.
/// - A save can take back a range of actions, so it is a step only when the actions from its source to
///   itself made each Revision between. An Author Undo must not replace a Revision of the Agent.
/// - A Rejection changes no candidate, so its Compensation goes to its own parent (ADR 0157).
/// - The reopen Revision of an Acceptance Compensation goes to the accepted Revision.
/// - A Revision that put suggestions back for a version of a turn goes to its parent (ADR 0139).
pub(crate) async fn proposal_head_restores(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<bool, ProjectCommandError> {
    let row = client
        .query_one(
            concat!(
                "WITH RECURSIVE changed AS (
                 SELECT head.proposal_id, head.current_revision_id AS head_revision_id,
                        target.revision_id AS target_revision_id
                   FROM storyos.author_action_entries AS action
                   JOIN storyos.domain_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                        (action.owner_user_id, action.project_id, action.receipt_id)
                   LEFT JOIN storyos.proposal_withdrawals AS withdrawal
                     ON (withdrawal.owner_user_id, withdrawal.project_id,
                         withdrawal.withdrawal_receipt_id) =
                        (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
                   JOIN storyos.proposal_revisions AS target
                     ON (target.owner_user_id, target.project_id, target.revision_id) =
                        (receipt.owner_user_id, receipt.project_id,
                         COALESCE(withdrawal.proposal_revision_id,
                                  receipt.proposal_revision_ids[1]))
                   JOIN storyos.proposal_heads AS head
                     ON (head.owner_user_id, head.project_id, head.proposal_id) =
                        (target.owner_user_id, target.project_id, target.proposal_id)
                  WHERE action.owner_user_id = $1::text::uuid
                    AND action.project_id = $2::text::uuid
                    AND action.author_action_sequence = $3::text::numeric
             ), lineage(revision_id) AS (
                 SELECT head_revision_id FROM changed
               UNION ALL
                 SELECT step.prior_revision_id
                   FROM lineage
             CROSS JOIN LATERAL (
                 SELECT CASE source_receipt.command_kind
                             WHEN 'withdrawProposal' THEN withdrawal.proposal_revision_id
                             WHEN 'rejectProposalOperations' THEN appended.parent_revision_id
                             ELSE resulting.parent_revision_id END AS prior_revision_id
                   FROM storyos.proposal_revisions AS appended
                   JOIN storyos.domain_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id) =
                        (appended.owner_user_id, appended.project_id)
                    AND (receipt.proposal_revision_ids = ARRAY[appended.revision_id]
                      OR (receipt.result_payload->>'proposal_revision_id' =
                            appended.revision_id::text
                        AND receipt.result_payload->>'source_proposal_revision_id' =
                            appended.parent_revision_id::text))
                   JOIN storyos.author_action_entries AS compensation
                     ON (compensation.owner_user_id, compensation.project_id,
                         compensation.receipt_id) =
                        (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
                    AND compensation.disposition = 'compensation'
                   JOIN storyos.author_action_entries AS source
                     ON (source.owner_user_id, source.project_id, source.author_action_sequence) =
                        (compensation.owner_user_id, compensation.project_id,
                         compensation.compensated_source_sequence)
                    AND source.disposition = 'forward'
                   JOIN storyos.domain_receipts AS source_receipt
                     ON (source_receipt.owner_user_id, source_receipt.project_id,
                         source_receipt.receipt_id) =
                        (source.owner_user_id, source.project_id, source.receipt_id)
                   LEFT JOIN storyos.proposal_revisions AS resulting
                     ON (resulting.owner_user_id, resulting.project_id, resulting.proposal_id,
                         resulting.revision_id) =
                        (appended.owner_user_id, appended.project_id, appended.proposal_id,
                         source_receipt.proposal_revision_ids[1])
                   LEFT JOIN storyos.proposal_withdrawals AS withdrawal
                     ON (withdrawal.owner_user_id, withdrawal.project_id, withdrawal.proposal_id,
                         withdrawal.withdrawal_receipt_id) =
                        (appended.owner_user_id, appended.project_id, appended.proposal_id,
                         source_receipt.receipt_id)
                    AND withdrawal.withdrawal_reason = 'author_withdrew'
                  WHERE appended.owner_user_id = $1::text::uuid
                    AND appended.project_id = $2::text::uuid
                    AND appended.proposal_id = (SELECT proposal_id FROM changed)
                    AND appended.revision_id = lineage.revision_id
                    AND ((source_receipt.command_kind = 'withdrawProposal'
                          AND withdrawal.proposal_revision_id IS NOT NULL)
                      OR source_receipt.command_kind = 'rejectProposalOperations'
                      OR (source_receipt.command_kind = 'applyAuthorEdit'
                          AND resulting.parent_revision_id IS NOT NULL))
                    AND (receipt.command_kind <> 'applyAuthorEdit' OR NOT EXISTS (
                      WITH RECURSIVE between_revisions(revision_id) AS (
                          SELECT appended.parent_revision_id
                        UNION ALL
                          SELECT revision.parent_revision_id
                            FROM between_revisions
                            JOIN storyos.proposal_revisions AS revision
                              ON (revision.owner_user_id, revision.project_id,
                                  revision.proposal_id, revision.revision_id) =
                                 (appended.owner_user_id, appended.project_id,
                                  appended.proposal_id, between_revisions.revision_id)
                           WHERE between_revisions.revision_id <> resulting.revision_id
                      )
                      SELECT 1 FROM between_revisions
                       WHERE NOT ",
                put_back_revision!("between_revisions.revision_id"),
                " AND NOT EXISTS (
                         SELECT 1
                           FROM storyos.author_action_entries AS action
                           JOIN storyos.domain_receipts AS made
                             ON (made.owner_user_id, made.project_id, made.receipt_id) =
                                (action.owner_user_id, action.project_id, action.receipt_id)
                      LEFT JOIN storyos.undo_acceptance_receipts AS undone
                             ON (undone.owner_user_id, undone.project_id,
                                 undone.author_undo_receipt_id) =
                                (made.owner_user_id, made.project_id, made.receipt_id)
                            AND undone.outcome = 'compensated'
                          WHERE action.owner_user_id = appended.owner_user_id
                            AND action.project_id = appended.project_id
                            AND action.author_action_sequence >= source.author_action_sequence
                            AND action.author_action_sequence
                                < compensation.author_action_sequence
                            AND between_revisions.revision_id::text IN (
                                made.proposal_revision_ids[1]::text,
                                CASE WHEN made.command_kind = 'undoLatestAuthorAction'
                                     THEN made.result_payload->>'proposal_revision_id' END,
                                undone.proposal_revision_id::text))))
               UNION ALL
                 SELECT revision.parent_revision_id
                   FROM storyos.proposal_revisions AS revision
                  WHERE revision.owner_user_id = $1::text::uuid
                    AND revision.project_id = $2::text::uuid
                    AND revision.proposal_id = (SELECT proposal_id FROM changed)
                    AND revision.revision_id = lineage.revision_id
                    AND ",
                put_back_revision!("revision.revision_id"),
                "
               UNION ALL
                 SELECT acceptance.proposal_revision_id
                   FROM storyos.proposal_revisions AS reopened
                   JOIN storyos.undo_acceptance_receipts AS undone
                     ON (undone.owner_user_id, undone.project_id, undone.proposal_id,
                         undone.proposal_revision_id) =
                        (reopened.owner_user_id, reopened.project_id, reopened.proposal_id,
                         reopened.revision_id)
                    AND undone.outcome = 'compensated'
                   JOIN storyos.acceptance_receipts AS acceptance
                     ON (acceptance.owner_user_id, acceptance.project_id,
                         acceptance.acceptance_receipt_id, acceptance.proposal_id) =
                        (undone.owner_user_id, undone.project_id, undone.acceptance_receipt_id,
                         reopened.proposal_id)
                   JOIN storyos.author_action_entries AS compensation
                     ON (compensation.owner_user_id, compensation.project_id,
                         compensation.receipt_id, compensation.compensated_source_sequence) =
                        (undone.owner_user_id, undone.project_id, undone.author_undo_receipt_id,
                         undone.source_author_action_sequence)
                    AND compensation.disposition = 'compensation'
                   JOIN storyos.author_action_entries AS source
                     ON (source.owner_user_id, source.project_id, source.author_action_sequence,
                         source.receipt_id) =
                        (compensation.owner_user_id, compensation.project_id,
                         compensation.compensated_source_sequence,
                         acceptance.acceptance_receipt_id)
                    AND source.disposition = 'forward'
                  WHERE reopened.owner_user_id = $1::text::uuid
                    AND reopened.project_id = $2::text::uuid
                    AND reopened.proposal_id = (SELECT proposal_id FROM changed)
                    AND reopened.revision_id = lineage.revision_id
             ) AS step
                  WHERE lineage.revision_id <> (SELECT target_revision_id FROM changed)
             ) CYCLE revision_id SET looped USING path
             SELECT EXISTS (
               SELECT 1 FROM lineage
                WHERE NOT looped AND revision_id = (SELECT target_revision_id FROM changed)
             )"
            ),
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(row.get(/*idx*/ 0))
}

/// The Chapter of the base Snapshot of an Editor Session.
pub(crate) async fn editor_session_chapter(
    client: &Client,
    scope: &ProjectScope,
    editor_session_id: &EditorSessionId,
) -> Result<Option<String>, ProjectCommandError> {
    let row = client
        .query_opt(
            "SELECT snapshot.chapter_object_id::text
               FROM storyos.editor_session_base_snapshots AS snapshot
              WHERE snapshot.owner_user_id = $1::text::uuid
                AND snapshot.project_id = $2::text::uuid
                AND snapshot.editor_session_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &editor_session_id.as_ref(),
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(row.map(|row| row.get(/*idx*/ 0)))
}
