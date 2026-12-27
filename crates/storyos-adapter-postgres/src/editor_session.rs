use sha2::{Digest, Sha256};
use storyos_application::{
    CommandTransactionError, EditorSession, EditorSessionError, EditorSessionLookup,
    EditorSessionSnapshot, EditorSessionStore, OpenEditorSession, ProjectCommandError,
    ProjectScope,
};

use super::*;
use crate::command_sequence::{KeyState, claim_key};
use crate::editor_session_acknowledgement::{
    decode_editor_session_acknowledgement, encode_editor_session_acknowledgement,
};
use crate::open_author_action::latest_open_author_action;
use crate::project_command_transaction::TransactionKind;
use crate::storage_activation_proof::require_release1_storage_activation_proof_on;
use storyos_application::AuthorUndoFrontierPlace;

impl EditorSessionStore for PostgresProjectReader {
    async fn create_editor_session(
        &self,
        request: &OpenEditorSession,
    ) -> Result<EditorSession, EditorSessionError> {
        let transaction = self
            .unstarted_transaction()
            .await
            .map_err(session_transaction_error)?;
        let client = &transaction.client;
        // The results come in the order of the statements, so the first problem is the answer.
        let (begun, proof, key) = tokio::join!(
            biased;
            self.begin(client, &request.project_scope, TransactionKind::Project),
            require_release1_storage_activation_proof_on(client),
            claim_key(client, &request.command_binding),
        );
        let session = async {
            begun.map_err(session_transaction_error)?;
            proof.map_err(|error| EditorSessionError::Unavailable(Box::new(error)))?;
            match key.map_err(session_key_error)? {
                KeyState::FirstUse => open_session(client, request).await,
                KeyState::Settled {
                    receipt_id: editor_session_id,
                } => replay_session(client, request, &editor_session_id).await,
                KeyState::InProgress | KeyState::Closed => Err(EditorSessionError::BindingConflict),
            }
        }
        .await;
        match session {
            Ok(session) => {
                transaction
                    .commit()
                    .await
                    .map_err(session_transaction_error)?;
                Ok(session)
            }
            Err(error) => {
                transaction
                    .rollback()
                    .await
                    .map_err(session_transaction_error)?;
                Err(error)
            }
        }
    }

    async fn read_editor_session(
        &self,
        request: &EditorSessionLookup,
    ) -> Result<Option<EditorSession>, EditorSessionError> {
        let client = self
            .connect_for_command()
            .await
            .map_err(session_transaction_error)?;
        client
            .batch_execute("BEGIN")
            .await
            .map_err(session_database_error)?;
        let result = async {
            set_project_scope(&client, &request.project_scope)
                .await
                .map_err(session_transaction_error)?;
            read_session(
                &client,
                &request.project_scope,
                request.editor_session_id.as_ref(),
                &request.client_binding,
            )
            .await
        }
        .await;
        match result {
            Ok(session) => {
                client
                    .batch_execute("COMMIT")
                    .await
                    .map_err(session_database_error)?;
                Ok(session)
            }
            Err(error) => {
                client
                    .batch_execute("ROLLBACK")
                    .await
                    .map_err(session_database_error)?;
                Err(error)
            }
        }
    }
}

/// The columns and joins of one Editor Session with its base Snapshot, then the conditions of the read.
macro_rules! session_query {
    ($conditions:literal) => {
        concat!(
            "SELECT session.client_session_binding_ref, session.client_session_generation::text,
                    session.client_contract_revision, session.security_policy_revision,
                    to_char(session.opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    snapshot.snapshot_id::text, snapshot.chapter_object_id::text,
                    snapshot.authoritative_revision_id::text,
                    snapshot.project_activity_position::text,
                    convert_from(payload.canonical_bytes, 'UTF8'),
                    to_char(snapshot.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
             FROM storyos.editor_sessions AS session
             JOIN storyos.editor_session_base_snapshots AS snapshot USING
               (owner_user_id, project_id, editor_session_id)
             JOIN storyos.authoritative_revisions AS revision
               ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id, revision.revision_id) =
                  (snapshot.owner_user_id, snapshot.project_id, snapshot.chapter_object_id, snapshot.authoritative_revision_id)
             JOIN storyos.authoritative_payloads AS payload
               ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                  (revision.owner_user_id, revision.project_id, revision.payload_id)
             WHERE session.owner_user_id = current_setting('storyos.owner_user_id')::uuid
               AND session.project_id = current_setting('storyos.project_id')::uuid
               AND session.editor_session_id = $1::text::uuid",
            $conditions
        )
    };
}

/// Opens the Editor Session of a key with no effect, and settles the key.
async fn open_session(
    client: &crate::statement_cache::Client,
    request: &OpenEditorSession,
) -> Result<EditorSession, EditorSessionError> {
    client
        .execute(
            "INSERT INTO storyos.editor_sessions
           (owner_user_id, project_id, editor_session_id, client_session_binding_ref,
            client_session_generation, client_contract_revision, security_policy_revision)
         VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5::text::numeric, $6, $7)",
            &[
                &request.project_scope.owner_user_id.as_ref(),
                &request.project_scope.project_id.as_ref(),
                &request.editor_session_id.as_ref(),
                &request.client_binding.binding_ref,
                &request.client_binding.session_generation.to_string(),
                &request.client_binding.client_contract_revision,
                &request.client_binding.security_policy_revision,
            ],
        )
        .await
        .map_err(session_database_error)?;
    let snapshot = client
        .query_opt(
            "INSERT INTO storyos.editor_session_base_snapshots
           (owner_user_id, project_id, snapshot_id, editor_session_id,
            chapter_object_id, authoritative_revision_id, project_activity_position)
         SELECT project.owner_user_id, project.project_id, $3::text::uuid, $4::text::uuid,
                project.current_chapter_id, head.current_revision_id,
                coalesce(counters.project_activity_position, 0)
         FROM storyos.projects AS project
         JOIN storyos.authoritative_heads AS head
           ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
              (project.owner_user_id, project.project_id, project.current_chapter_id)
         LEFT JOIN storyos.scope_counters AS counters
           ON (counters.owner_user_id, counters.project_id) =
              (project.owner_user_id, project.project_id)
         WHERE project.owner_user_id = $1::text::uuid AND project.project_id = $2::text::uuid
         RETURNING project_activity_position::text",
            &[
                &request.project_scope.owner_user_id.as_ref(),
                &request.project_scope.project_id.as_ref(),
                &request.snapshot_id,
                &request.editor_session_id.as_ref(),
            ],
        )
        .await
        .map_err(session_database_error)?;
    let snapshot = snapshot.ok_or(EditorSessionError::BindingConflict)?;
    let project_activity_position = snapshot
        .get::<_, String>(0)
        .parse::<u64>()
        .map_err(|error| EditorSessionError::Unavailable(Box::new(error)))?;
    crate::snapshot::persist_canonical_snapshot(
        client,
        &request.project_scope,
        &request.snapshot_id,
        project_activity_position,
    )
    .await
    .map_err(EditorSessionError::Unavailable)?;
    let session = read_session(
        client,
        &request.project_scope,
        request.editor_session_id.as_ref(),
        &request.client_binding,
    )
    .await?
    .ok_or(EditorSessionError::BindingConflict)?;
    let settled = client
        .execute(
            "UPDATE storyos.command_idempotency
         SET outcome_kind = 'settled', result_reference = $5,
             response_editor_session = $6::text::jsonb
         WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
           AND command_kind = $3 AND idempotency_key = $4::text::uuid",
            &[
                &request.project_scope.owner_user_id.as_ref(),
                &request.project_scope.project_id.as_ref(),
                &request.command_binding.command_kind,
                &request.command_binding.idempotency_key,
                &request.editor_session_id.as_ref(),
                &encode_editor_session_acknowledgement(&session),
            ],
        )
        .await
        .map_err(session_database_error)?;
    if settled != 1 {
        return Err(damaged("the key of an Editor Session did not settle"));
    }
    Ok(session)
}

async fn read_session(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    editor_session_id: &str,
    binding: &storyos_application::EditorClientBinding,
) -> Result<Option<EditorSession>, EditorSessionError> {
    let generation = binding.session_generation.to_string();
    let row = client
        .query_opt(
            session_query!(
                "
               AND session.client_session_binding_ref = $2
               AND session.client_session_generation = $3::text::numeric
               AND session.client_contract_revision = $4 AND session.security_policy_revision = $5"
            ),
            &[
                &editor_session_id,
                &binding.binding_ref,
                &generation,
                &binding.client_contract_revision,
                &binding.security_policy_revision,
            ],
        )
        .await
        .map_err(session_database_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let blocks = blocks_of_row(client, scope, &row).await?;
    let author_undo_frontier = latest_open_author_action(client, scope)
        .await
        .map_err(EditorSessionError::Unavailable)?;
    session_from_row(editor_session_id, &row, blocks, author_undo_frontier).map(Some)
}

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
    let reads = SessionReads {
        row: row.map_err(session_database_error)?,
        author_undo_frontier: author_undo_frontier.map_err(EditorSessionError::Unavailable)?,
    };
    let members: Vec<String> = members
        .map_err(session_database_error)?
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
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

fn session_from_row(
    editor_session_id: &str,
    row: &tokio_postgres::Row,
    blocks: Vec<storyos_application::ManuscriptBlock>,
    author_undo_frontier: Option<AuthorUndoFrontierPlace>,
) -> Result<EditorSession, EditorSessionError> {
    let unavailable =
        |error: std::num::ParseIntError| EditorSessionError::Unavailable(Box::new(error));
    let project_activity_position = row
        .get::<_, String>(8)
        .parse::<u64>()
        .map_err(unavailable)?;
    let chapter_id: String = row.get(6);
    let authoritative_revision_id: String = row.get(7);
    let (body, payload_digest_hex) =
        display_body_and_digest(&row.get::<_, String>(/*idx*/ 9), &blocks);
    Ok(EditorSession {
        editor_session_id: storyos_application::EditorSessionId::new(editor_session_id),
        client_binding: storyos_application::EditorClientBinding {
            binding_ref: row.get(0),
            session_generation: row.get::<_, String>(1).parse().map_err(unavailable)?,
            client_contract_revision: row.get(2),
            security_policy_revision: row.get(3),
        },
        opened_at: row.get(4),
        base_snapshot: EditorSessionSnapshot {
            snapshot_id: row.get(5),
            chapter_id,
            authoritative_revision_id,
            project_activity_position,
            payload_digest_hex,
            body,
            blocks,
            created_at: row.get(10),
        },
        author_undo_frontier,
    })
}

/// The first acknowledgement of a settled Create Editor Session (protocol section 7.3). A fence
/// without a captured acknowledgement predates the capture (ADR 0032).
async fn replay_session(
    client: &crate::statement_cache::Client,
    request: &OpenEditorSession,
    editor_session_id: &str,
) -> Result<EditorSession, EditorSessionError> {
    let scope = &request.project_scope;
    let stored: Option<String> = client
        .query_one(
            "SELECT response_editor_session::text FROM storyos.command_idempotency
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = $3 AND idempotency_key = $4::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &request.command_binding.command_kind,
                &request.command_binding.idempotency_key,
            ],
        )
        .await
        .map_err(session_database_error)?
        .get(/*idx*/ 0);
    let acknowledgement = decode_editor_session_acknowledgement(
        &stored.ok_or(EditorSessionError::HistoricalAcknowledgementUnavailable)?,
    )
    .map_err(|()| damaged("the stored Editor Session acknowledgement is damaged"))?;
    let binding = &request.client_binding;
    let generation = binding.session_generation.to_string();
    let row = client
        .query_opt(
            "SELECT to_char(session.opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.editor_sessions AS session
          LEFT JOIN storyos.authoritative_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id,
                     revision.revision_id) =
                    (session.owner_user_id, session.project_id, $6::text::uuid, $7::text::uuid)
          LEFT JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE session.owner_user_id = current_setting('storyos.owner_user_id')::uuid
                AND session.project_id = current_setting('storyos.project_id')::uuid
                AND session.editor_session_id = $1::text::uuid
                AND session.client_session_binding_ref = $2
                AND session.client_session_generation = $3::text::numeric
                AND session.client_contract_revision = $4 AND session.security_policy_revision = $5",
            &[
                &editor_session_id,
                &binding.binding_ref,
                &generation,
                &binding.client_contract_revision,
                &binding.security_policy_revision,
                &acknowledgement.chapter_id,
                &acknowledgement.authoritative_revision_id,
            ],
        )
        .await
        .map_err(session_database_error)?
        .ok_or(EditorSessionError::BindingConflict)?;
    let stored_payload: String = row
        .get::<_, Option<String>>(/*idx*/ 1)
        .ok_or_else(|| damaged("the acknowledged Authoritative Revision is missing"))?;
    let blocks = revision_blocks(
        client,
        scope,
        &acknowledgement.chapter_id,
        &acknowledgement.authoritative_revision_id,
        &stored_payload,
    )
    .await?;
    let (body, payload_digest_hex) = display_body_and_digest(&stored_payload, &blocks);
    Ok(EditorSession {
        editor_session_id: storyos_application::EditorSessionId::new(editor_session_id),
        client_binding: binding.clone(),
        opened_at: row.get(/*idx*/ 0),
        base_snapshot: EditorSessionSnapshot {
            snapshot_id: acknowledgement.snapshot_id,
            chapter_id: acknowledgement.chapter_id,
            authoritative_revision_id: acknowledgement.authoritative_revision_id,
            project_activity_position: acknowledgement.project_activity_position,
            payload_digest_hex,
            body,
            blocks,
            created_at: acknowledgement.created_at,
        },
        author_undo_frontier: acknowledgement.author_undo_frontier,
    })
}

/// The Blocks of the base Revision of one row of `session_query`.
async fn blocks_of_row(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    row: &tokio_postgres::Row,
) -> Result<Vec<storyos_application::ManuscriptBlock>, EditorSessionError> {
    revision_blocks(
        client,
        scope,
        row.get(/*idx*/ 6),
        row.get(/*idx*/ 7),
        row.get(/*idx*/ 9),
    )
    .await
}

/// The Blocks of one stored Revision payload.
async fn revision_blocks(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
    revision_id: &str,
    stored: &str,
) -> Result<Vec<storyos_application::ManuscriptBlock>, EditorSessionError> {
    crate::manuscript_block::load_or_upgrade_blocks(
        client,
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        chapter_id,
        revision_id,
        stored,
    )
    .await
    .map_err(session_database_error)
}

/// The display body and its digest of one stored Revision payload with `blocks`.
fn display_body_and_digest(
    stored: &str,
    blocks: &[storyos_application::ManuscriptBlock],
) -> (String, String) {
    let body = crate::manuscript_block::display_body_from_stored(stored, blocks);
    let digest = Sha256::digest(body.as_bytes()).iter().fold(
        String::with_capacity(/*capacity*/ 64),
        |mut encoded, byte| {
            use std::fmt::Write as _;
            write!(encoded, "{byte:02x}").expect("writing to String cannot fail");
            encoded
        },
    );
    (body, digest)
}

fn damaged(message: &str) -> EditorSessionError {
    EditorSessionError::Unavailable(message.into())
}

fn session_key_error(error: ProjectCommandError) -> EditorSessionError {
    match error {
        ProjectCommandError::BindingConflict => EditorSessionError::BindingConflict,
        ProjectCommandError::MissingProject => EditorSessionError::MissingProject,
        ProjectCommandError::HistoricalAcknowledgementUnavailable
        | ProjectCommandError::NotApplied
        | ProjectCommandError::Unavailable(_) => EditorSessionError::Unavailable(Box::new(error)),
    }
}

fn session_transaction_error(error: CommandTransactionError) -> EditorSessionError {
    EditorSessionError::Unavailable(Box::new(error))
}

fn session_database_error(error: tokio_postgres::Error) -> EditorSessionError {
    EditorSessionError::Unavailable(Box::new(error))
}

#[cfg(test)]
#[path = "editor_session_tests.rs"]
mod tests;
