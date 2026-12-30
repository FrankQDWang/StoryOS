//! The shared steps of the AgentRun control commands: pauseAgentRun, cancelAgentRun, and
//! steerAgentRun.

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunControlRefusal, ProjectCommandError, ProjectScope, RefusableCommandError,
};
use storyos_core::{AgentRunKind, AgentRunStatus, ConversationPlace};

use crate::command_sequence::unavailable;

/// The AgentRun row that a control command locked.
pub(crate) struct LockedAgentRun {
    pub run_id: String,
    /// The fence generation that a pause or a cancellation gives.
    pub next_fence: u64,
    pub lifecycle: AgentRunStatus,
    pub conversation_id: String,
    pub author_message: String,
    pub active_decision_position: String,
    pub place: ConversationPlace,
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
                    active_decision_position::text, run_id::text, fence_token + 1,
                    EXISTS (SELECT 1 FROM storyos.agent_runs AS newer
                             WHERE (newer.owner_user_id, newer.project_id, newer.conversation_id) =
                                   (run.owner_user_id, run.project_id, run.conversation_id)
                               AND newer.run_id > run.run_id AND newer.run_kind = run.run_kind)
               FROM storyos.agent_runs AS run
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
        run_id: run.get(/*idx*/ 4),
        next_fence: u64::try_from(run.get::<_, i64>(/*idx*/ 5)).map_err(unavailable)?,
        place: match run.get(/*idx*/ 6) {
            true => ConversationPlace::BeforeNewerRun,
            false => ConversationPlace::Newest,
        },
    })
}

/// Sets the status of the locked AgentRuns `runs`, advances the fence token of each one, and clears
/// its lease. A cancelled Run keeps a wakeup when its
/// decision or successor Attempt is in flight, so a new Worker claim does the duties of the
/// cancellation; the command itself sends no destination request.
pub(crate) async fn fence_agent_runs(
    client: &Client,
    scope: &ProjectScope,
    runs: &[&str],
    status: FencedStatus,
) -> Result<(), ProjectCommandError> {
    let status = match status {
        FencedStatus::Paused => "paused",
        FencedStatus::Cancelled => "cancelled",
    };
    let fenced = client
        .execute(
            "UPDATE storyos.agent_runs AS run
                SET status = $4::text,
                    fence_token = fence_token + 1,
                    lease_expires_at = NULL,
                    wakeup_pending = $4::text = 'cancelled' AND EXISTS (
                      SELECT 1 FROM storyos.model_attempts AS attempt
                       WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                             (run.owner_user_id, run.project_id, run.run_id)
                         AND (attempt.attempt_role = 'successor'
                              OR (attempt.attempt_role = 'decision'
                                  AND attempt.decision_position = run.active_decision_position))
                         AND attempt.decision_id IS NULL AND attempt.dispatch_state = 'uncertain')
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = ANY($3::text[]::uuid[])",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &runs,
                &status,
            ],
        )
        .await
        .map_err(unavailable)?;
    match fenced == runs.len() as u64 {
        true => Ok(()),
        false => Err(unavailable("a locked Run has no fence")),
    }
}

#[cfg(test)]
#[path = "agent_run_control_race_tests.rs"]
mod race_tests;
