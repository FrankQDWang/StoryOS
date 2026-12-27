//! The close of the idempotency key of an Author Edit (ADR 0163).

use storyos_application::{
    ApplyAuthorEditOutcome, EditorClientBinding, ProjectCommandError, ProjectScope,
    author_edit_binding,
};

use super::*;
use crate::author_edit::read_settled_author_edit;
use crate::command_sequence::{KeyState, SAVE_IN_PROGRESS, close_key, replay_problem, unavailable};
use crate::project_command_transaction::TransactionKind;

impl PostgresProjectReader {
    /// Closes the key of the Author Edit with this digest, and gives its outcome: the Receipt of an
    /// Author Edit that applied first, or `Closed`.
    pub async fn close_author_edit_key(
        &self,
        scope: &ProjectScope,
        client_binding: &EditorClientBinding,
        idempotency_key: &str,
        canonical_command_digest: String,
    ) -> Result<ApplyAuthorEditOutcome, ProjectCommandError> {
        let binding = author_edit_binding(
            scope,
            client_binding,
            canonical_command_digest,
            idempotency_key,
        );
        let transaction = self.unstarted_transaction().await.map_err(unavailable)?;
        let client = &transaction.client;
        let (begun, key) = tokio::join!(
            biased;
            self.begin(client, scope, TransactionKind::Project),
            close_key(client, &binding),
        );
        let closed = async {
            begun.map_err(unavailable)?;
            match key? {
                KeyState::Closed => Ok(ApplyAuthorEditOutcome::Closed),
                KeyState::Settled { receipt_id } => {
                    Ok(ApplyAuthorEditOutcome::Committed(Box::new(
                        read_settled_author_edit(client, &binding, &receipt_id)
                            .await
                            .map_err(replay_problem)?,
                    )))
                }
                KeyState::InProgress => Err(unavailable(SAVE_IN_PROGRESS)),
                KeyState::FirstUse => Err(unavailable("the idempotency key did not close")),
            }
        }
        .await;
        match closed {
            Ok(outcome) => {
                transaction.commit().await.map_err(unavailable)?;
                Ok(outcome)
            }
            Err(error) => {
                transaction.rollback().await.map_err(unavailable)?;
                Err(error)
            }
        }
    }
}
