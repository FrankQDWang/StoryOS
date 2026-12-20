//! The current tail of the two Agent Trace views in one database snapshot.

use storyos_application::{CreateAgentRunError, ProjectScope};

use super::{
    AgentTraceCalls, AgentTraceSteps, agent_run_database_error, agent_trace_calls,
    agent_trace_steps, end_agent_run_read,
};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

/// An earlier cursor identifies the last row before the included page.
pub struct AgentTraceProgress {
    pub steps_after: Option<String>,
    pub calls_after: Option<String>,
    pub steps: AgentTraceSteps,
    pub calls: AgentTraceCalls,
}

impl PostgresProjectReader {
    /// Read one current page per view. No checkout survives the read.
    pub async fn agent_trace_progress(
        &self,
        scope: &ProjectScope,
        run_id: &str,
    ) -> Result<Option<AgentTraceProgress>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = progress(&client, scope, run_id).await;
        end_agent_run_read(&client, result).await
    }
}

const CURSORS: &str = "SELECT (SELECT position::text FROM (
            SELECT DISTINCT decision_position AS position FROM storyos.model_attempts
             WHERE (owner_user_id, project_id, run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
             ORDER BY decision_position DESC OFFSET $4 LIMIT 1
         ) AS earlier) AS steps_after,
         (SELECT tool_call_id::text FROM storyos.tool_calls
           WHERE (owner_user_id, project_id, run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
           ORDER BY decision_position DESC, call_position DESC, tool_call_id DESC OFFSET $5 LIMIT 1) AS calls_after
         FROM storyos.agent_runs AS run JOIN storyos.projects USING (owner_user_id, project_id)
        WHERE (owner_user_id, project_id, run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
          AND current_user = 'storyos_runtime' AND session_user = current_user
          AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.tool_calls')
          AND row_security_active('storyos.model_attempts')";

async fn progress(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<AgentTraceProgress>, CreateAgentRunError> {
    let row = client
        .query_opt(
            CURSORS,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &agent_trace_steps::PAGE_SIZE,
                &agent_trace_calls::PAGE_SIZE,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let Some(row) = row else { return Ok(None) };
    let steps_after: Option<String> = row.get("steps_after");
    let calls_after: Option<String> = row.get("calls_after");
    // The first position is zero. A cursor before zero skips the Project Activity read of inputs.
    let after = steps_after.as_deref().unwrap_or("-1");
    let Some(steps) = agent_trace_steps::steps(client, scope, run_id, Some(after)).await? else {
        return Ok(None);
    };
    let Some(calls) = agent_trace_calls::calls(
        client,
        scope,
        run_id,
        agent_trace_calls::Window::Page(calls_after.as_deref()),
    )
    .await?
    else {
        return Ok(None);
    };
    Ok(Some(AgentTraceProgress {
        steps_after,
        calls_after,
        steps,
        calls,
    }))
}
