//! The disposition of a save that names the Author Actions that it takes back (ADR 0150).

use storyos_application::{ApplyAuthorEditCommand, AuthorEditProposalTarget, ProjectCommandError};
use storyos_core::{ManuscriptBlock, OpenAuthorAction, author_edit_takes_back};

use crate::command_sequence::{ActionDisposition, unavailable};
use crate::manuscript_block::blocks_from_stored_payload;
use crate::open_author_action::open_author_actions;
use crate::statement_cache::Client;

/// The open Author Actions of the Project from the one that a save names.
pub(super) struct NamedActions {
    source_sequence: u64,
    /// The latest action comes first.
    open: Vec<OpenAuthorAction>,
    /// The text before the named action, or `None` when no action of the target has the sequence.
    before: Option<TextBefore>,
}

enum TextBefore {
    Chapter(Vec<ManuscriptBlock>),
    Candidate(String),
}

impl NamedActions {
    /// The disposition of a save that gives the Blocks `blocks` to its Chapter.
    pub(super) fn of_chapter(&self, blocks: &[ManuscriptBlock]) -> ActionDisposition {
        self.disposition(
            matches!(&self.before, Some(TextBefore::Chapter(before)) if before == blocks),
        )
    }

    /// The disposition of a save that gives `text` to its candidate (ADR 0150). The save changes only
    /// the text of one Operation, so the rule compares that text, and not the Head of the Proposal.
    pub(super) fn of_candidate(&self, text: &str) -> ActionDisposition {
        self.disposition(
            matches!(&self.before, Some(TextBefore::Candidate(before)) if before == text),
        )
    }

    fn disposition(&self, restores_text: bool) -> ActionDisposition {
        let source_sequence = self.source_sequence;
        match author_edit_takes_back(source_sequence, &self.open, restores_text) {
            true => ActionDisposition::Compensation { source_sequence },
            false => ActionDisposition::Forward,
        }
    }
}

/// Reads the open actions of a save that names one. The transaction is Serializable, and it locks
/// the counters of the Project after this read. So it fails when an action that this read does not
/// have takes a sequence before the save.
pub(super) async fn named_actions(
    client: &Client,
    command: &ApplyAuthorEditCommand,
) -> Result<Option<NamedActions>, ProjectCommandError> {
    let Some(source_sequence) = command.compensated_source_sequence else {
        return Ok(None);
    };
    let floor = source_sequence.to_string();
    let rows = match &command.proposal_target {
        None => chapter_actions(client, command, &floor).await,
        Some(target) => candidate_actions(client, command, target, &floor).await,
    }
    .map_err(unavailable)?;
    let mut open = Vec::with_capacity(rows.len());
    for row in &rows {
        open.push(OpenAuthorAction {
            sequence: row
                .get::<_, String>(/*idx*/ 0)
                .parse()
                .map_err(unavailable)?,
            edits_target: row.get(/*idx*/ 1),
        });
    }
    let before = rows.last().and_then(|row| {
        let text: String = row.get::<_, Option<_>>(/*idx*/ 2)?;
        Some(match command.proposal_target {
            None => {
                let member_ids: Vec<String> = row.get(/*idx*/ 3);
                TextBefore::Chapter(blocks_from_stored_payload(&text, &member_ids))
            }
            Some(_) => TextBefore::Candidate(text),
        })
    });
    Ok(Some(NamedActions {
        source_sequence,
        open,
        before,
    }))
}

async fn chapter_actions(
    client: &Client,
    command: &ApplyAuthorEditCommand,
    floor: &str,
) -> Result<Vec<tokio_postgres::Row>, tokio_postgres::Error> {
    client
        .query(
            concat!(
                "SELECT open_action.author_action_sequence::text,
                        coalesce(receipt.command_kind = 'applyAuthorEdit'
                          AND receipt.result_kind = 'authoritative_applied'
                          AND commit.manuscript_object_id IS NOT NULL, false),
                        convert_from(payload.canonical_bytes, 'UTF8'),
                        ARRAY(
                          SELECT member.manuscript_block_id::text
                            FROM storyos.manuscript_revision_members AS member
                           WHERE (member.owner_user_id, member.project_id,
                                  member.manuscript_object_id, member.revision_id) =
                                 (prior.owner_user_id, prior.project_id,
                                  prior.manuscript_object_id, prior.revision_id)
                           ORDER BY member.block_order)
                   FROM (",
                open_author_actions!(owner: "$1::text::uuid", project: "$2::text::uuid",
                    last: "18446744073709551615", floor: "$4::text"),
                ") AS open_action
                   JOIN storyos.domain_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                        ($1::text::uuid, $2::text::uuid, open_action.receipt_id)
              LEFT JOIN storyos.authoritative_commits AS commit
                     ON (commit.owner_user_id, commit.project_id, commit.receipt_id) =
                        (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
                    AND commit.manuscript_object_id = $3::text::uuid
              -- Only the named action needs its text.
              LEFT JOIN storyos.authoritative_revisions AS prior
                     ON (prior.owner_user_id, prior.project_id, prior.manuscript_object_id,
                         prior.revision_id) =
                        (commit.owner_user_id, commit.project_id, commit.manuscript_object_id,
                         commit.prior_revision_id)
                    AND open_action.author_action_sequence = $4::text::numeric
              LEFT JOIN storyos.authoritative_payloads AS payload
                     ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                        (prior.owner_user_id, prior.project_id, prior.payload_id)
               ORDER BY open_action.author_action_sequence DESC"
            ),
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.chapter_id,
                &floor,
            ],
        )
        .await
}

async fn candidate_actions(
    client: &Client,
    command: &ApplyAuthorEditCommand,
    target: &AuthorEditProposalTarget,
    floor: &str,
) -> Result<Vec<tokio_postgres::Row>, tokio_postgres::Error> {
    client
        .query(
            concat!(
                "SELECT open_action.author_action_sequence::text,
                        coalesce(receipt.command_kind = 'applyAuthorEdit'
                          AND revision.proposal_id = $3::text::uuid
                          AND revision.edited_operation_id = $5::text::uuid, false),
                        revision.prior_operation_candidate_text
                   FROM (",
                open_author_actions!(owner: "$1::text::uuid", project: "$2::text::uuid",
                    last: "18446744073709551615", floor: "$4::text"),
                ") AS open_action
                   JOIN storyos.domain_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                        ($1::text::uuid, $2::text::uuid, open_action.receipt_id)
              LEFT JOIN storyos.proposal_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id, revision.revision_id) =
                        (receipt.owner_user_id, receipt.project_id,
                         receipt.proposal_revision_ids[1])
               ORDER BY open_action.author_action_sequence DESC"
            ),
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &target.proposal_id,
                &floor,
                &target.operation_id,
            ],
        )
        .await
}
