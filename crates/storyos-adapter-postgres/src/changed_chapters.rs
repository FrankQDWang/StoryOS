use storyos_application::{ChangedChapterFact, ChapterId, ProjectReadError, ProjectScope};

use crate::manuscript_block::blocks_from_stored_payload;
use crate::read_error;
use crate::statement_cache::GenericClient;

/// Reads each Chapter that an Authoritative Commit after the instant `since` created, deleted,
/// restored, or gave a new text, with its Block texts at the instant. `since` is in milliseconds from
/// 1970-01-01T00:00:00Z.
///
/// The text of the instant is the prior Revision of the first later Commit of the Chapter, or its
/// Head when no later Commit has a text of it. The first later creation, deletion, or restore of the
/// Chapter, or the Undo of one, tells if it was in the manuscript at the instant. An Undo never undoes
/// another Undo. A Volume has no live Chapter at its deletion, so a Commit of a Volume changes no text.
///
/// The sequence of the Commits is the order of their times. So the search for the last Commit before
/// the instant goes back from the newest one, and it reads only the Commits of after the instant.
pub(crate) async fn read_changed_chapters(
    client: &impl GenericClient,
    scope: &ProjectScope,
    since: u64,
) -> Result<Vec<ChangedChapterFact>, ProjectReadError> {
    let rows = client
        .query(
            "WITH later AS MATERIALIZED (
               SELECT commit.authoritative_commit_sequence, commit.manuscript_object_id,
                      commit.prior_revision_id, commit.affected_chapter_id, commit.receipt_id
                 FROM storyos.authoritative_commits AS commit
                WHERE commit.owner_user_id = $1::text::uuid
                  AND commit.project_id = $2::text::uuid
                  AND commit.authoritative_commit_sequence > COALESCE((
                        SELECT earlier.authoritative_commit_sequence
                          FROM storyos.authoritative_commits AS earlier
                         WHERE earlier.owner_user_id = $1::text::uuid
                           AND earlier.project_id = $2::text::uuid
                           AND earlier.committed_at <= to_timestamp($3::text::float8 / 1000)
                         ORDER BY earlier.authoritative_commit_sequence DESC
                         LIMIT 1), 0)
             ), text_change AS (
               SELECT DISTINCT ON (later.manuscript_object_id)
                      later.manuscript_object_id AS chapter_id, later.prior_revision_id
                 FROM later
                WHERE later.manuscript_object_id IS NOT NULL
                ORDER BY later.manuscript_object_id, later.authoritative_commit_sequence
             ), tree_change AS (
               SELECT DISTINCT ON (later.affected_chapter_id)
                      later.affected_chapter_id AS chapter_id,
                      CASE WHEN undone.command_kind IS NULL
                           THEN receipt.command_kind = 'deleteChapter'
                           ELSE undone.command_kind <> 'deleteChapter' END AS was_live
                 FROM later
                 JOIN storyos.domain_receipts AS receipt
                   ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                      ($1::text::uuid, $2::text::uuid, later.receipt_id)
                 LEFT JOIN storyos.author_action_entries AS undo
                   ON (undo.owner_user_id, undo.project_id, undo.receipt_id, undo.disposition) =
                      ($1::text::uuid, $2::text::uuid, later.receipt_id, 'compensation')
                 LEFT JOIN storyos.author_action_entries AS source
                   ON (source.owner_user_id, source.project_id, source.author_action_sequence) =
                      ($1::text::uuid, $2::text::uuid, undo.compensated_source_sequence)
                 LEFT JOIN storyos.domain_receipts AS undone
                   ON (undone.owner_user_id, undone.project_id, undone.receipt_id) =
                      ($1::text::uuid, $2::text::uuid, source.receipt_id)
                WHERE later.affected_chapter_id IS NOT NULL
                  AND COALESCE(undone.command_kind, receipt.command_kind)
                      IN ('createChapter', 'deleteChapter', 'restoreManuscriptObject')
                ORDER BY later.affected_chapter_id, later.authoritative_commit_sequence
             )
             SELECT chapter_id::text,
                    convert_from(payload.canonical_bytes, 'UTF8'),
                    ARRAY(SELECT member.manuscript_block_id::text
                            FROM storyos.manuscript_revision_members AS member
                           WHERE member.owner_user_id = revision.owner_user_id
                             AND member.project_id = revision.project_id
                             AND member.manuscript_object_id = revision.manuscript_object_id
                             AND member.revision_id = revision.revision_id
                           ORDER BY member.block_order)
               FROM text_change
               FULL JOIN tree_change USING (chapter_id)
               LEFT JOIN storyos.authoritative_heads AS head
                 ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                    ($1::text::uuid, $2::text::uuid, chapter_id)
               LEFT JOIN storyos.authoritative_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id,
                     revision.revision_id) =
                    ($1::text::uuid, $2::text::uuid, chapter_id,
                     CASE WHEN text_change.chapter_id IS NULL THEN head.current_revision_id
                          ELSE text_change.prior_revision_id END)
                AND tree_change.was_live IS NOT FALSE
               LEFT JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &since.to_string(),
            ],
        )
        .await
        .map_err(read_error)?;
    Ok(rows
        .iter()
        .map(|row| {
            let stored: Option<&str> = row.get(/*idx*/ 1);
            let member_ids: Vec<String> = row.get(/*idx*/ 2);
            ChangedChapterFact {
                chapter_id: ChapterId::new(row.get::<_, String>(/*idx*/ 0)),
                texts_before: stored
                    .map(|stored| blocks_from_stored_payload(stored, &member_ids))
                    .unwrap_or_default()
                    .into_iter()
                    .map(|block| block.text)
                    .collect(),
            }
        })
        .collect())
}
