//! The outcome of an Author Edit from the row of its idempotency key, and the close of the key
//! (ADR 0163).

use storyos_application::{
    ApplyAuthorEditOutcome, EditorClientBinding, ProjectCommandError, ProjectScope,
    author_edit_binding,
};
use storyos_contracts::CommandKind;

use super::*;
use crate::author_edit::read_settled_author_edit;
use crate::command_replay::{ReplayFault, read_snapshot};
use crate::command_sequence::{
    KeyState, SAVE_IN_PROGRESS, close_key, key_state, replay_problem, unavailable,
};
use crate::project_command_transaction::TransactionKind;
use crate::statement_cache::Client;

impl PostgresProjectReader {
    /// The outcome of the Author Edit with this key, or `None` when no Author Edit of the key has an
    /// effect and one can still apply. It writes nothing.
    pub async fn author_edit_outcome(
        &self,
        scope: &ProjectScope,
        client_binding: &EditorClientBinding,
        idempotency_key: &str,
    ) -> Result<Option<ApplyAuthorEditOutcome>, ProjectCommandError> {
        read_snapshot(self, scope, async |client| {
            let key = client
                .query_opt(
                    "SELECT outcome_kind, result_reference, canonical_command_digest
                       FROM storyos.command_idempotency
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND command_kind = $3 AND idempotency_key = $4::text::uuid",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &CommandKind::ApplyAuthorEdit.as_str(),
                        &idempotency_key,
                    ],
                )
                .await
                .map_err(|error| ReplayFault::Unavailable(error.into()))?;
            let Some(key) = key else {
                return Ok(None);
            };
            let state = key_state(key.get(/*idx*/ 0), key.get(/*idx*/ 1))
                .map_err(|error| ReplayFault::Unavailable(error.into()))?;
            let digest = key.get(/*idx*/ 2);
            let binding = author_edit_binding(scope, client_binding, digest, idempotency_key);
            outcome_of(client, &binding, state).await
        })
        .await
        .map_err(replay_problem)
    }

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
            outcome_of(client, &binding, key?)
                .await
                .map_err(replay_problem)?
                .ok_or_else(|| unavailable("the idempotency key did not close"))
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

async fn outcome_of(
    client: &Client,
    binding: &ProjectCommandChallengeBinding,
    key: KeyState,
) -> Result<Option<ApplyAuthorEditOutcome>, ReplayFault> {
    Ok(match key {
        KeyState::FirstUse => None,
        KeyState::InProgress => return Err(ReplayFault::Unavailable(SAVE_IN_PROGRESS.into())),
        KeyState::Closed => Some(ApplyAuthorEditOutcome::Closed),
        KeyState::Settled { receipt_id } => Some(ApplyAuthorEditOutcome::Committed(Box::new(
            read_settled_author_edit(client, binding, &receipt_id).await?,
        ))),
    })
}
