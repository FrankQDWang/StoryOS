//! The disposition of a save that names the Author Actions that it takes back (ADR 0150).

use storyos_application::{ProjectCommandError, ProjectScope};
use storyos_core::{ManuscriptBlock, OpenAuthorAction, author_edit_takes_back};

use crate::author_edit_proposal::ProposalEditContext;
use crate::command_sequence::{ActionDisposition, unavailable};
use crate::manuscript_block::load_revision_blocks;
use crate::open_author_action::open_author_actions;
use crate::statement_cache::Client;

/// The disposition of a save of `chapter_id` that names `source_sequence` and gives the Blocks
/// `blocks`. The transaction is Serializable, and it updates the counters of the Project after this
/// read. So it fails when an action that this read does not have takes a sequence before the save.
pub(super) async fn chapter_disposition(
    client: &Client,
    scope: &ProjectScope,
    chapter_id: &str,
    blocks: &[ManuscriptBlock],
    source_sequence: u64,
) -> Result<ActionDisposition, ProjectCommandError> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let rows = client
        .query(
            concat!(
                "SELECT open_action.author_action_sequence::text,
                        coalesce(receipt.command_kind = 'applyAuthorEdit'
                          AND receipt.result_kind = 'authoritative_applied'
                          AND commit.manuscript_object_id = $3::text::uuid, false),
                        commit.prior_revision_id::text,
                        convert_from(payload.canonical_bytes, 'UTF8')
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
            &[&owner, &project, &chapter_id, &source_sequence.to_string()],
        )
        .await
        .map_err(unavailable)?;
    let before: Option<(String, String)> = rows
        .last()
        .and_then(|row| row.get::<_, Option<_>>(/*idx*/ 2).zip(row.get(/*idx*/ 3)));
    let restores_text = match before {
        Some((revision_id, payload)) => {
            load_revision_blocks(client, owner, project, chapter_id, &revision_id, &payload)
                .await
                .map_err(unavailable)?
                == blocks
        }
        None => false,
    };
    disposition(source_sequence, &rows, restores_text)
}

/// The disposition of a save of the candidate of `context` that names `source_sequence` and gives
/// `text`. Only an edit, a decision, and an Author Undo give a new Revision to a Proposal that
/// takes edits, and each of them writes an Author Action. So the Head needs no check of its own.
pub(super) async fn candidate_disposition(
    client: &Client,
    scope: &ProjectScope,
    context: &ProposalEditContext,
    text: &str,
    source_sequence: u64,
) -> Result<ActionDisposition, ProjectCommandError> {
    let rows = client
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
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &context.proposal_id,
                &source_sequence.to_string(),
                &context.operation_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    let before: Option<String> = rows.last().and_then(|row| row.get(/*idx*/ 2));
    disposition(source_sequence, &rows, before.as_deref() == Some(text))
}

/// Each row has the sequence of an open action, and whether it edits the text of the save.
fn disposition(
    source_sequence: u64,
    rows: &[tokio_postgres::Row],
    restores_text: bool,
) -> Result<ActionDisposition, ProjectCommandError> {
    let mut open = Vec::with_capacity(rows.len());
    for row in rows {
        open.push(OpenAuthorAction {
            sequence: row
                .get::<_, String>(/*idx*/ 0)
                .parse()
                .map_err(unavailable)?,
            edits_target: row.get(/*idx*/ 1),
        });
    }
    Ok(
        if author_edit_takes_back(source_sequence, &open, restores_text) {
            ActionDisposition::Compensation { source_sequence }
        } else {
            ActionDisposition::Forward
        },
    )
}
