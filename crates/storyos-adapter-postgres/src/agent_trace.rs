//! The local Agent Trace reads the exact Project Scope with the Run read transaction.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{AgentRunKind, AgentRunStatus, AgentTraceFacts, AgentTraceTask};

use super::{agent_run_database_error, agent_run_parse_error, end_agent_run_read};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

/// The facts of one Run that the local reader can show without private content.
pub struct AgentTraceSummary {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub task: AgentTraceTask,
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
                        capture.run_id IS NOT NULL AS has_capture, capture.outcome AS capture,
                        consolidation.run_id IS NOT NULL AS has_consolidation, consolidation.outcome AS consolidation,
                        intent.run_id IS NOT NULL AS has_intent, intent.outcome AS intent,
                        COALESCE(run.status = 'refused'
                            AND run.settlement->>'capability' = 'conversation_too_long', false) AS too_long,
                        CASE WHEN run.run_kind IN ('author', 'subrun') AND run.status = 'completed'
                             THEN COALESCE((SELECT octet_length(answer.text) FROM (",
                crate::agent_run_final_answer::final_answer_rows!("run"),
                ") AS answer LIMIT 1),
                             (SELECT 0 FROM (",
                crate::agent_run_final_answer::counted_finish_rows!("run"),
                ") AS counted WHERE counted.answer ~ ",
                crate::agent_run_final_answer::blank_answer_pattern!(),
                " LIMIT 1)) END AS answer_bytes,
                        run.run_kind = 'author' AND EXISTS (
                          SELECT 1 FROM storyos.tool_calls AS call
                          JOIN storyos.model_attempts AS attempt
                            ON (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.model_attempt_id) =
                               (call.owner_user_id, call.project_id, call.run_id, call.model_attempt_id)
                          JOIN storyos.proposals AS proposal
                            ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                               (call.owner_user_id, call.project_id, (attempt.payload #>> '{proposed_edit,proposal_id}')::uuid)
                           AND (proposal.source_run_id, proposal.source_decision_id) = (call.run_id, call.decision_id)
                         WHERE (call.owner_user_id, call.project_id, call.run_id) =
                               (run.owner_user_id, run.project_id, run.run_id)
                           AND call.state = 'settled' AND call.function_name = 'propose_edit') AS has_proposal,
                        run.run_kind = 'author' AND EXISTS (
                          SELECT 1 FROM storyos.tool_calls AS call
                          JOIN storyos.research_artifacts AS artifact
                            ON (artifact.owner_user_id, artifact.project_id, artifact.decision_id) =
                               (call.owner_user_id, call.project_id, call.decision_id)
                           AND (artifact.run_id, artifact.model_attempt_id) = (call.run_id, call.model_attempt_id)
                         WHERE (call.owner_user_id, call.project_id, call.run_id) =
                               (run.owner_user_id, run.project_id, run.run_id)
                           AND call.state = 'settled' AND call.function_name = 'submit_research') AS has_research_artifact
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
    let (has_background_record, background_outcome) = match kind {
        AgentRunKind::MemoryCapture => (row.get("has_capture"), row.get("capture")),
        AgentRunKind::MemoryConsolidation => {
            (row.get("has_consolidation"), row.get("consolidation"))
        }
        AgentRunKind::IntentPass => (row.get("has_intent"), row.get("intent")),
        AgentRunKind::Author | AgentRunKind::Subrun => (false, None),
    };
    let facts = AgentTraceFacts {
        kind,
        state,
        answer_bytes: row
            .get::<_, Option<i32>>("answer_bytes")
            .map(|bytes| bytes as usize),
        request_too_long: row.get("too_long"),
        has_proposal: row.get("has_proposal"),
        has_research_artifact: row.get("has_research_artifact"),
        has_background_record,
        background_outcome,
    };
    Ok(Some(AgentTraceSummary {
        kind,
        state,
        task: facts.task(),
        parent_run_id: row.get("parent_run_id"),
    }))
}
