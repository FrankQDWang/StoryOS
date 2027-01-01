//! The local Agent Trace reads the exact Project Scope with the Run read transaction.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_contracts::CommandKind;
use storyos_core::{
    AgentRunKind, AgentRunStatus, AgentTraceFacts, AgentTraceTask, HOST_TOOL_REGISTRATION,
    WRITE_MEMORY_TOOL_SPEC,
};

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

// Both the Run summary and the ToolCall page use the records of the same Decision.
macro_rules! effect_links {
    () => {
        " LEFT JOIN LATERAL (
          SELECT proposal.proposal_id, proposal.source_decision_id <> call.decision_id AS revised
            FROM storyos.model_attempts AS attempt
            JOIN storyos.proposals AS proposal
              ON (proposal.owner_user_id, proposal.project_id) = (call.owner_user_id, call.project_id)
             AND proposal.proposal_id = CASE WHEN
                 pg_input_is_valid(attempt.payload #>> '{proposed_edit,proposal_id}', 'uuid')
                 THEN (attempt.payload #>> '{proposed_edit,proposal_id}')::uuid END
           WHERE call.function_name = 'propose_edit'
             AND (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.model_attempt_id) =
                 (call.owner_user_id, call.project_id, call.run_id, call.model_attempt_id)
             AND (attempt.decision_id, attempt.decision_position) = (call.decision_id, call.decision_position)
             AND ((proposal.source_run_id, proposal.source_decision_id) = (call.run_id, call.decision_id)
               OR EXISTS (
                  SELECT 1 FROM storyos.proposal_generations AS generation
                    JOIN storyos.proposal_stream_events AS event USING (owner_user_id, project_id, generation_id, proposal_id)
                    JOIN storyos.proposal_operations AS operation USING (owner_user_id, project_id, proposal_id)
                   WHERE (generation.owner_user_id, generation.project_id, generation.proposal_id, generation.run_id) =
                         (proposal.owner_user_id, proposal.project_id, proposal.proposal_id, call.run_id)
                     AND attempt.payload #>> '{proposed_edit,decision_id}' = call.decision_id::text
                     AND attempt.payload #> '{proposed_edit,locations}' @> jsonb_build_array(jsonb_build_object(
                         'chapter_id', proposal.chapter_id::text, 'manuscript_block_id', operation.manuscript_block_id::text,
                         'outcome', jsonb_build_object('kind', 'revised', 'proposal_id', proposal.proposal_id::text,
                             'revision_id', event.revision_id::text, 'operation_id', operation.operation_id::text)))))
           LIMIT 1
        ) AS proposal ON true
        LEFT JOIN LATERAL (
          SELECT artifact.research_artifact_id FROM storyos.research_artifacts AS artifact
           WHERE call.function_name = 'submit_research'
             AND (artifact.owner_user_id, artifact.project_id, artifact.decision_id) =
                 (call.owner_user_id, call.project_id, call.decision_id)
             AND (artifact.run_id, artifact.model_attempt_id) = (call.run_id, call.model_attempt_id)
           LIMIT 1
        ) AS artifact ON true "
    };
}
pub(super) use effect_links;

pub(super) async fn summary(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<AgentTraceSummary>, CreateAgentRunError> {
    // The Host writes the Memory version before it settles the call in the same transaction.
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
                        CASE WHEN run.run_kind = 'author' AND run.status = 'completed' AND EXISTS (
                          SELECT 1 FROM storyos.model_attempts AS attempt
                           WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                                 (run.owner_user_id, run.project_id, run.run_id)
                             AND attempt.decision_position = run.active_decision_position
                             AND attempt.attempt_role IN ('decision', 'successor')
                             AND attempt.dispatch_state = 'settled'
                             AND attempt.continuation_binding_id IS NOT NULL
                             AND attempt.decision_id IS NULL AND attempt.payload -> 'decision' = 'null'::jsonb
                        ) THEN run.active_decision_position::text END AS bound_step_without_decision,
                        EXISTS (SELECT 1 FROM storyos.model_attempts AS attempt
                                 WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                                       (run.owner_user_id, run.project_id, run.run_id)
                                   AND attempt.payload ? 'proposed_replacement') AS has_replacement,
                        effect.has_proposal, effect.has_research_artifact,
                        effect.has_memory_write, effect.missing_result
                   FROM storyos.agent_runs AS run
                   JOIN storyos.projects USING (owner_user_id, project_id)
                  CROSS JOIN LATERAL (
                     SELECT count(proposal_id) > 0 AS has_proposal,
                            count(artifact_id) > 0 AS has_research_artifact,
                            count(*) FILTER (WHERE memory_write) > 0 AS has_memory_write,
                            count(*) FILTER (WHERE COALESCE(result_bytes, 0) = 0 OR
                                (proposal_id IS NULL AND artifact_id IS NULL AND NOT memory_write)) > 0
                                AS missing_result
                       FROM (
                         SELECT call.result_bytes, proposal.proposal_id,
                                artifact.research_artifact_id AS artifact_id,
                                call.registration_id = $4 AND call.tool_spec_revision = $5
                                    AND call.function_name = $6 AS memory_write
                           FROM storyos.tool_calls AS call ",
                effect_links!(),
                " WHERE run.run_kind = 'author' AND call.state = 'settled'
                            AND (call.owner_user_id, call.project_id, call.run_id) =
                                (run.owner_user_id, run.project_id, run.run_id)
                            AND call.function_name IN ('propose_edit', 'submit_research', $6)
                       ) AS linked
                  ) AS effect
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
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &HOST_TOOL_REGISTRATION.id,
                &WRITE_MEMORY_TOOL_SPEC.revision,
                &WRITE_MEMORY_TOOL_SPEC.operation.function_name(),
            ],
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
        bound_step_without_decision: row
            .get::<_, Option<&str>>("bound_step_without_decision")
            .map(str::parse)
            .transpose()
            .map_err(agent_run_parse_error)?,
        request_too_long: row.get("too_long"),
        has_proposal: row.get("has_proposal"),
        has_replacement: row.get("has_replacement"),
        has_research_artifact: row.get("has_research_artifact"),
        has_memory_write: row.get("has_memory_write"),
        missing_result: row.get("missing_result"),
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

/// Metadata only. A recorded time is one point, never the interval of the Run.
pub struct AgentTraceCandidate {
    pub run_id: String,
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub conversation_id: Option<String>,
    pub predecessor_run_id: Option<String>,
    pub version_of_run_id: Option<String>,
    pub parent_run_id: Option<String>,
    pub capture: Option<AgentTraceTask>,
    pub first_source_run_id: Option<String>,
    pub last_source_run_id: Option<String>,
    pub time_kind: String,
    pub time_us: Option<i64>,
}

/// The cursor is only a position in the Project index. A pair selects both Runs explicitly.
pub enum AgentTraceSelection<'a> {
    Page { after: Option<&'a str> },
    Pair { left: &'a str, right: &'a str },
}

impl AgentTraceSelection<'_> {
    pub const PAGE_SIZE: usize = 16;
}

impl PostgresProjectReader {
    /// Reads in ascending Run ID order. A page includes up to one extra row after PAGE_SIZE
    /// for the next cursor. A pair returns only the distinct Runs found, in the same index
    /// order. The caller requires both. An inaccessible Project gives no result.
    pub async fn agent_trace_candidates(
        &self,
        scope: &ProjectScope,
        selection: AgentTraceSelection<'_>,
    ) -> Result<Option<Vec<AgentTraceCandidate>>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = candidates(&client, scope, selection).await;
        end_agent_run_read(&client, result).await
    }
}

// Bound the Run keys before the time and symptom checks. Each lookup uses one scoped key.
// An absent first key starts at the least UUID. A key only orders a page of the index.
macro_rules! candidate_query {
    ($filter:literal) => {
        concat!("WITH page AS MATERIALIZED (
             SELECT owner_user_id, project_id, run_id, run_kind, status, receipt_id, conversation_id,
                    predecessor_run_id, version_of_run_id
               FROM storyos.agent_runs
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
", $filter, "
         )
         SELECT run.run_id::text, run.run_kind, run.status, run.conversation_id::text,
                run.predecessor_run_id::text, run.version_of_run_id::text, request.parent_run_id::text,
                capture.started_at IS NOT NULL AS has_capture, capture.outcome,
                capture.first_run_id::text, capture.last_run_id::text,
                CASE WHEN receipt.created_at IS NOT NULL THEN 'admission_receipt_created_at'
                     WHEN capture.started_at IS NOT NULL THEN 'capture_started_at'
                     WHEN consolidation.started_at IS NOT NULL THEN 'consolidation_started_at'
                     WHEN intent.started_at IS NOT NULL THEN 'intent_started_at'
                     WHEN event.recorded_at IS NOT NULL THEN 'first_run_event_recorded_at'
                     ELSE 'unknown' END AS time_kind,
                (extract(epoch FROM COALESCE(receipt.created_at, capture.started_at,
                    consolidation.started_at, intent.started_at, event.recorded_at)) * 1000000)::bigint AS time_us
           FROM storyos.projects AS project
           LEFT JOIN page AS run USING (owner_user_id, project_id)
           LEFT JOIN LATERAL (
               SELECT created_at FROM storyos.domain_receipts
                WHERE (owner_user_id, project_id, receipt_id) = (run.owner_user_id, run.project_id, run.receipt_id)
                  AND run.run_kind = 'author' AND command_kind = $5::text LIMIT 1
           ) AS receipt ON true
           LEFT JOIN LATERAL (
               SELECT outcome, started_at, first_run_id, last_run_id FROM storyos.memory_captures
                WHERE (owner_user_id, project_id, run_id) = (run.owner_user_id, run.project_id, run.run_id)
                  AND run.run_kind = 'memory_capture' LIMIT 1
           ) AS capture ON true
           LEFT JOIN LATERAL (
               SELECT started_at FROM storyos.memory_consolidation_passes
                WHERE (owner_user_id, project_id, run_id) = (run.owner_user_id, run.project_id, run.run_id)
                  AND run.run_kind = 'memory_consolidation' LIMIT 1
           ) AS consolidation ON true
           LEFT JOIN LATERAL (
               SELECT started_at FROM storyos.intent_passes
                WHERE (owner_user_id, project_id, run_id) = (run.owner_user_id, run.project_id, run.run_id)
                  AND run.run_kind = 'intent_pass' LIMIT 1
           ) AS intent ON true
           LEFT JOIN LATERAL (
               SELECT parent_run_id FROM storyos.subrun_requests
                WHERE (owner_user_id, project_id, subrun_run_id) = (run.owner_user_id, run.project_id, run.run_id)
                  AND run.run_kind = 'subrun' LIMIT 1
           ) AS request ON true
           LEFT JOIN LATERAL (
               SELECT recorded_at FROM storyos.agent_run_events
                WHERE (owner_user_id, project_id, run_id) = (run.owner_user_id, run.project_id, run.run_id)
                  AND COALESCE(receipt.created_at, capture.started_at, consolidation.started_at, intent.started_at) IS NULL
                ORDER BY event_position LIMIT 1
           ) AS event ON true
          WHERE project.owner_user_id = $1::text::uuid AND project.project_id = $2::text::uuid
            AND current_user = 'storyos_runtime' AND session_user = current_user
            AND row_security_active('storyos.agent_runs')
          ORDER BY run.run_id")
    }
}

pub(super) async fn candidates(
    client: &Client,
    scope: &ProjectScope,
    selection: AgentTraceSelection<'_>,
) -> Result<Option<Vec<AgentTraceCandidate>>, CreateAgentRunError> {
    let owner = scope.owner_user_id.as_ref();
    let project = scope.project_id.as_ref();
    let command = CommandKind::CreateAgentRun.as_str();
    let rows = match selection {
        AgentTraceSelection::Page { after } => {
            let limit = AgentTraceSelection::PAGE_SIZE as i64 + 1;
            client.query(
                candidate_query!("AND run_id >= COALESCE($3::text::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
                AND run_id IS DISTINCT FROM $3::text::uuid
              ORDER BY run_id LIMIT $4"),
                &[&owner, &project, &after, &limit, &command],
            ).await
        }
        AgentTraceSelection::Pair { left, right } => client.query(
            candidate_query!("AND run_id IN ($3::text::uuid, $4::text::uuid)"),
            &[&owner, &project, &left, &right, &command],
        ).await,
    }.map_err(agent_run_database_error)?;
    if rows.is_empty() {
        return Ok(None);
    }
    let damaged = || agent_run_parse_error(std::io::Error::other("Invalid Run metadata"));
    let mut records = Vec::new();
    for row in rows {
        let Some(run_id) = row.get("run_id") else {
            continue;
        };
        let kind = AgentRunKind::parse(row.get("run_kind")).ok_or_else(damaged)?;
        let parent_run_id: Option<String> = row.get("parent_run_id");
        if kind == AgentRunKind::Subrun && parent_run_id.is_none() {
            return Err(damaged());
        }
        let state = AgentRunStatus::parse(row.get("status")).ok_or_else(damaged)?;
        records.push(AgentTraceCandidate {
            run_id,
            kind,
            state,
            conversation_id: row.get("conversation_id"),
            predecessor_run_id: row.get("predecessor_run_id"),
            version_of_run_id: row.get("version_of_run_id"),
            parent_run_id,
            capture: (kind == AgentRunKind::MemoryCapture).then(|| {
                AgentTraceTask::background(kind, state, row.get("has_capture"), row.get("outcome"))
            }),
            first_source_run_id: row.get("first_run_id"),
            last_source_run_id: row.get("last_run_id"),
            time_kind: row.get("time_kind"),
            time_us: row.get("time_us"),
        });
    }
    Ok(Some(records))
}
