//! One atomic Run claim. The Worker Scope statement also samples the lock wait at this turn.

use std::sync::LazyLock;

use storyos_application::{
    AgentRunClaim, AgentRunWorkStore, BackgroundWork, ClaimedAgentRun, ProjectId, ProjectReadError,
    ProjectScope, UserId,
};
use storyos_core::{AgentRunKind, ModelAdapter};

use crate::{PostgresProjectReader, export_work::WORKER_SCOPE, read_error};

const COMMAND_WAITING: &str = "EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity
     WHERE datname = current_database() AND usename = session_user AND pid <> pg_backend_pid()
       AND state = 'active' AND wait_event_type = 'Lock'
       AND starts_with(application_name, 'storyos_command:'))";

static SCOPE_WITH_WAIT: LazyLock<String> =
    LazyLock::new(|| format!("{WORKER_SCOPE}, {COMMAND_WAITING} AS command_waiting"));
static INDEX_WAIT: LazyLock<String> = LazyLock::new(|| format!("SELECT {COMMAND_WAITING}"));

/// Set Worker Scope and sample the same command wait for a claim and before a new Memory request.
pub(crate) async fn worker_scope_with_wait(
    client: &impl crate::statement_cache::GenericClient,
) -> Result<BackgroundWork, tokio_postgres::Error> {
    let row = client.query_one(&SCOPE_WITH_WAIT, &[]).await?;
    Ok(BackgroundWork::for_command_lock_wait(
        row.get("command_waiting"),
    ))
}

impl AgentRunWorkStore for PostgresProjectReader {
    async fn background_work(&self) -> Result<BackgroundWork, ProjectReadError> {
        let client = self.connect().await?;
        let row = client
            .query_one(&INDEX_WAIT, &[])
            .await
            .map_err(read_error)?;
        Ok(BackgroundWork::for_command_lock_wait(row.get(0)))
    }

    async fn claim_next_agent_run(
        &self,
        adapters: &[ModelAdapter],
    ) -> Result<AgentRunClaim, ProjectReadError> {
        self.require_release1_storage_activation_proof()
            .await
            .map_err(ProjectReadError::unavailable)?;
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        let background = worker_scope_with_wait(&transaction)
            .await
            .map_err(read_error)?;
        let lease_seconds = i64::try_from(self.readable_export_lease_ttl.as_secs())
            .map_err(ProjectReadError::unavailable)?;
        let model_kinds = adapters
            .iter()
            .map(|adapter| adapter.kind())
            .collect::<Vec<_>>();
        let claimed = claim_agent_run_row(
            &transaction,
            lease_seconds,
            &model_kinds,
            background.queued_run_filter(),
        )
        .await?;
        if let Some(claim) = &claimed {
            end_subrun_claims(&transaction, claim).await?;
        }
        transaction.commit().await.map_err(read_error)?;
        Ok(AgentRunClaim {
            run: claimed,
            background,
        })
    }
}

/// A new claim of a parent Run moves the fence of each of its claimed Subruns in its Project scope.
/// Thus the Subrun work of an earlier claim of the parent stops (ADR 0103).
async fn end_subrun_claims(
    transaction: &crate::statement_cache::Transaction<'_>,
    claim: &ClaimedAgentRun,
) -> Result<(), ProjectReadError> {
    let scope = &claim.project_scope;
    transaction
        .execute(
            "SELECT set_config('storyos.scope_mode', '', true),
                    set_config('storyos.user_id', $1, true),
                    set_config('storyos.owner_user_id', $1, true),
                    set_config('storyos.project_id', $2, true)",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(read_error)?;
    transaction
        .execute(
            "UPDATE storyos.agent_runs AS subrun
                SET claim_generation = subrun.claim_generation + 1,
                    fence_token = subrun.claim_generation + 1
               FROM storyos.subrun_requests AS request
              WHERE request.parent_run_id = $1::text::uuid
                AND subrun.run_id = request.subrun_run_id AND subrun.status = 'claimed'",
            &[&claim.run_id],
        )
        .await
        .map(|_| ())
        .map_err(read_error)
}

/// Claims the next AgentRun whose Model Registration binds one of `model_kinds`. The Worker claims
/// only a Run of a dispatched kind or a cancelled Run with a wake-up, and a Run of the author
/// before background work, so ordinary writing does not wait for a capture (ADR 0094).
async fn claim_agent_run_row(
    transaction: &crate::statement_cache::Transaction<'_>,
    lease_seconds: i64,
    model_kinds: &[&str],
    queued_kind: Option<AgentRunKind>,
) -> Result<Option<ClaimedAgentRun>, ProjectReadError> {
    let run_kinds = AgentRunKind::DISPATCHED.map(AgentRunKind::name);
    let claimed = transaction
        .query_opt(
            "WITH next_work AS (
               SELECT run.owner_user_id, run.project_id, run.run_id
                 FROM storyos.agent_runs AS run
                 JOIN storyos.model_registration_revisions AS registration
                   ON registration.model_registration_revision = run.model_registration_revision
                WHERE registration.model_kind = ANY($2::text[])
                  -- The Worker selects a cancelled Subrun only for the duties of a cancelled
                  -- Run (ADR 0103).
                  AND (run.run_kind = ANY($3::text[]) OR run.status = 'cancelled')
                  AND ((run.status = 'queued' AND ($5::text IS NULL OR run.run_kind = $5))
                   OR (
                     run.status = 'claimed'
                     AND run.claim_generation > 0
                     AND run.lease_expires_at IS NOT NULL
                     AND run.lease_expires_at <= clock_timestamp()
                   )
                   OR (
                     run.status = 'cancelled'
                     AND run.wakeup_pending
                     AND (run.lease_expires_at IS NULL
                          OR run.lease_expires_at <= clock_timestamp())
                   ))
                ORDER BY run.status = 'cancelled', run.run_kind <> $4, run.run_id
                FOR UPDATE OF run SKIP LOCKED
                LIMIT 1
             )
             UPDATE storyos.agent_runs AS run
                SET claim_generation = run.claim_generation + 1,
                    fence_token = run.claim_generation + 1,
                    lease_expires_at = clock_timestamp()
                      + ($1::bigint * interval '1 second'),
                    wakeup_pending = run.status = 'cancelled' AND run.wakeup_pending,
                    status = CASE WHEN run.status = 'cancelled' THEN 'cancelled' ELSE 'claimed' END
               FROM next_work
              WHERE run.owner_user_id = next_work.owner_user_id
                AND run.project_id = next_work.project_id
                AND run.run_id = next_work.run_id
          RETURNING run.owner_user_id::text,
                    run.project_id::text,
                    run.run_id::text,
                    run.fence_token",
            &[
                &lease_seconds,
                &model_kinds,
                &run_kinds.as_slice(),
                &AgentRunKind::Author.name(),
                &queued_kind.map(AgentRunKind::name),
            ],
        )
        .await
        .map_err(read_error)?;
    Ok(claimed.map(|row| ClaimedAgentRun {
        project_scope: ProjectScope::new(
            UserId::new(row.get::<_, String>(0)),
            ProjectId::new(row.get::<_, String>(1)),
        ),
        run_id: row.get(2),
        fence_token: row.get(3),
    }))
}

#[cfg(test)]
#[path = "agent_run_claim_tests.rs"]
mod tests;
