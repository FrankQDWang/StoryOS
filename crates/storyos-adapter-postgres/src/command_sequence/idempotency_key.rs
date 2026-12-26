//! The row of an idempotency key: one key has one command digest and one effect (ADR 0163).

use storyos_application::{ProjectCommandChallengeBinding, ProjectCommandError};
use tokio_postgres::error::SqlState;
use tokio_postgres::types::ToSql;

use super::unavailable;
use crate::statement_cache::Client;

/// The fault of a stored key of a save in progress: a save settles in the transaction of its claim.
pub(crate) const SAVE_IN_PROGRESS: &str = "the idempotency key of a save is in progress";

/// What the row of an idempotency key permits its command to do.
pub(crate) enum KeyState {
    /// No command of the key has an effect. The transaction that claimed the key can write it.
    FirstUse,
    /// A command of the key wrote this Domain Receipt.
    Settled { receipt_id: String },
    /// The Admission of the key is committed, and a later step settles it.
    InProgress,
    /// The key is closed, so no command of the key applies.
    Closed,
}

/// Claims the key for a command, in one group: the insert makes a second command of the key wait
/// for the end of this transaction, and the read has the lock of the row.
pub(crate) async fn claim_key(
    client: &Client,
    binding: &ProjectCommandChallengeBinding,
) -> Result<KeyState, ProjectCommandError> {
    write_and_read_key(
        client,
        binding,
        "INSERT INTO storyos.command_idempotency
           (owner_user_id, project_id, command_kind, idempotency_key, canonical_command_digest)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4::text::uuid, $5)
         ON CONFLICT DO NOTHING",
    )
    .await
}

/// Closes a key that has no effect. A command of the key that runs now ends first.
pub(crate) async fn close_key(
    client: &Client,
    binding: &ProjectCommandChallengeBinding,
) -> Result<KeyState, ProjectCommandError> {
    write_and_read_key(
        client,
        binding,
        "INSERT INTO storyos.command_idempotency AS key
           (owner_user_id, project_id, command_kind, idempotency_key, canonical_command_digest,
            outcome_kind)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4::text::uuid, $5, 'closed')
         ON CONFLICT (owner_user_id, project_id, command_kind, idempotency_key)
         DO UPDATE SET outcome_kind = 'closed'
          WHERE key.outcome_kind = 'pending'
            AND key.canonical_command_digest = EXCLUDED.canonical_command_digest",
    )
    .await
}

async fn write_and_read_key(
    client: &Client,
    binding: &ProjectCommandChallengeBinding,
    write: &str,
) -> Result<KeyState, ProjectCommandError> {
    let key: [&(dyn ToSql + Sync); 5] = [
        &binding.project_scope.owner_user_id.as_ref(),
        &binding.project_scope.project_id.as_ref(),
        &binding.command_kind,
        &binding.idempotency_key,
        &binding.canonical_command_digest,
    ];
    let (written, row) = tokio::join!(
        biased;
        client.execute(write, &key),
        client.query_one(
            "SELECT canonical_command_digest, outcome_kind, result_reference
               FROM storyos.command_idempotency
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = $3 AND idempotency_key = $4::text::uuid
                FOR UPDATE",
            &key[..4],
        ),
    );
    written.map_err(|error| {
        // The one foreign key of this row is the Project; its check ignores RLS.
        if error.code() == Some(&SqlState::FOREIGN_KEY_VIOLATION) {
            ProjectCommandError::MissingProject
        } else {
            unavailable(error)
        }
    })?;
    let row = row.map_err(unavailable)?;
    if row.get::<_, String>(/*idx*/ 0) != binding.canonical_command_digest {
        return Err(ProjectCommandError::BindingConflict);
    }
    key_state(row.get(/*idx*/ 1), row.get(/*idx*/ 2))
}

/// The state of a key from its stored outcome kind and result reference.
pub(crate) fn key_state(
    outcome_kind: &str,
    result_reference: Option<String>,
) -> Result<KeyState, ProjectCommandError> {
    match (outcome_kind, result_reference) {
        ("pending", _) => Ok(KeyState::FirstUse),
        ("settled", Some(receipt_id)) => Ok(KeyState::Settled { receipt_id }),
        ("in_progress", _) => Ok(KeyState::InProgress),
        ("closed", _) => Ok(KeyState::Closed),
        _ => Err(unavailable("the idempotency key has an unknown state")),
    }
}
