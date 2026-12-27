//! The Proposal edit Compensation of Author Undo (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, UndoRecords};
use storyos_core::{AuthorUndoFrontierKind, UndoCandidateEditLink, undo_candidate_edit_link};
use uuid::Uuid;

use super::revision::EditedOperation;
use super::{ProposalEditContext, append_proposal_revision};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    ActionDisposition, CommitCounters, insert_author_action, one_row, unavailable,
};
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, UndoRequest,
};
use crate::undo_frontier::proposal_head_restores;

/// Appends a Proposal Revision that restores the candidate of the edited Operation. When the Operation stays rejected,
/// the Compensation writes only its Author Action (ADR 0157).
pub(crate) struct ProposalEditCompensation;

impl CompensationAdapter for ProposalEditCompensation {
    type Forward = ();
    type Evidence = ObservedProposalFrontier;
    type Sequences = CompensationAction;

    async fn load(
        client: &Client,
        command: &UndoRequest,
        _forward: (),
        sequence: u64,
    ) -> Result<Option<ObservedProposalFrontier>, ProjectCommandError> {
        load_proposal_frontier(client, command, sequence).await
    }

    fn frontier_kind(_evidence: &ObservedProposalFrontier) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleProposalAction
    }

    fn allocate(counters: &mut CommitCounters) -> CompensationAction {
        CompensationAction::new(counters)
    }

    fn receipt_payload(
        evidence: &ObservedProposalFrontier,
        project_activity_position: u64,
    ) -> serde_json::Map<String, serde_json::Value> {
        proposal_receipt_payload(
            &evidence.compensation_revision_id,
            &evidence.current_revision_id,
            if evidence.no_card {
                0
            } else {
                project_activity_position
            },
        )
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        frontier: &ObservedProposalFrontier,
        mut sequences: CompensationAction,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        if frontier.no_card {
            sequences.project_activity_position = 0;
        }
        let context = ProposalEditContext {
            proposal_id: frontier.proposal_id.clone(),
            operation_id: frontier.operation_id.clone(),
            prior_revision_id: frontier.current_revision_id.clone(),
            manuscript_block_id: frontier.manuscript_block_id.clone(),
            base_authoritative_revision_id: frontier.base_authoritative_revision_id.clone(),
        };
        let revision_id = &frontier.compensation_revision_id;
        let (appended, records) = tokio::join!(
            biased;
            async {
                match frontier.no_card {
                    true => Ok(()),
                    false => {
                        append_proposal_revision(
                            client,
                            &command.project_scope,
                            &context,
                            frontier.edited.clone(),
                            &frontier.restored_candidate_text,
                            revision_id,
                        )
                        .await
                    }
                }
            },
            settle_proposal_compensation(
                client,
                command,
                sequences,
                source_sequence,
                (!frontier.no_card).then(|| revision_id.clone()),
            ),
        );
        appended?;
        records
    }

    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        decode_proposal_compensation(replay, replay.restored_proposal_revision_id.clone())
    }
}

/// The Undo Receipt payload of a Compensation that appends `proposal_revision_id` to the source
/// head `source_proposal_revision_id`.
pub(crate) fn proposal_receipt_payload(
    proposal_revision_id: &str,
    source_proposal_revision_id: &str,
    project_activity_position: u64,
) -> serde_json::Map<String, serde_json::Value> {
    [
        ("proposal_revision_id", proposal_revision_id.to_owned()),
        (
            "source_proposal_revision_id",
            source_proposal_revision_id.to_owned(),
        ),
        (
            "project_activity_position",
            project_activity_position.to_string(),
        ),
    ]
    .into_iter()
    .map(|(key, value)| (key.to_owned(), value.into()))
    .collect()
}

/// The open copy of a head that a Compensation appends. It changes no candidate.
pub(crate) struct HeadCopy<'a> {
    pub proposal_id: &'a str,
    pub head_revision_id: &'a str,
    /// The earlier form of the Undo of a withdrawal wrote a Revision with none (ADR 0157).
    pub head_has_receipt: bool,
    pub revision_id: &'a str,
    /// The copy has the base of this Revision.
    pub base_of_revision_id: &'a str,
}

/// Appends the copy of the head with its Validation Receipt, so that an Acceptance applies to it as
/// to the head.
pub(crate) async fn append_head_copy(
    client: &Client,
    command: &UndoRequest,
    copy: HeadCopy<'_>,
) -> Result<(), ProjectCommandError> {
    let HeadCopy {
        proposal_id,
        head_revision_id,
        head_has_receipt,
        revision_id,
        base_of_revision_id,
    } = copy;
    let owner = command.project_scope.owner_user_id.as_ref();
    let project = command.project_scope.project_id.as_ref();
    let revision = async {
        client
            .execute(
                "INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id, parent_revision_id,
                candidate_blocks)
             SELECT head.owner_user_id, head.project_id, head.proposal_id, $5::text::uuid,
                    head.generation, head.validation, 'open', head.candidate_text,
                    base.base_authoritative_revision_id, head.revision_id, head.candidate_blocks
               FROM storyos.proposal_revisions AS head
               JOIN storyos.proposal_revisions AS base
                 ON (base.owner_user_id, base.project_id, base.proposal_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id)
                AND base.revision_id = $6::text::uuid
              WHERE head.owner_user_id = $1::text::uuid AND head.project_id = $2::text::uuid
                AND head.proposal_id = $3::text::uuid AND head.revision_id = $4::text::uuid",
                &[
                    &owner,
                    &project,
                    &proposal_id,
                    &head_revision_id,
                    &revision_id,
                    &base_of_revision_id,
                ],
            )
            .await
    };
    let receipt = async {
        client
            .execute(
                "INSERT INTO storyos.validation_receipts
               (owner_user_id, project_id, validation_receipt_id, proposal_id,
                proposal_revision_id, result, base_authoritative_revision_id,
                manuscript_block_id, candidate_text, reservation_state)
             SELECT receipt.owner_user_id, receipt.project_id, $6::text::uuid, receipt.proposal_id,
                    copy.revision_id, receipt.result, copy.base_authoritative_revision_id,
                    receipt.manuscript_block_id, receipt.candidate_text, 'unresolved'
               FROM storyos.validation_receipts AS receipt
               JOIN storyos.proposal_revisions AS copy
                 ON (copy.owner_user_id, copy.project_id, copy.proposal_id,
                     copy.parent_revision_id) =
                    (receipt.owner_user_id, receipt.project_id, receipt.proposal_id,
                     receipt.proposal_revision_id)
                AND copy.revision_id = $5::text::uuid
              WHERE receipt.owner_user_id = $1::text::uuid AND receipt.project_id = $2::text::uuid
                AND receipt.proposal_id = $3::text::uuid
                AND receipt.proposal_revision_id = $4::text::uuid",
                &[
                    &owner,
                    &project,
                    &proposal_id,
                    &head_revision_id,
                    &revision_id,
                    &Uuid::now_v7().to_string(),
                ],
            )
            .await
    };
    let moved = async {
        client
            .execute(
                "UPDATE storyos.proposal_heads SET current_revision_id = $5::text::uuid
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid AND current_revision_id = $4::text::uuid",
                &[
                    &owner,
                    &project,
                    &proposal_id,
                    &head_revision_id,
                    &revision_id,
                ],
            )
            .await
    };
    let (revision, receipt, moved) = tokio::join!(biased; revision, receipt, moved);
    one_row(revision, "the copy of the Proposal Revision has no row")?;
    if receipt.map_err(unavailable)? != u64::from(head_has_receipt) {
        return Err(unavailable("the copy of the Validation Receipt has no row"));
    }
    if moved.map_err(unavailable)? != 1 {
        return Err(ProjectCommandError::BindingConflict);
    }
    Ok(())
}

/// Records the Compensation Author Action of a Proposal Compensation. `proposal_revision_id` is the
/// Revision that it appended.
pub(crate) async fn settle_proposal_compensation(
    client: &Client,
    command: &UndoRequest,
    sequences: CompensationAction,
    source_sequence: u64,
    proposal_revision_id: Option<String>,
) -> Result<UndoRecords, ProjectCommandError> {
    insert_author_action(
        client,
        &command.project_scope,
        sequences.author_action_sequence,
        &ActionDisposition::Compensation { source_sequence },
        None,
        &command.ids.receipt_id,
    )
    .await?;
    Ok(UndoRecords::Proposal {
        proposal_revision_id,
        project_activity_position: sequences.project_activity_position,
    })
}

/// Decodes a Proposal Compensation whose appended Proposal Revision is `proposal_revision_id`.
/// The Activity position is the one that its Receipt payload records. At position 0 the Compensation
/// appended no Revision.
pub(crate) fn decode_proposal_compensation(
    replay: &CompensationReplay,
    proposal_revision_id: Option<String>,
) -> Result<UndoRecords, ReplayFault> {
    let damaged = || ReplayFault::Unavailable("a Proposal Compensation is damaged".into());
    if replay.receipt_payload.contains_key("proposal_revision_id") && proposal_revision_id.is_none()
    {
        return Err(damaged());
    }
    let project_activity_position = match replay.receipt_payload.get("project_activity_position") {
        Some(serde_json::Value::String(text)) => text.parse().map_err(|_| damaged())?,
        Some(_) => return Err(damaged()),
        None if replay.receipt_payload.is_empty() => 0,
        None => return Err(damaged()),
    };
    Ok(UndoRecords::Proposal {
        proposal_revision_id: proposal_revision_id.filter(|_| project_activity_position != 0),
        project_activity_position,
    })
}

pub(crate) struct ObservedProposalFrontier {
    pub sequence: u64,
    /// The Operation stays rejected. The Receipt then names the Revision of the edit and its parent.
    no_card: bool,
    /// The Proposal Revision that the Compensation appends.
    pub compensation_revision_id: String,
    pub chapter_id: String,
    pub proposal_id: String,
    pub current_revision_id: String,
    /// The edited Operation. `None` for a Revision from before migration 0085 that edited the
    /// primary Block.
    pub operation_id: Option<String>,
    pub restored_candidate_text: String,
    pub manuscript_block_id: String,
    pub base_authoritative_revision_id: String,
    edited: EditedOperation,
}

/// Reads the candidate edit at `sequence`, the latest open Author Action.
async fn load_proposal_frontier(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<ObservedProposalFrontier>, ProjectCommandError> {
    let scope = &command.project_scope;
    let edit = async {
        client
            .query_opt(
                "SELECT proposal.chapter_id::text, proposal.proposal_id::text,
                    head.current_revision_id::text,
                    COALESCE(revision.prior_operation_candidate_text, parent.candidate_text),
                    COALESCE(edited.manuscript_block_id, proposal.manuscript_block_id)::text,
                    head_revision.base_authoritative_revision_id::text,
                    revision.edited_operation_id::text,
                    revision.revision_id::text, parent.revision_id::text,
                    target.resolution = 'rejected',
                    EXISTS (
                      SELECT 1 FROM storyos.manuscript_revision_members AS member
                       WHERE (member.owner_user_id, member.project_id, member.revision_id,
                              member.manuscript_block_id) =
                             (target.owner_user_id, target.project_id,
                              head_revision.base_authoritative_revision_id,
                              target.manuscript_block_id)
                    ),
                    EXISTS (
                      SELECT 1 FROM storyos.proposal_operations AS reservation
                       WHERE (reservation.owner_user_id, reservation.project_id,
                              reservation.manuscript_block_id) =
                             (target.owner_user_id, target.project_id, target.manuscript_block_id)
                         AND reservation.reservation_state = 'unresolved'
                         AND reservation.proposal_id <> target.proposal_id
                    ),
                    target.operation_id::text, target.candidate_text
               FROM storyos.author_action_entries AS action
               JOIN storyos.domain_receipts AS receipt
                 ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                    (action.owner_user_id, action.project_id, action.receipt_id)
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.revision_id) =
                    (receipt.owner_user_id, receipt.project_id,
                     receipt.proposal_revision_ids[1])
               JOIN storyos.proposal_heads AS head
                 ON (head.owner_user_id, head.project_id, head.proposal_id) =
                    (revision.owner_user_id, revision.project_id, revision.proposal_id)
               JOIN storyos.proposal_revisions AS head_revision
                 ON (head_revision.owner_user_id, head_revision.project_id,
                     head_revision.proposal_id, head_revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id,
                     head.current_revision_id)
               JOIN storyos.proposals AS proposal
                 ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                    (revision.owner_user_id, revision.project_id, revision.proposal_id)
               JOIN storyos.proposal_revisions AS parent
                 ON (parent.owner_user_id, parent.project_id, parent.proposal_id,
                     parent.revision_id) =
                    (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.parent_revision_id)
              LEFT JOIN storyos.proposal_operations AS edited
                ON (edited.owner_user_id, edited.project_id, edited.proposal_id,
                    edited.operation_id) =
                   (revision.owner_user_id, revision.project_id, revision.proposal_id,
                    revision.edited_operation_id)
              LEFT JOIN storyos.validation_receipts AS validation
                ON (validation.owner_user_id, validation.project_id, validation.proposal_id,
                    validation.proposal_revision_id) =
                   (revision.owner_user_id, revision.project_id, revision.proposal_id,
                    revision.revision_id)
              -- An Acceptance that no Undo reopened leaves the Operation `applied`.
              JOIN storyos.proposal_operations AS target
                ON (target.owner_user_id, target.project_id, target.proposal_id) =
                   (revision.owner_user_id, revision.project_id, revision.proposal_id)
               AND target.manuscript_block_id =
                   COALESCE(edited.manuscript_block_id, proposal.manuscript_block_id)
               AND (revision.edited_operation_id IS NULL
                 OR target.operation_id = revision.edited_operation_id)
               AND target.resolution IN ('pending', 'rejected')
              WHERE action.owner_user_id = $1::text::uuid
                AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
                AND receipt.result_kind = 'proposal_revised'
                AND action.disposition = 'forward'
                -- Without the edited Operation, only the primary candidate is exact.
                AND (revision.edited_operation_id IS NOT NULL
                  OR validation.manuscript_block_id = proposal.manuscript_block_id)",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &sequence.to_string(),
                ],
            )
            .await
    };
    let (row, head_restores) = tokio::join!(
        biased;
        edit,
        proposal_head_restores(client, command, sequence),
    );
    let (row, head_restores) = (row.map_err(unavailable)?, head_restores?);
    let Some(row) = row else {
        return Ok(None);
    };
    let proposal_id: String = row.get(/*idx*/ 1);
    let current_revision_id: String = row.get(/*idx*/ 2);
    let edited_revision_id: String = row.get(/*idx*/ 7);
    let (no_card, compensation_revision_id, current_revision_id) =
        match undo_candidate_edit_link(row.get(/*idx*/ 9), head_restores) {
            UndoCandidateEditLink::Restore => {
                (false, Uuid::now_v7().to_string(), current_revision_id)
            }
            UndoCandidateEditLink::NoCard => (true, edited_revision_id, row.get(/*idx*/ 8)),
            UndoCandidateEditLink::Unavailable => return Ok(None),
        };
    Ok(Some(ObservedProposalFrontier {
        sequence,
        no_card,
        compensation_revision_id,
        chapter_id: row.get(/*idx*/ 0),
        proposal_id,
        current_revision_id,
        restored_candidate_text: row.get(/*idx*/ 3),
        manuscript_block_id: row.get(/*idx*/ 4),
        base_authoritative_revision_id: row.get(/*idx*/ 5),
        operation_id: row.get(/*idx*/ 6),
        edited: EditedOperation {
            block_in_base: row.get(/*idx*/ 10),
            reserved: row.get(/*idx*/ 11),
            pending: (!row.get::<_, bool>(/*idx*/ 9))
                .then(|| (row.get(/*idx*/ 12), row.get(/*idx*/ 13))),
        },
    }))
}
