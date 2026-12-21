//! The ToolCalls of one Run. The database gives only metadata to the local reader.

use super::{agent_run_database_error, agent_run_parse_error, end_agent_run_read};
use crate::PostgresProjectReader;
use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{
    AgentRunKind, AgentRunStatus, AgentTraceTask, AgentTraceTool, EffectOutcome,
    HOST_TOOL_REGISTRATION, START_SUBRUN_TOOL_SPEC, ToolAttemptSettlement, ToolCallState,
    ToolOperation,
};

/// A ToolCall and its links. The native call identifier stays in the database.
pub struct AgentTraceCall {
    pub position: String,
    pub call_position: i32,
    pub tool_call_id: String,
    pub attempt_id: Option<String>,
    pub decision_id: Option<String>,
    pub arguments: bool,
    pub tool: AgentTraceTool,
    pub subrun_id: Option<String>,
    pub prior_refusal_id: Option<String>,
    pub argument_digest_changed: Option<bool>,
    pub multiple_refusals: bool,
    pub same_read_as: Option<String>,
}

pub struct AgentTraceCalls {
    pub kind: AgentRunKind,
    pub background: Option<AgentTraceTask>,
    pub parent_run_id: Option<String>,
    pub parent_tool_call_id: Option<String>,
    pub calls: Vec<AgentTraceCall>,
    pub next: Option<String>,
}

// A call belongs to the selected Tool request in a valid batch.
macro_rules! selected_batch {
    () => {
        "p.decision->>'decision_id' = call.decision_id::text AND p.decision->>'kind' = 'tool_request'
          AND p.decision->'selected' = 'true'::jsonb
          AND p.decision->'call_ids'->>call.call_position = call.call_id
          AND p.tool_call_batch->>'kind' = 'valid' AND p.tool_call_batch->'call_ids' = p.decision->'call_ids'"
    };
}
pub(super) use selected_batch;

// A successor uses the Step Snapshot of the original Attempt of the same Model Invocation.
macro_rules! historical_host {
    () => {
        concat!("CASE WHEN call.registration_id = $6 AND call.tool_registration_revision <> $7::text::uuid
          THEN EXISTS (
             SELECT 1 FROM storyos.model_attempts AS original
              CROSS JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(model.payload) = 'object' THEN model.payload END)
                AS p(decision jsonb, tool_call_batch jsonb, items jsonb, step_snapshot jsonb, predecessor_model_attempt_id text)
              WHERE (original.owner_user_id, original.project_id, original.run_id, original.decision_position,
                     original.model_invocation_id) = (model.owner_user_id, model.project_id, model.run_id,
                     model.decision_position, model.model_invocation_id)
                AND original.attempt_role = 'decision'
                AND (model.model_attempt_id = original.model_attempt_id
                    OR p.predecessor_model_attempt_id = original.model_attempt_id::text)
                AND ", super::agent_trace_calls::selected_batch!(), "
                AND p.items @> jsonb_build_array(jsonb_build_object(
                    'role', 'tool', 'state', 'complete', 'call_id', call.call_id, 'name', call.function_name))
                AND (CASE WHEN model.attempt_role = 'decision' THEN p.step_snapshot ELSE original.payload->'step_snapshot' END)
                    #> '{tool_exposure,tools}' @> jsonb_build_array(jsonb_build_object(
                    'name', call.function_name, 'registration_id', call.registration_id,
                    'registration_revision', call.tool_registration_revision::text,
                    'spec_revision', call.tool_spec_revision)))
          ELSE false END")
    };
}
pub(super) use historical_host;

// The calls page and a private Subrun read must prove the same parent and initiating call.
macro_rules! subruns {
    () => {
        concat!("WITH subruns AS MATERIALIZED (
        SELECT link.owner_user_id, link.project_id, link.parent_run_id, link.parent_tool_call_id, link.subrun_run_id
          FROM storyos.subrun_requests AS link
          JOIN storyos.agent_runs AS parent
            ON (parent.owner_user_id, parent.project_id, parent.run_id) =
               (link.owner_user_id, link.project_id, link.parent_run_id) AND parent.run_kind = 'author'
          JOIN storyos.agent_runs AS child
            ON (child.owner_user_id, child.project_id, child.run_id) =
               (link.owner_user_id, link.project_id, link.subrun_run_id) AND child.run_kind = 'subrun'
          JOIN storyos.tool_calls AS call
            ON (call.owner_user_id, call.project_id, call.run_id, call.tool_call_id) =
               (link.owner_user_id, link.project_id, link.parent_run_id, link.parent_tool_call_id)
           AND (call.registration_id, call.tool_spec_revision, call.function_name) = ($6, $8, $9)
          JOIN storyos.model_attempts AS model
            ON (model.owner_user_id, model.project_id, model.run_id, model.model_attempt_id,
                model.decision_id, model.decision_position) =
               (call.owner_user_id, call.project_id, call.run_id, call.model_attempt_id,
                call.decision_id, call.decision_position)
           AND model.attempt_role IN ('decision','successor')
         WHERE (link.owner_user_id, link.project_id) = ($1::text::uuid, $2::text::uuid)
           AND (link.parent_run_id = $3::text::uuid OR link.subrun_run_id = $3::text::uuid)
           AND (call.tool_registration_revision = $7::text::uuid OR ", super::agent_trace_calls::historical_host!(), ")
    )")
    };
}
pub(super) use subruns;

// A cursor identifies a row of this Run. The last key only breaks a tie in damaged records.
pub(super) const PAGE_SIZE: i64 = 4;
const CALLS: &str = concat!(
    subruns!(),
    ", selected AS MATERIALIZED (
        SELECT run.owner_user_id, run.project_id, run.run_id, run.run_kind, run.status,
               CASE run.run_kind WHEN 'memory_capture' THEN capture.run_id
                    WHEN 'memory_consolidation' THEN pass.run_id WHEN 'intent_pass' THEN intent.run_id
               END IS NOT NULL AS has_background,
               CASE run.run_kind WHEN 'memory_capture' THEN capture.outcome
                    WHEN 'memory_consolidation' THEN pass.outcome WHEN 'intent_pass' THEN intent.outcome
               END AS background_outcome,
               link.parent_run_id::text, link.parent_tool_call_id::text,
               cursor.decision_position, cursor.call_position, cursor.tool_call_id
          FROM storyos.agent_runs AS run
          JOIN storyos.projects USING (owner_user_id, project_id)
          LEFT JOIN storyos.tool_calls AS cursor
            ON (cursor.owner_user_id, cursor.project_id, cursor.run_id, cursor.tool_call_id) =
               (run.owner_user_id, run.project_id, run.run_id, $4::text::uuid)
          LEFT JOIN storyos.memory_captures AS capture
            ON (capture.owner_user_id, capture.project_id, capture.run_id) = (run.owner_user_id, run.project_id, run.run_id)
          LEFT JOIN storyos.memory_consolidation_passes AS pass
            ON (pass.owner_user_id, pass.project_id, pass.run_id) = (run.owner_user_id, run.project_id, run.run_id)
          LEFT JOIN storyos.intent_passes AS intent
            ON (intent.owner_user_id, intent.project_id, intent.run_id) = (run.owner_user_id, run.project_id, run.run_id)
          LEFT JOIN subruns AS link
            ON (link.owner_user_id, link.project_id, link.subrun_run_id) = (run.owner_user_id, run.project_id, run.run_id)
         WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
           AND ($4 IS NULL OR cursor.tool_call_id IS NOT NULL)
           AND (run.run_kind <> 'subrun' OR link.parent_tool_call_id IS NOT NULL)
           AND current_user = 'storyos_runtime' AND session_user = current_user
           AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.tool_calls')
    ), page AS MATERIALIZED (
        SELECT call.tool_call_id, call.decision_position, call.call_position
          FROM selected AS run JOIN storyos.tool_calls AS call USING (owner_user_id, project_id, run_id)
         WHERE (run.tool_call_id IS NULL OR (call.decision_position, call.call_position, call.tool_call_id) >
                                            (run.decision_position, run.call_position, run.tool_call_id))
           AND ($10::text IS NULL OR call.decision_position > $10::text::numeric)
           AND ($11::text IS NULL OR call.decision_position <= $11::text::numeric)
         ORDER BY call.decision_position, call.call_position, call.tool_call_id LIMIT $5::bigint + 1
    )
    SELECT run.run_kind, run.status, run.has_background, run.background_outcome,
           run.parent_run_id, run.parent_tool_call_id, (SELECT count(*) FROM page) > $5 AS truncated,
           call.tool_call_id::text, call.decision_position::text, call.call_position, call.state,
           call.registration_id, call.tool_registration_revision::text, call.tool_spec_revision,
           CASE WHEN model.model_attempt_id IS NOT NULL AND call.registration_id IS NOT NULL
                THEN call.function_name END AS function_name, ", historical_host!(), " AS historical_host,
           jsonb_typeof(call.arguments) IN ('object','string') AS arguments, call.result_bytes,
           COALESCE(call.refusal IN ('run_step_limit','run_completed','run_cancelled') OR
                    (call.registration_id <> $6 AND jsonb_typeof(call.arguments) = 'object'), false) AS refusal_without_result,
           model.model_attempt_id::text, model.decision_id::text, request.subrun_run_id::text AS subrun_id,
           COALESCE(proposal.revised, false) AS revised,
           proposal.proposal_id IS NOT NULL AS proposal, artifact.research_artifact_id IS NOT NULL AS artifact,
           call.attempt #>> '{destination_attempt,settlement}' AS settlement,
           late.observation->>'settlement' AS late_settlement,
           COALESCE(jsonb_typeof(late.observation->'result_text') = 'string', false) AS late_result,
           call.effect_outcome->>'external_read' AS external_read,
           call.effect_outcome->>'outbound_disclosure' AS outbound_disclosure,
           CASE WHEN $12::boolean THEN call.argument_digest::text END AS read_key,
           previous.prior_refusal_id, previous.argument_digest_changed, previous.multiple_refusals
      FROM selected AS run
      LEFT JOIN (SELECT * FROM page ORDER BY decision_position, call_position, tool_call_id LIMIT $5) AS entry ON true
      LEFT JOIN storyos.tool_calls AS call ON (call.owner_user_id, call.project_id, call.run_id, call.tool_call_id) =
                                              (run.owner_user_id, run.project_id, run.run_id, entry.tool_call_id)
      LEFT JOIN storyos.model_attempts AS model
        ON (model.owner_user_id, model.project_id, model.run_id, model.decision_position,
            model.model_attempt_id, model.decision_id) = (call.owner_user_id, call.project_id, call.run_id,
            call.decision_position, call.model_attempt_id, call.decision_id)
       AND model.attempt_role IN ('decision','successor')
      LEFT JOIN subruns AS request
        ON (request.owner_user_id, request.project_id, request.parent_run_id, request.parent_tool_call_id) =
           (call.owner_user_id, call.project_id, call.run_id, call.tool_call_id) AND run.run_kind = 'author'
      LEFT JOIN LATERAL (
        SELECT call.attempt->'late_observation' AS observation
         WHERE call.state = 'unknown' AND call.attempt ? 'fence'
           AND call.attempt #>> '{destination_attempt,settlement}' = 'outcome_unknown'
      ) AS late ON true ",
    super::agent_trace::effect_links!(),
    " LEFT JOIN LATERAL (
        WITH refused AS MATERIALIZED (
          SELECT old.owner_user_id, old.project_id, old.run_id, old.tool_call_id, old.model_attempt_id,
                 old.decision_id, old.call_id, old.decision_position, old.call_position, old.function_name,
                 old.registration_id, old.tool_registration_revision, old.tool_spec_revision,
                 old.argument_digest <> call.argument_digest AS digest_changed
            FROM storyos.tool_calls AS old
           WHERE (old.owner_user_id, old.project_id, old.run_id) = (call.owner_user_id, call.project_id, call.run_id)
             AND old.decision_position < call.decision_position
             AND old.state = 'refused'
             AND (old.registration_id, old.tool_registration_revision, old.tool_spec_revision, old.function_name) =
                 (call.registration_id, call.tool_registration_revision, call.tool_spec_revision, call.function_name)
        ), sources AS MATERIALIZED (
          SELECT context.payload #> '{operation_requirement,tool_results}' AS items
            FROM storyos.context_assembly_manifests AS context
           WHERE EXISTS (SELECT 1 FROM refused)
             AND (context.owner_user_id, context.project_id, context.run_id, context.decision_position,
                  context.destination_context_manifest_id) =
                 (model.owner_user_id, model.project_id, model.run_id, model.decision_position,
                  model.destination_context_manifest_id)
             AND context.manifest_role IN ('decision','later_request','successor')
        ), matched AS MATERIALIZED (
          -- Only a refusal in this context needs a check of the earlier Step Snapshot.
          SELECT old.* FROM sources
           CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(items) = 'array' THEN items END) AS item
            JOIN refused AS old
              ON (item->>'tool_call_id', item->>'model_attempt_id', item->>'decision_id', item->>'call_id') =
                 (old.tool_call_id::text, old.model_attempt_id::text, old.decision_id::text, old.call_id)
           WHERE item->>'state' = 'rejected'
        )
        -- Here call and model identify the earlier refusal and its Attempt.
        SELECT CASE WHEN count(DISTINCT call.tool_call_id) = 1 THEN min(call.tool_call_id::text) END AS prior_refusal_id,
               CASE WHEN count(DISTINCT call.tool_call_id) = 1 THEN bool_or(call.digest_changed) END AS argument_digest_changed,
               count(DISTINCT call.tool_call_id) > 1 AS multiple_refusals
          FROM matched AS call
          JOIN storyos.model_attempts AS model
            ON (model.owner_user_id, model.project_id, model.run_id, model.decision_position,
                model.model_attempt_id, model.decision_id) = (call.owner_user_id, call.project_id, call.run_id,
                call.decision_position, call.model_attempt_id, call.decision_id)
           AND model.attempt_role IN ('decision','successor')
         WHERE call.registration_id <> $6 OR call.tool_registration_revision = $7::text::uuid
            OR ", historical_host!(), "
      ) AS previous ON true
     ORDER BY entry.decision_position, entry.call_position, entry.tool_call_id"
);

impl PostgresProjectReader {
    /// Read the calls in request order. A retained refusal is a source, never proof of intent.
    pub async fn agent_trace_calls(
        &self,
        scope: &ProjectScope,
        run_id: &str,
        after: Option<&str>,
    ) -> Result<Option<AgentTraceCalls>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = calls(&client, scope, run_id, Window::Page(after)).await;
        end_agent_run_read(&client, result).await
    }
}

pub(super) enum Window<'a> {
    Page(Option<&'a str>),
    Steps {
        after: Option<u64>,
        through: Option<u64>,
    },
}

pub(super) async fn calls(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    window: Window<'_>,
) -> Result<Option<AgentTraceCalls>, CreateAgentRunError> {
    let compare_reads = matches!(window, Window::Steps { .. });
    let (after, start, end, size) = match window {
        Window::Page(cursor) => (cursor, None, None, PAGE_SIZE),
        Window::Steps { after, through } => (
            None,
            after.map(|n| n.to_string()),
            through.map(|n| n.to_string()),
            PAGE_SIZE * super::agent_trace_steps::PAGE_SIZE,
        ),
    };
    let rows = client
        .query(
            CALLS,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &after,
                &size,
                &HOST_TOOL_REGISTRATION.id,
                &HOST_TOOL_REGISTRATION.revision,
                &START_SUBRUN_TOOL_SPEC.revision,
                &ToolOperation::StartSubrun.function_name(),
                &start,
                &end,
                &compare_reads,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let Some(run) = rows.first() else {
        return Ok(None);
    };
    let damaged = || agent_run_parse_error(std::io::Error::other("Invalid ToolCall metadata"));
    let kind = AgentRunKind::parse(run.get("run_kind")).ok_or_else(damaged)?;
    let background = match kind {
        AgentRunKind::Author | AgentRunKind::Subrun => None,
        AgentRunKind::MemoryCapture
        | AgentRunKind::MemoryConsolidation
        | AgentRunKind::IntentPass => Some(AgentTraceTask::background(
            kind,
            AgentRunStatus::parse(run.get("status")).ok_or_else(damaged)?,
            run.get("has_background"),
            run.get("background_outcome"),
        )),
    };
    let mut calls = Vec::new();
    let mut reads = std::collections::HashMap::new();
    for row in &rows {
        let Some(tool_call_id) = row.get("tool_call_id") else {
            continue;
        };
        let subrun_id: Option<String> = row.get("subrun_id");
        let operation = if subrun_id.is_some() {
            Some(ToolOperation::StartSubrun)
        } else {
            operation(row)
        };
        let author = kind == AgentRunKind::Author;
        let mut call = AgentTraceCall {
            tool_call_id,
            position: row.get("decision_position"),
            call_position: row.get("call_position"),
            attempt_id: row.get("model_attempt_id"),
            decision_id: row.get("decision_id"),
            arguments: row.get("arguments"),
            tool: AgentTraceTool {
                operation,
                state: ToolCallState::parse(row.get("state")).ok_or_else(damaged)?,
                result_bytes: row.get("result_bytes"),
                refusal_without_result: row.get("refusal_without_result"),
                revised: author && row.get("revised"),
                late_result: row.get("late_result"),
                settlement: row
                    .get::<_, Option<&str>>("settlement")
                    .and_then(ToolAttemptSettlement::parse),
                late: row
                    .get::<_, Option<&str>>("late_settlement")
                    .and_then(ToolAttemptSettlement::parse),
                external_read: row
                    .get::<_, Option<&str>>("external_read")
                    .and_then(EffectOutcome::parse),
                outbound_disclosure: row
                    .get::<_, Option<&str>>("outbound_disclosure")
                    .and_then(EffectOutcome::parse),
                proposal: author && row.get("proposal"),
                artifact: author && row.get("artifact"),
                subrun: subrun_id.is_some(),
            },
            subrun_id,
            prior_refusal_id: operation.and_then(|_| row.get("prior_refusal_id")),
            argument_digest_changed: operation.and_then(|_| row.get("argument_digest_changed")),
            multiple_refusals: operation.is_some() && row.get("multiple_refusals"),
            same_read_as: None,
        };
        if let (Some(operation), Some(digest)) = (
            call.tool.confirmed_read(),
            row.get::<_, Option<&str>>("read_key"),
        ) {
            // Only the reference leaves the store. Equal arguments do not prove equal results.
            let key = (
                operation.function_name(),
                row.get::<_, &str>("registration_id"),
                row.get::<_, &str>("tool_registration_revision"),
                row.get::<_, &str>("tool_spec_revision"),
                digest,
            );
            call.same_read_as = reads.get(&key).cloned();
            reads
                .entry(key)
                .or_insert_with(|| call.tool_call_id.clone());
        }
        calls.push(call);
    }
    let next = if run.get("truncated") {
        Some(calls.last().ok_or_else(damaged)?.tool_call_id.clone())
    } else {
        None
    };
    Ok(Some(AgentTraceCalls {
        kind,
        background,
        parent_run_id: run.get("parent_run_id"),
        parent_tool_call_id: run.get("parent_tool_call_id"),
        calls,
        next,
    }))
}

fn operation(row: &tokio_postgres::Row) -> Option<ToolOperation> {
    let spec = row.get::<_, Option<&str>>("tool_spec_revision")?;
    let name = row.get::<_, Option<&str>>("function_name")?;
    if row.get("historical_host") {
        return AgentTraceTool::recorded_host_operation(spec, name);
    }
    AgentTraceTool::registered_operation(
        row.get::<_, Option<&str>>("registration_id")?,
        row.get::<_, Option<&str>>("tool_registration_revision")?,
        spec,
        name,
    )
}
