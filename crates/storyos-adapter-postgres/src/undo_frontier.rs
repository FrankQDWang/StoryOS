use storyos_application::{EditorSessionId, ProjectCommandError, ProjectScope};
use storyos_core::AuthorUndoFrontierKind;

use crate::accept_proposal::{AcceptanceCompensation, LoadedAcceptance};
use crate::author_edit::{ObservedProseFrontier, ProseCompensation};
use crate::author_edit_proposal::{ObservedProposalFrontier, ProposalEditCompensation};
use crate::open_author_action::open_author_actions;
use crate::reject_proposal_operations::{ObservedRejection, RejectionCompensation};
use crate::structural_authority_settlement::{ObservedStructureFrontier, StructureCompensation};
use crate::undo_compensation::{CompensationAdapter, ForwardCommand, UndoDisposition, UndoRequest};
use crate::withdraw_proposal::{AuthorWithdrawalCompensation, ObservedAuthorWithdrawal};

pub(crate) enum ObservedFrontier {
    Acceptance(LoadedAcceptance),
    Prose(ObservedProseFrontier),
    Structure(ObservedStructureFrontier),
    Proposal(ObservedProposalFrontier),
    AuthorWithdrawal(ObservedAuthorWithdrawal),
    Rejection(ObservedRejection),
    Barrier { sequence: u64 },
}

pub(crate) async fn load_observed_frontier(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
) -> Result<Option<ObservedFrontier>, ProjectCommandError> {
    let row = client
        .query_opt(
            concat!(
                "SELECT frontier.author_action_sequence::text,
                    frontier.command_kind,
                    frontier.result_kind
               FROM storyos.projects AS project
          LEFT JOIN LATERAL (
                SELECT action.author_action_sequence,
                       receipt.command_kind,
                       receipt.result_kind
                  FROM (",
                open_author_actions!(latest, owner: "project.owner_user_id",
                    project: "project.project_id"),
                ") AS action
                  JOIN storyos.domain_receipts AS receipt
                    ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                       (project.owner_user_id, project.project_id, action.receipt_id)
          ) AS frontier ON true
              WHERE project.owner_user_id = $1::text::uuid
                AND project.project_id = $2::text::uuid
              FOR UPDATE OF project"
            ),
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
            ],
        )
        .await
        .map_err(undo_database_error)?;
    let Some(row) = row else {
        return Err(ProjectCommandError::MissingProject);
    };
    let Some(sequence) = row.get::<_, Option<String>>(/*idx*/ 0) else {
        return Ok(None);
    };
    let sequence = sequence.parse().map_err(undo_parse_error)?;
    let forward = match (
        row.get::<_, Option<String>>(/*idx*/ 1),
        row.get::<_, Option<String>>(/*idx*/ 2),
    ) {
        (Some(command_kind), Some(result_kind)) => {
            ForwardCommand::from_receipt(&command_kind, &result_kind)
        }
        (None, _) | (_, None) => None,
    };
    let disposition = forward.map_or(UndoDisposition::Barrier, ForwardCommand::disposition);
    let observed = match disposition {
        UndoDisposition::Prose => ProseCompensation::load(client, command, (), sequence)
            .await?
            .map(ObservedFrontier::Prose),
        UndoDisposition::Acceptance => AcceptanceCompensation::load(client, command, (), sequence)
            .await?
            .map(ObservedFrontier::Acceptance),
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
        // The walk of the open actions passes over each switch of the Chapter.
        UndoDisposition::CurrentChapter | UndoDisposition::Barrier => None,
    };
    Ok(Some(
        observed.unwrap_or(ObservedFrontier::Barrier { sequence }),
    ))
}

impl ObservedFrontier {
    pub(crate) fn sequence(&self) -> u64 {
        match self {
            Self::Acceptance(frontier) => frontier.sequence,
            Self::Prose(frontier) => frontier.sequence,
            Self::Structure(frontier) => frontier.sequence,
            Self::Proposal(frontier) => frontier.sequence,
            Self::AuthorWithdrawal(frontier) => frontier.sequence,
            Self::Rejection(frontier) => frontier.sequence,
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
            Self::Barrier { .. } => AuthorUndoFrontierKind::Barrier,
        }
    }

    pub(crate) fn prose_head(&self) -> Option<&str> {
        match self {
            Self::Acceptance(frontier) => Some(frontier.current_head_revision_id.as_str()),
            Self::Prose(frontier) => Some(frontier.current_head_revision_id.as_str()),
            Self::Structure(_)
            | Self::Proposal(_)
            | Self::AuthorWithdrawal(_)
            | Self::Rejection(_)
            | Self::Barrier { .. } => None,
        }
    }

    /// The Chapter and its current Head when the frontier writes a Chapter Revision.
    pub(crate) fn revision_head(&self) -> Option<(&str, &str)> {
        match self {
            Self::Acceptance(frontier) => Some((
                frontier.chapter_id.as_str(),
                frontier.current_head_revision_id.as_str(),
            )),
            Self::Prose(frontier) => Some((
                frontier.chapter_id.as_str(),
                frontier.current_head_revision_id.as_str(),
            )),
            Self::Structure(_)
            | Self::Proposal(_)
            | Self::AuthorWithdrawal(_)
            | Self::Rejection(_)
            | Self::Barrier { .. } => None,
        }
    }
}

/// The lineage Revision of the Head of a Chapter (ADR 0067). A Compensation Revision restores the
/// prior Revision of its source Forward Commit, so the walk goes to that prior Revision and
/// continues. The walk stops at a Revision that a Forward action or the Chapter creation wrote.
pub(crate) async fn head_lineage_revision(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    chapter_id: &str,
    head_revision_id: &str,
) -> Result<String, ProjectCommandError> {
    let mut path = head_lineage_path(client, command, chapter_id, head_revision_id).await?;
    Ok(path.pop().unwrap_or_else(|| head_revision_id.to_owned()))
}

/// The Revisions of the lineage walk of a Chapter Head, from the Head to its lineage Revision.
async fn head_lineage_path(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    chapter_id: &str,
    head_revision_id: &str,
) -> Result<Vec<String>, ProjectCommandError> {
    let rows = client
        .query(
            "WITH RECURSIVE lineage(revision_id, depth) AS (
                 SELECT $4::text::uuid, 0
               UNION ALL
                 SELECT source_commit.prior_revision_id, lineage.depth + 1
                   FROM lineage
                   JOIN storyos.authoritative_commits AS commit
                     ON commit.owner_user_id = $1::text::uuid
                    AND commit.project_id = $2::text::uuid
                    AND commit.manuscript_object_id = $3::text::uuid
                    AND commit.resulting_revision_id = lineage.revision_id
                   JOIN storyos.author_action_entries AS compensation
                     ON (compensation.owner_user_id, compensation.project_id,
                         compensation.authoritative_commit_id) =
                        (commit.owner_user_id, commit.project_id, commit.authoritative_commit_id)
                    AND compensation.disposition = 'compensation'
                   JOIN storyos.author_action_entries AS source
                     ON (source.owner_user_id, source.project_id, source.author_action_sequence) =
                        (compensation.owner_user_id, compensation.project_id,
                         compensation.compensated_source_sequence)
                   JOIN storyos.authoritative_commits AS source_commit
                     ON (source_commit.owner_user_id, source_commit.project_id,
                         source_commit.authoritative_commit_id) =
                        (source.owner_user_id, source.project_id, source.authoritative_commit_id)
                    AND source_commit.manuscript_object_id = commit.manuscript_object_id
             ) CYCLE revision_id SET looped USING path
             SELECT revision_id::text FROM lineage
              WHERE NOT looped
              ORDER BY depth",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &chapter_id,
                &head_revision_id,
            ],
        )
        .await
        .map_err(undo_database_error)?;
    Ok(rows.iter().map(|row| row.get(/*idx*/ 0)).collect())
}

/// Whether `target_revision_id` is a Proposal Head Lineage Revision of the head of a Proposal
/// (ADR 0068). A Proposal Compensation appends a Revision to the head, and its Undo Receipt
/// records the appended Revision and its parent. The Receipt of a save that is a Compensation
/// (ADR 0154) binds its Revision. The walk goes from such a Revision to the prior Revision of the
/// compensated Forward action, and continues. A save can take back a range of actions, so it is a
/// step only when the actions from its source to itself made each Revision between: an Author Undo
/// must not replace a Revision of the Agent. A Rejection changes no candidate, so its Compensation
/// goes to its own parent, and not to the rejected Revision, for the same reason (ADR 0157). The
/// walk goes from the reopen Revision of an Acceptance Compensation to the accepted Revision. It stops at a Revision that no recorded
/// Compensation explains.
pub(crate) async fn proposal_head_restores(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    proposal_id: &str,
    head_revision_id: &str,
    target_revision_id: &str,
) -> Result<bool, ProjectCommandError> {
    let row = client
        .query_one(
            "WITH RECURSIVE lineage(revision_id) AS (
                 SELECT $4::text::uuid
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
                    AND appended.proposal_id = $3::text::uuid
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
                       WHERE NOT EXISTS (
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
                 SELECT reopened.parent_revision_id
                   FROM storyos.proposal_revisions AS reopened
                   JOIN storyos.undo_acceptance_receipts AS undone
                     ON (undone.owner_user_id, undone.project_id, undone.proposal_id,
                         undone.proposal_revision_id) =
                        (reopened.owner_user_id, reopened.project_id, reopened.proposal_id,
                         reopened.revision_id)
                    AND undone.outcome = 'compensated'
                   JOIN storyos.acceptance_receipts AS acceptance
                     ON (acceptance.owner_user_id, acceptance.project_id,
                         acceptance.acceptance_receipt_id, acceptance.proposal_id,
                         acceptance.proposal_revision_id) =
                        (undone.owner_user_id, undone.project_id, undone.acceptance_receipt_id,
                         reopened.proposal_id, reopened.parent_revision_id)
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
                    AND reopened.proposal_id = $3::text::uuid
                    AND reopened.revision_id = lineage.revision_id
             ) AS step
             ) CYCLE revision_id SET looped USING path
             SELECT EXISTS (
               SELECT 1 FROM lineage
                WHERE NOT looped AND revision_id = $5::text::uuid
             )",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &proposal_id,
                &head_revision_id,
                &target_revision_id,
            ],
        )
        .await
        .map_err(undo_database_error)?;
    Ok(row.get(/*idx*/ 0))
}

fn undo_database_error(error: tokio_postgres::Error) -> ProjectCommandError {
    ProjectCommandError::Unavailable(Box::new(error))
}

fn undo_parse_error(error: impl std::error::Error + Send + Sync + 'static) -> ProjectCommandError {
    ProjectCommandError::Unavailable(Box::new(error))
}

pub(crate) async fn editor_session_chapter(
    client: &crate::statement_cache::Client,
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
        .map_err(undo_database_error)?;
    Ok(row.map(|row| row.get(/*idx*/ 0)))
}
