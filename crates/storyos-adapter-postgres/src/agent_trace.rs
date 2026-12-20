//! The local Agent Trace reads the exact Project Scope with the Run read transaction.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{
    AgentRunKind, AgentRunStatus, CaptureOutcome, ConsolidationOutcome, IntentPassOutcome,
};

use super::{agent_run_database_error, agent_run_parse_error, end_agent_run_read};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

/// The facts of one Run that the local reader can show without private content.
pub struct AgentTraceSummary {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub task_outcome: &'static str,
    pub evidence: &'static str,
    pub parent_run_id: Option<String>,
}

impl PostgresProjectReader {
    /// The summary of one Run in the authenticated Project Scope, if available.
    pub async fn agent_trace_summary(
        &self,
        scope: &ProjectScope,
        run_id: &str,
    ) -> Result<Option<AgentTraceSummary>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = summary(&client, scope, run_id).await;
        end_agent_run_read(&client, result).await
    }
}

async fn summary(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<AgentTraceSummary>, CreateAgentRunError> {
    let Some(row) = client
        .query_opt(
            concat!(
                "SELECT run.run_kind, run.status, request.parent_run_id::text,
                        capture.outcome AS capture, consolidation.outcome AS consolidation,
                        intent.outcome AS intent,
                        CASE WHEN run.run_kind IN ('author', 'subrun') AND run.status = 'completed'
                             THEN EXISTS (SELECT 1 FROM (",
                crate::agent_run_final_answer::final_answer_rows!("run"),
                ") AS answer WHERE answer.text <> '') ELSE false END AS has_answer
                   FROM storyos.agent_runs AS run
                   JOIN storyos.projects USING (owner_user_id, project_id)
                   LEFT JOIN storyos.memory_captures AS capture USING (owner_user_id, project_id, run_id)
                   LEFT JOIN storyos.memory_consolidation_passes AS consolidation USING (owner_user_id, project_id, run_id)
                   LEFT JOIN storyos.intent_passes AS intent USING (owner_user_id, project_id, run_id)
                   LEFT JOIN storyos.subrun_requests AS request
                     ON (request.owner_user_id, request.project_id, request.subrun_run_id) =
                        (run.owner_user_id, run.project_id, run.run_id) AND run.run_kind = 'subrun'
                  WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                    AND run.run_id = $3::text::uuid
                    AND (run.run_kind <> 'subrun' OR request.parent_run_id IS NOT NULL)
                    AND current_user = 'storyos_runtime' AND session_user = current_user
                    AND row_security_active('storyos.agent_runs')",
            ),
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref(), &run_id],
        )
        .await
        .map_err(agent_run_database_error)?
    else {
        return Ok(None);
    };
    let damaged = || agent_run_parse_error(std::io::Error::other("Invalid Run metadata"));
    let kind = AgentRunKind::parse(row.get(0)).ok_or_else(damaged)?;
    let state = AgentRunStatus::parse(row.get(1)).ok_or_else(damaged)?;
    let available = match kind {
        AgentRunKind::Author | AgentRunKind::Subrun => match state {
            AgentRunStatus::Cancelled => Some("cancelled"),
            AgentRunStatus::Refused => Some("refused"),
            AgentRunStatus::Completed => row
                .get::<_, bool>("has_answer")
                .then_some("answer_recorded"),
            AgentRunStatus::Queued
            | AgentRunStatus::Claimed
            | AgentRunStatus::Paused
            | AgentRunStatus::Waiting => None,
        },
        AgentRunKind::MemoryCapture => [
            CaptureOutcome::ObservationsRecorded,
            CaptureOutcome::NoObservation,
            CaptureOutcome::StepLimit,
            CaptureOutcome::Failed,
        ]
        .map(CaptureOutcome::label)
        .into_iter()
        .find(|label| Some(*label) == row.get("capture")),
        AgentRunKind::MemoryConsolidation => [
            ConsolidationOutcome::Applied.label(),
            ConsolidationOutcome::NoOperation.label(),
            ConsolidationOutcome::Stale.label(),
            "failed",
        ]
        .into_iter()
        .find(|label| Some(*label) == row.get("consolidation")),
        AgentRunKind::IntentPass => [
            IntentPassOutcome::Recorded.label(),
            IntentPassOutcome::NotKept.label(),
            "failed",
        ]
        .into_iter()
        .find(|label| Some(*label) == row.get("intent")),
    };
    let (task_outcome, evidence) = match available {
        Some(outcome) => (outcome, "available"),
        None => match state {
            AgentRunStatus::Queued
            | AgentRunStatus::Claimed
            | AgentRunStatus::Paused
            | AgentRunStatus::Waiting => ("pending", "pending"),
            AgentRunStatus::Completed | AgentRunStatus::Cancelled | AgentRunStatus::Refused => {
                ("unknown", "missing")
            }
        },
    };
    Ok(Some(AgentTraceSummary {
        kind,
        state,
        task_outcome,
        evidence,
        parent_run_id: row.get("parent_run_id"),
    }))
}
