//! The shared test support from `command_sequence_tests/retry_tests.rs`.

use crate::PostgresProjectReader;
use crate::command_sequence::{ProjectCommand, settle_project_command};
use crate::shared_tests::command_sequence_support::{CommandCall, SequenceError, settlement_rows};
use crate::statement_cache::Client;
use storyos_application::ProjectCommandError;

/// Puts the key of `call` in progress, then retries.
///
/// Returns whether the retry is a binding conflict and the rows of the retry Receipt.
pub(crate) async fn in_progress_retry<C: ProjectCommand<Error: SequenceError>>(
    store: &PostgresProjectReader,
    admin: &Client,
    call: &CommandCall<C>,
) -> (bool, [i64; 5]) {
    let binding = &call.envelope.challenge_binding;
    admin
        .batch_execute(&format!(
            "INSERT INTO storyos.command_idempotency
               (owner_user_id, project_id, command_kind, idempotency_key,
                canonical_command_digest, outcome_kind)
             VALUES ('{}', '{}', '{}', '{}', '{}', 'in_progress')",
            binding.project_scope.owner_user_id.as_ref(),
            binding.project_scope.project_id.as_ref(),
            binding.command_kind,
            binding.idempotency_key,
            binding.canonical_command_digest,
        ))
        .await
        .unwrap();
    let retry = settle_project_command(store, &call.envelope, &call.input)
        .await
        .map_err(SequenceError::sequence);
    (
        matches!(retry, Err(ProjectCommandError::BindingConflict)),
        settlement_rows(admin, &call.envelope.ids.receipt_id).await,
    )
}
