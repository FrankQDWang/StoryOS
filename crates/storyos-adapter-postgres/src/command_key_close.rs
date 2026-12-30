//! The close of the idempotency key of a command (ADR 0159): of a save, and of a message.

use storyos_application::{CreateAgentRunOutcome, ProjectCommandBinding, ProjectCommandError};

use super::*;
use crate::command_sequence::{KeyState, SAVE_IN_PROGRESS, close_key, unavailable};
use crate::project_command_transaction::TransactionKind;
use crate::statement_cache::Client;

impl PostgresProjectReader {
    /// Closes the key of `binding`, and gives `None`, or what `committed` reads from the Receipt of
    /// a command that applied first.
    pub(crate) async fn close_command_key<T>(
        &self,
        binding: &ProjectCommandBinding,
        committed: impl AsyncFnOnce(&Client, &str) -> Result<T, ProjectCommandError>,
    ) -> Result<Option<T>, ProjectCommandError> {
        let transaction = self.unstarted_transaction().await.map_err(unavailable)?;
        let client = &transaction.client;
        let (begun, key) = tokio::join!(
            biased;
            self.begin(client, &binding.project_scope, TransactionKind::Project),
            close_key(client, binding),
        );
        let closed = async {
            begun.map_err(unavailable)?;
            match key? {
                KeyState::Closed => Ok(None),
                KeyState::Settled { receipt_id } => committed(client, &receipt_id).await.map(Some),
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

    /// Closes the key of a message, and gives the AgentRun of a message that was admitted first.
    pub async fn close_agent_run_key(
        &self,
        binding: &ProjectCommandBinding,
    ) -> Result<CreateAgentRunOutcome, ProjectCommandError> {
        let scope = &binding.project_scope;
        let run = self
            .close_command_key(binding, async |client, receipt_id| {
                client
                    .query_one(
                        "SELECT run_id::text, conversation_id::text FROM storyos.agent_runs
                          WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                            AND receipt_id = $3::text::uuid",
                        &[
                            &scope.owner_user_id.as_ref(),
                            &scope.project_id.as_ref(),
                            &receipt_id,
                        ],
                    )
                    .await
                    .map_err(unavailable)
            })
            .await?;
        Ok(run.map_or(CreateAgentRunOutcome::Closed, |run| {
            CreateAgentRunOutcome::Committed {
                run_id: run.get(/*idx*/ 0),
                conversation_id: run.get(/*idx*/ 1),
            }
        }))
    }
}
