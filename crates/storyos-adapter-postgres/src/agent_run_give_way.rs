//! A Project command that waits for a lock can delay a new background request. A queued Run
//! of the author can delay the next request between two RunSteps (ADR 0094).

use storyos_application::{
    BackgroundWork, ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError,
};
use storyos_core::{AgentRunKind, ModelAdapter};

use super::PostgresProjectReader;
use crate::agent_run_work::{complete_unavailable, update_run};
use crate::statement_cache::Client;

impl PostgresProjectReader {
    /// The active RunStep has no Attempt. Sample the command wait in the same Worker Scope
    /// statement as a claim. Release the connection before the Project transaction.
    pub(crate) async fn give_way_if_needed(
        &self,
        claim: &ClaimedAgentRun,
        position: u64,
        adapters: &[ModelAdapter],
    ) -> Result<Option<CompleteAgentRun>, CompleteAgentRunError> {
        let background = {
            let client = self
                .connect()
                .await
                .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
            client
                .batch_execute("BEGIN")
                .await
                .map_err(complete_unavailable)?;
            let background = crate::agent_run_claim::worker_scope_with_wait(&*client)
                .await
                .map_err(complete_unavailable)?;
            let queued = background.checks_author_queue(position)
                && author_run_queued(&client, adapters).await?;
            client
                .batch_execute("COMMIT")
                .await
                .map_err(complete_unavailable)?;
            if !background.defers_request(position, queued) {
                return Ok(None);
            }
            background
        };

        self.give_back(claim).await?;
        let result = match background {
            BackgroundWork::DeferredForCommand => {
                tracing::info!(
                    parent: None, "Worker background request deferred for a command lock wait"
                );
                CompleteAgentRun::DeferredForCommand
            }
            BackgroundWork::Ready => {
                tracing::info!(
                    parent: None, "Worker background request deferred for a queued author Run"
                );
                CompleteAgentRun::DeferredForAuthorRun
            }
        };
        Ok(Some(result))
    }

    /// The next claim continues at the same RunStep.
    pub(crate) async fn give_back(
        &self,
        claim: &ClaimedAgentRun,
    ) -> Result<(), CompleteAgentRunError> {
        let transaction = self
            .begin_serializable_project_command_transaction(&claim.project_scope)
            .await
            .map_err(complete_unavailable)?;
        let given = update_run(
            &transaction.client,
            claim,
            "queued",
            /*settlement*/ None,
            /*clear_lease*/ true,
        )
        .await;
        match given {
            Ok(()) => transaction.commit().await.map_err(complete_unavailable),
            Err(error) => {
                let _rollback = transaction.rollback().await;
                Err(error)
            }
        }
    }
}

/// The Model Registration of a queued author Run must bind a model kind that this Worker
/// supports. A Run that another claim locked does not count.
async fn author_run_queued(
    client: &Client,
    adapters: &[ModelAdapter],
) -> Result<bool, CompleteAgentRunError> {
    let model_kinds = adapters
        .iter()
        .map(|adapter| adapter.kind())
        .collect::<Vec<_>>();
    let row = client
        .query_opt(
            "SELECT 1
               FROM storyos.agent_runs AS author
               JOIN storyos.model_registration_revisions AS registration
                 ON registration.model_registration_revision = author.model_registration_revision
              WHERE author.run_kind = $1 AND author.status = 'queued'
                AND registration.model_kind = ANY($2::text[])
              LIMIT 1
                FOR UPDATE OF author SKIP LOCKED",
            &[&AgentRunKind::Author.name(), &model_kinds],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(row.is_some())
}
