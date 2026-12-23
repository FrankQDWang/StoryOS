//! The disposition of a save that names the Author Actions that it takes back (ADR 0150).

use storyos_application::{ProjectCommandError, ProjectScope};
use storyos_core::{ManuscriptBlock, OpenAuthorAction, author_edit_takes_back};

use crate::command_sequence::{ActionDisposition, unavailable};
use crate::manuscript_block::load_revision_blocks;
use crate::open_author_action::open_author_actions;
use crate::statement_cache::Client;

/// The disposition of a save of `chapter_id` that names `source_sequence` and gives the Blocks
/// `blocks`. The transaction is Serializable, and it updates the counters of the Project after this
/// read. So it fails when an action that this read does not have takes a sequence before the save.
pub(super) async fn save_disposition(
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
    let mut open = Vec::with_capacity(rows.len());
    for row in &rows {
        open.push(OpenAuthorAction {
            sequence: row
                .get::<_, String>(/*idx*/ 0)
                .parse()
                .map_err(unavailable)?,
            edits_chapter: row.get(/*idx*/ 1),
        });
    }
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
    Ok(
        if author_edit_takes_back(source_sequence, &open, restores_text) {
            ActionDisposition::Compensation { source_sequence }
        } else {
            ActionDisposition::Forward
        },
    )
}
