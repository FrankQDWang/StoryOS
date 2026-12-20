//! A background Run can give its claim back between RunSteps for a queued Run of the author
//! (ADR 0094) or a Project command that waits for a lock.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{AgentRunKind, ModelAdapter};

use super::PostgresProjectReader;
use crate::agent_run_work::{complete_unavailable, update_run};

impl PostgresProjectReader {
    /// Only a queued Run that this Worker can claim counts. A Run that another claim locked
    /// does not count.
    pub(crate) async fn should_give_way(
        &self,
        position: u64,
        adapters: &[ModelAdapter],
    ) -> Result<bool, CompleteAgentRunError> {
        let unavailable = |error| CompleteAgentRunError::Unavailable(Box::new(error));
        let model_kinds = adapters
            .iter()
            .map(|adapter| adapter.kind())
            .collect::<Vec<_>>();
        let client = self.connect().await.map_err(unavailable)?;
        client
            .batch_execute("BEGIN")
            .await
            .map_err(complete_unavailable)?;
        let background = crate::agent_run_claim::worker_scope_with_wait(&*client)
            .await
            .map_err(complete_unavailable)?;
        let queued = client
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
            .map_err(complete_unavailable)?
            .is_some();
        client
            .batch_execute("COMMIT")
            .await
            .map_err(complete_unavailable)?;
        Ok(background.yields_to_author(position, queued))
    }

    /// Gives the claim of a background Run back to the queue between two RunSteps. The next
    /// claim continues the same RunStep.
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
