//! The shared steps of the AgentRun control commands: pauseAgentRun, cancelAgentRun, and
//! steerAgentRun.

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunControlRefusal, ProjectCommandError, ProjectScope, RefusableCommandError,
};
use storyos_core::{AgentRunKind, AgentRunStatus};

use crate::command_sequence::unavailable;

/// The AgentRun row that a control command locked.
pub(crate) struct LockedAgentRun {
    pub lifecycle: AgentRunStatus,
    pub conversation_id: String,
    pub author_message: String,
    pub active_decision_position: String,
}

/// The status that a pause or a cancel fences the Run at.
pub(crate) enum FencedStatus {
    Paused,
    Cancelled,
}

/// Locks the AgentRun row of the Project and parses its status. A missing AgentRun is a refusal
/// before Admission. A background Run is not a Run of the author, so the three control commands
/// refuse it as a missing Run (ADR 0094).
pub(crate) async fn lock_agent_run(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<LockedAgentRun, RefusableCommandError<AgentRunControlRefusal>> {
    let run = client
        .query_opt(
            "SELECT status, conversation_id::text, author_message,
                    active_decision_position::text
               FROM storyos.agent_runs
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND run_kind = $4
              FOR UPDATE",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &AgentRunKind::Author.name(),
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(RefusableCommandError::RefusedBeforeAdmission(
            AgentRunControlRefusal::MissingRun,
        ))?;
    let status = run.get::<_, String>(/*idx*/ 0);
    let lifecycle = AgentRunStatus::parse(&status)
        .ok_or_else(|| unavailable(format!("unsupported AgentRun status {status}")))?;
    Ok(LockedAgentRun {
        lifecycle,
        conversation_id: run.get(/*idx*/ 1),
        author_message: run.get(/*idx*/ 2),
        active_decision_position: run.get(/*idx*/ 3),
    })
}

/// Sets the status of the locked AgentRuns, advances the fence token of each one, and clears its
/// lease. Gives the new fence generation of the Run `run_id`. A cancelled Run keeps a wakeup when its
/// decision or successor Attempt is in flight, so a new Worker claim does the duties of the
/// cancellation; the command itself sends no destination request.
pub(crate) async fn fence_agent_runs(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    subruns: &[String],
    status: FencedStatus,
) -> Result<u64, ProjectCommandError> {
    let status = match status {
        FencedStatus::Paused => "paused",
        FencedStatus::Cancelled => "cancelled",
    };
    let fenced = client
        .query(
            "UPDATE storyos.agent_runs AS run
                SET status = $5::text,
                    fence_token = fence_token + 1,
                    lease_expires_at = NULL,
                    wakeup_pending = $5::text = 'cancelled' AND EXISTS (
                      SELECT 1 FROM storyos.model_attempts AS attempt
                       WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                             (run.owner_user_id, run.project_id, run.run_id)
                         AND (attempt.attempt_role = 'successor'
                              OR (attempt.attempt_role = 'decision'
                                  AND attempt.decision_position = run.active_decision_position))
                         AND attempt.decision_id IS NULL AND attempt.dispatch_state = 'uncertain')
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = ANY($3::text::uuid || $4::text[]::uuid[])
          RETURNING run_id::text, fence_token",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &subruns,
                &status,
            ],
        )
        .await
        .map_err(unavailable)?;
    let run = (fenced.iter()).find(|row| row.get::<_, &str>(/*idx*/ 0) == run_id);
    let run = run.ok_or_else(|| unavailable("the locked Run has no fence"))?;
    u64::try_from(run.get::<_, i64>(/*idx*/ 1)).map_err(unavailable)
}

#[cfg(test)]
#[path = "agent_run_control_race_tests.rs"]
mod race_tests;
