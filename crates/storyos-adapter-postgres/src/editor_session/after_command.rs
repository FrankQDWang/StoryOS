//! The Editor Session that the answer of a command carries (ADR 0106).

use super::*;

/// Reads the Editor Session `editor_session_id` in the transaction of a command that moves its
/// base to `base_snapshot_id`. The command response carries it (ADR 0106, ADR 0107). When the base
/// did not move there, the read gives no row, and so not the text of another Chapter. The two reads
/// go together, and the first error in their order is the error of the one that failed.
pub(crate) async fn session_reads(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    editor_session_id: &str,
    base_snapshot_id: &str,
) -> Result<SessionReads, EditorSessionError> {
    let key: [&(dyn tokio_postgres::types::ToSql + Sync); 2] =
        [&editor_session_id, &base_snapshot_id];
    let (row, author_undo_frontier) = tokio::join!(
        biased;
        client.query_opt(session_query!(" AND snapshot.snapshot_id = $2::text::uuid"), &key),
        latest_open_author_action(client, scope),
    );
    Ok(SessionReads {
        row: row.map_err(session_database_error)?,
        author_undo_frontier: author_undo_frontier.map_err(EditorSessionError::Unavailable)?,
    })
}

/// The Editor Session `editor_session_id` after the statements before this read. Its reads go
/// together, so the members of the base Revision come by the Session.
pub(crate) async fn session_after_command(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    editor_session_id: &storyos_application::EditorSessionId,
) -> Result<Option<EditorSession>, EditorSessionError> {
    let editor_session_id = editor_session_id.as_ref();
    let key: [&(dyn tokio_postgres::types::ToSql + Sync); 1] = [&editor_session_id];
    let (row, members, author_undo_frontier) = tokio::join!(
        biased;
        client.query_opt(session_query!(""), &key),
        client.query(
            "SELECT member.manuscript_block_id::text
               FROM storyos.editor_session_base_snapshots AS snapshot
               JOIN storyos.manuscript_revision_members AS member
                 ON (member.owner_user_id, member.project_id, member.manuscript_object_id,
                     member.revision_id) =
                    (snapshot.owner_user_id, snapshot.project_id, snapshot.chapter_object_id,
                     snapshot.authoritative_revision_id)
              WHERE snapshot.owner_user_id = current_setting('storyos.owner_user_id')::uuid
                AND snapshot.project_id = current_setting('storyos.project_id')::uuid
                AND snapshot.editor_session_id = $1::text::uuid
              ORDER BY member.block_order",
            &key,
        ),
        latest_open_author_action(client, scope),
    );
    // The first error in the order of the statements is the error of the one that failed (ADR 0165).
    let row = row.map_err(session_database_error)?;
    let members: Vec<String> = members
        .map_err(session_database_error)?
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
    let reads = SessionReads {
        row,
        author_undo_frontier: author_undo_frontier.map_err(EditorSessionError::Unavailable)?,
    };
    let blocks = reads.row.as_ref().map_or_else(Vec::new, |row| {
        crate::manuscript_block::blocks_from_stored_payload(row.get(/*idx*/ 9), &members)
    });
    reads
        .session(client, scope, editor_session_id, blocks)
        .await
}

/// The answers of the reads of one Editor Session, but for the Blocks of its base Revision.
pub(crate) struct SessionReads {
    row: Option<tokio_postgres::Row>,
    author_undo_frontier: Option<AuthorUndoFrontierPlace>,
}

impl SessionReads {
    /// The Editor Session whose base Revision has `blocks`. When the payload and the members of the
    /// Revision give no Blocks, the read of the Blocks is that of [`read_session`].
    pub(crate) async fn session(
        self,
        client: &crate::statement_cache::Client,
        scope: &ProjectScope,
        editor_session_id: &str,
        mut blocks: Vec<storyos_application::ManuscriptBlock>,
    ) -> Result<Option<EditorSession>, EditorSessionError> {
        let Some(row) = self.row else {
            return Ok(None);
        };
        if blocks.is_empty() {
            blocks = blocks_of_row(client, scope, &row).await?;
        }
        session_from_row(editor_session_id, &row, blocks, self.author_undo_frontier).map(Some)
    }
}
