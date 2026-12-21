//! Read one page of Model Attempts without the request, the response or a provider reference.

use storyos_application::{CreateAgentRunError, ModelUsage, ProjectScope};
use storyos_core::{AgentRunKind, AgentRunStatus, AgentTraceOutput, ToolCallBatchRefusal};

use super::{agent_run_database_error, agent_run_parse_error, end_agent_run_read};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

/// One Model Attempt. A compaction or rebuild can refer to an earlier Run of this Conversation.
pub struct AgentTraceAttempt {
    pub position: u64,
    pub role: String,
    pub attempt_id: String,
    pub invocation_id: String,
    pub dispatch: String,
    pub observation: Option<String>,
    pub related_attempt_id: Option<String>,
    pub retrieval: Option<String>,
    pub decision_id: Option<String>,
    pub compaction: Option<String>,
    pub installed_from: Option<String>,
    pub prior_run_id: Option<String>,
    pub prior_attempt_id: Option<String>,
    pub rebuilt: Option<bool>,
    pub rebuilt_after: Option<String>,
    pub late_evidence: bool,
    pub(super) active_result: bool,
    pub request: bool,
    pub output: AgentTraceOutput,
    pub usage: ModelUsage,
}

/// A cursor separates RunSteps, so a Retrieve and a successor stay with their original request.
pub struct AgentTraceSteps {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub initial: bool,
    pub creation_activity: Option<bool>,
    /// The position and identity of each retained steering input on the first page.
    pub steering: Vec<(u64, String)>,
    pub attempts: Vec<AgentTraceAttempt>,
    pub next: Option<u64>,
}

impl PostgresProjectReader {
    /// The Attempt metadata for a page of RunSteps in the current Project Scope.
    pub async fn agent_trace_steps(
        &self,
        scope: &ProjectScope,
        run_id: &str,
        after: Option<u64>,
    ) -> Result<Option<AgentTraceSteps>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let after = after.map(|value| value.to_string());
        let result = steps(&client, scope, run_id, after.as_deref()).await;
        end_agent_run_read(&client, result).await
    }
}

// Use exactly the same retained IDs on the page and on a later private read.
macro_rules! steering {
    ($start:literal) => {
        concat!("WITH retained AS MATERIALIZED (
                SELECT input.owner_user_id, input.project_id, input.receipt_id, input.project_activity_position,
                       input.payload->>'input_position' AS position, input.payload->>'steering_input_id' AS input_id
                  FROM storyos.project_activity_event_payloads AS input
                  JOIN storyos.agent_runs AS run USING (owner_user_id, project_id)
                 WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                   AND input.project_activity_position > COALESCE(", $start, ", 0)
                   AND input.event_kind = 'agent_run_steering_retained'
                   AND input.payload->>'run_id' = run.run_id::text
                   AND input.payload->>'conversation_id' = run.conversation_id::text)
             SELECT retained.owner_user_id, retained.project_id, retained.position,
                    retained.project_activity_position, receipt.author_command_admission_id::text AS id
               FROM retained
               JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
              WHERE retained.input_id = receipt.author_command_admission_id::text
              AND receipt.command_kind = $6
              ORDER BY retained.position::numeric, retained.project_activity_position LIMIT $4")
    };
}
pub(super) use steering;

// Each role is unique at a position. Limit the positions before any access to Attempt payloads.
pub(super) const PAGE_SIZE: i64 = 4;
const ATTEMPTS: &str = "WITH selected AS MATERIALIZED (
    SELECT run.owner_user_id, run.project_id, run.run_id, run.run_kind, run.status,
           run.active_decision_position, run.conversation_id, run.author_message IS NOT NULL AS initial,
           created.project_activity_position::text AS created_at_position
      FROM storyos.agent_runs AS run
      JOIN storyos.projects USING (owner_user_id, project_id)
      LEFT JOIN storyos.project_activity_event_payloads AS created
        ON $4::text IS NULL AND run.run_kind = 'author'
       AND (created.owner_user_id, created.project_id, created.receipt_id) =
           (run.owner_user_id, run.project_id, run.receipt_id)
       AND created.event_kind = 'agent_run_created' AND created.payload->>'run_id' = run.run_id::text
     WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
       AND (run.run_kind <> 'subrun' OR EXISTS (
         SELECT 1 FROM storyos.subrun_requests AS request
          WHERE (request.owner_user_id, request.project_id, request.subrun_run_id) =
                (run.owner_user_id, run.project_id, run.run_id)))
       AND current_user = 'storyos_runtime' AND session_user = current_user
       AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.model_attempts')
), positions AS MATERIALIZED (
    SELECT DISTINCT decision_position FROM selected
      JOIN storyos.model_attempts USING (owner_user_id, project_id, run_id)
     WHERE decision_position > COALESCE($4::text::numeric, -1)
     ORDER BY decision_position LIMIT $5::bigint + 1
)
SELECT run.run_kind, run.status, run.initial, run.created_at_position,
       (SELECT count(*) FROM positions) > $5 AS truncated,
       a.decision_position::text, a.attempt_role, a.model_attempt_id::text, a.model_invocation_id::text,
       run.active_decision_position = a.decision_position AND a.attempt_role IN ('decision','successor')
           AND (a.decision_id IS NOT NULL OR a.continuation_binding_id IS NOT NULL) AS active_result,
       a.dispatch_state, related.model_attempt_id::text AS related, a.decision_id::text,
       CASE WHEN a.attempt_role = 'compaction' AND compact.producer_model_attempt_id = a.model_attempt_id
             AND compact.producer_invocation_id = a.model_invocation_id THEN compact.install_state END AS compaction,
       source.model_attempt_id::text AS installed_from,
       prior.run_id::text AS prior_run_id, prior.model_attempt_id::text AS prior_attempt_id,
       CASE WHEN (recovery.model_attempt_id IS NOT NULL AND prior.model_attempt_id IS NOT NULL)
              OR rejected.model_attempt_id IS NOT NULL
            THEN true END AS rebuilt,
       rejected.model_attempt_id AS rebuilt_after,
       COALESCE(p.unknown_create_successor->'late_evidence_applied' = 'true'::jsonb, false) AS late_evidence,
       CASE WHEN p.rejection IS NOT NULL THEN 'rejected'
            WHEN p.submission = 'not_submitted' THEN 'not_submitted'
            WHEN p.observation IN ('terminal', 'outcome_unknown', 'not_submitted', 'rejected') THEN p.observation
            WHEN p.result IN ('acknowledged', 'complete_selected', 'complete_function_request', 'incomplete', 'unknown')
              THEN p.result END AS observation,
       CASE WHEN p.original_result_retrieval->>'disposition' IN ('settled','kept_unknown','evidence_only')
            THEN p.original_result_retrieval->>'disposition' END AS retrieval,
       COALESCE(jsonb_typeof(p.wire->'serialized_payload') = 'string', false) AS request,
       CASE WHEN jsonb_typeof(p.items) = 'array' THEN jsonb_array_length(p.items) END AS output_items,
       CASE WHEN jsonb_typeof(p.unconfirmed_stream_items) = 'array'
            THEN jsonb_array_length(p.unconfirmed_stream_items) END AS unconfirmed_items,
       CASE WHEN jsonb_typeof(p.observed_items) = 'array' THEN jsonb_array_length(p.observed_items) END AS observed_items,
       COALESCE(p.observed_after_cancellation = 'true'::jsonb, false) AS observed_after_cancellation,
       COALESCE(output.complete, false) AS complete_items,
       COALESCE(output.partial OR p.result = 'incomplete'
            OR (p.tool_call_batch->>'kind' = 'invalid' AND p.tool_call_batch->>'refusal' = $6)
            -- The selected response keeps its batch refusal on the original Attempt only.
            OR CASE WHEN a.attempt_role = 'retrieval' AND p.result IN ('complete_selected','complete_function_request')
                THEN related.payload #>> '{original_result_retrieval,retrieval_attempt_id}' = a.model_attempt_id::text
                 AND related.payload #>> '{original_result_retrieval,original_model_attempt_id}' = related.model_attempt_id::text
                 AND related.payload #>> '{original_result_retrieval,disposition}' = 'settled'
                 AND related.payload #>> '{original_result_retrieval,response_reference_id}' = p.response_reference_id
                 AND related.payload #>> '{tool_call_batch,kind}' = 'invalid'
                 AND related.payload #>> '{tool_call_batch,refusal}' = $6 END, false) AS incomplete,
       COALESCE(a.decision_id IS NOT NULL OR a.continuation_binding_id IS NOT NULL
            OR p.observation = 'terminal' OR p.result IN ('complete_selected', 'complete_function_request'),
            false) AS confirmed,
       CASE WHEN p.usage->>'kind' IN ('reported','estimated') THEN p.usage->>'kind' END AS usage_kind,
       CASE WHEN jsonb_typeof(p.usage->'input_tokens') = 'number' THEN p.usage->>'input_tokens' END AS input_tokens,
       CASE WHEN jsonb_typeof(p.usage->'output_tokens') = 'number' THEN p.usage->>'output_tokens' END AS output_tokens
  FROM selected AS run
  LEFT JOIN (SELECT decision_position FROM positions ORDER BY decision_position LIMIT $5) AS step ON true
  LEFT JOIN storyos.model_attempts AS a
    ON (a.owner_user_id, a.project_id, a.run_id, a.decision_position) =
       (run.owner_user_id, run.project_id, run.run_id, step.decision_position)
  LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(a.payload) = 'object' THEN a.payload END) AS p(
      wire jsonb, items jsonb, usage jsonb, original_result_retrieval jsonb, unknown_create_successor jsonb,
      predecessor_model_attempt_id text, original_model_attempt_id text, response_reference_id text,
      continuation jsonb, unconfirmed_stream_items jsonb, observed_items jsonb, observed_after_cancellation jsonb,
      rejection jsonb, submission text, observation text, result text, tool_call_batch jsonb) ON true
  LEFT JOIN LATERAL (
    SELECT bool_and(item->>'state' IS NOT DISTINCT FROM 'complete') AS complete,
           bool_or(item->>'state' IN ('provisional', 'incomplete', 'failed', 'cancelled')) AS partial
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.items) = 'array' THEN p.items END) AS item
  ) AS output ON true
  LEFT JOIN storyos.active_context_compactions AS compact
    ON (compact.owner_user_id, compact.project_id, compact.run_id, compact.decision_position) =
       (a.owner_user_id, a.project_id, a.run_id, a.decision_position)
  LEFT JOIN storyos.model_attempts AS source
    ON compact.install_state = 'installed' AND compact.installed_model_attempt_id = a.model_attempt_id
   AND (source.owner_user_id, source.project_id, source.run_id, source.decision_position, source.model_attempt_id) =
       (a.owner_user_id, a.project_id, a.run_id, a.decision_position, compact.producer_model_attempt_id)
   AND source.attempt_role = 'compaction' AND source.model_invocation_id = compact.producer_invocation_id
   AND compact.installed_model_invocation_id = a.model_invocation_id
  LEFT JOIN storyos.context_reference_recoveries AS recovery
    ON (recovery.owner_user_id, recovery.project_id, recovery.successor_run_id, recovery.model_attempt_id) =
       (a.owner_user_id, a.project_id, a.run_id, a.model_attempt_id) AND recovery.disposition = 'rebuilt'
   AND recovery.model_invocation_id = a.model_invocation_id AND recovery.conversation_id = run.conversation_id
   AND a.attempt_role = 'decision' AND a.conversation_id = recovery.conversation_id
   AND recovery.predecessor_continuation_binding_id::text = p.continuation->>'known_prior_continuation_binding_id'
   AND NOT EXISTS (
       SELECT 1 FROM storyos.model_attempts AS earlier
        WHERE (earlier.owner_user_id, earlier.project_id, earlier.run_id) = (a.owner_user_id, a.project_id, a.run_id)
          AND earlier.attempt_role = 'decision' AND earlier.decision_position < a.decision_position)
  LEFT JOIN storyos.model_attempts AS prior
    ON prior.attempt_role IN ('decision','successor')
   AND (prior.owner_user_id, prior.project_id, prior.model_attempt_id) =
       (a.owner_user_id, a.project_id, CASE
          WHEN recovery.predecessor_run_id IS NOT NULL THEN recovery.predecessor_model_attempt_id
          WHEN a.attempt_role <> 'compaction' THEN NULL
          WHEN compact.producer_model_attempt_id = a.model_attempt_id
           AND compact.producer_invocation_id = a.model_invocation_id THEN compact.prior_model_attempt_id
          WHEN compact.producer_model_attempt_id IS NULL AND pg_input_is_valid(p.wire->>'prior_model_attempt_id','uuid')
            THEN (p.wire->>'prior_model_attempt_id')::uuid END)
   AND (recovery.predecessor_run_id IS NULL OR
        (prior.run_id = recovery.predecessor_run_id AND prior.conversation_id = recovery.conversation_id
         AND prior.dispatch_state = 'settled'
         AND prior.continuation_binding_id = recovery.predecessor_continuation_binding_id))
   AND EXISTS (SELECT 1 FROM storyos.agent_runs AS origin
                WHERE (origin.owner_user_id, origin.project_id, origin.run_id, origin.conversation_id) =
                      (prior.owner_user_id, prior.project_id, prior.run_id, run.conversation_id)
                  AND origin.run_kind = 'author'
                  AND ((prior.run_id = a.run_id AND prior.decision_position < a.decision_position)
                    OR (prior.run_id <> a.run_id AND origin.status = 'completed')))
  LEFT JOIN LATERAL (
    -- Steering can open one new position before dispatch. A step with that input sends its request first.
    SELECT min(refused.model_attempt_id::text) AS model_attempt_id
      FROM storyos.model_attempts AS refused
     WHERE a.attempt_role = 'decision' AND a.conversation_id = run.conversation_id
       AND p.continuation->>'input_mapping' = 'full'
       AND p.continuation->>'prior_continuation_binding_id' IS NULL
       AND (refused.owner_user_id, refused.project_id, refused.run_id, refused.conversation_id) =
           (a.owner_user_id, a.project_id, a.run_id, run.conversation_id)
       AND refused.attempt_role = 'rejected_create' AND refused.dispatch_state = 'settled'
       AND refused.decision_position BETWEEN a.decision_position - 1 AND a.decision_position
       AND refused.model_invocation_id <> a.model_invocation_id
       AND refused.payload #>> '{continuation,prior_continuation_binding_id}' =
           p.continuation->>'known_prior_continuation_binding_id'
       AND NOT EXISTS (
           SELECT 1 FROM storyos.model_attempts AS intervening
            WHERE (intervening.owner_user_id, intervening.project_id, intervening.run_id) =
                  (a.owner_user_id, a.project_id, a.run_id)
              AND intervening.attempt_role = 'decision'
              AND intervening.decision_position = refused.decision_position
              AND intervening.decision_position < a.decision_position)
    HAVING count(*) = 1
  ) AS rejected ON prior.run_id = recovery.predecessor_run_id OR EXISTS (
     SELECT 1 FROM storyos.model_attempts AS bound
      WHERE (bound.owner_user_id, bound.project_id, bound.run_id) = (a.owner_user_id, a.project_id, a.run_id)
        AND bound.conversation_id = run.conversation_id AND bound.decision_position < a.decision_position
        AND bound.attempt_role IN ('decision','successor')
        -- The payload of any other binding can hold a large request.
        AND CASE WHEN bound.continuation_binding_id::text = p.continuation->>'known_prior_continuation_binding_id'
                 THEN bound.payload #>> '{produced_binding,reference_condition}'
            END IN ('confirmed_expired','confirmed_unusable'))
  LEFT JOIN storyos.model_attempts AS related
    ON (related.owner_user_id, related.project_id, related.run_id, related.decision_position,
        related.model_invocation_id) =
       (a.owner_user_id, a.project_id, a.run_id, a.decision_position, a.model_invocation_id)
   AND related.attempt_role = CASE a.attempt_role WHEN 'successor_abort' THEN 'successor' ELSE 'decision' END
   AND related.model_attempt_id::text = CASE WHEN a.attempt_role = 'successor' THEN p.predecessor_model_attempt_id
        WHEN a.attempt_role IN ('retrieval','late_retrieval','abort','successor_abort') THEN p.original_model_attempt_id END
 ORDER BY step.decision_position, array_position(ARRAY['compaction','rejected_create','decision','later_request',
           'retrieval','successor','late_retrieval','abort','successor_abort'], a.attempt_role::text)";

pub(super) async fn steps(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    after: Option<&str>,
) -> Result<Option<AgentTraceSteps>, CreateAgentRunError> {
    let rows = client
        .query(
            ATTEMPTS,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &after,
                &PAGE_SIZE,
                &ToolCallBatchRefusal::ResponseIncomplete.label(),
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let Some(run) = rows.first() else {
        return Ok(None);
    };
    let damaged = || agent_run_parse_error(std::io::Error::other("Invalid Run metadata"));
    let mut attempts = Vec::new();
    for row in &rows {
        let Some(attempt_id) = row.get("model_attempt_id") else {
            continue;
        };
        attempts.push(AgentTraceAttempt {
            attempt_id,
            role: row.get("attempt_role"),
            position: row
                .get::<_, &str>("decision_position")
                .parse()
                .map_err(agent_run_parse_error)?,
            invocation_id: row.get("model_invocation_id"),
            dispatch: row.get("dispatch_state"),
            observation: row.get("observation"),
            related_attempt_id: row.get("related"),
            retrieval: row.get("retrieval"),
            decision_id: row.get("decision_id"),
            compaction: row.get("compaction"),
            installed_from: row.get("installed_from"),
            prior_run_id: row.get("prior_run_id"),
            prior_attempt_id: row.get("prior_attempt_id"),
            rebuilt: row.get("rebuilt"),
            rebuilt_after: row.get("rebuilt_after"),
            late_evidence: row.get("late_evidence"),
            active_result: row.get("active_result"),
            request: row.get("request"),
            output: AgentTraceOutput {
                items: row.get("output_items"),
                unconfirmed_items: row.get("unconfirmed_items"),
                observed_items: row.get("observed_items"),
                observed_after_cancellation: row.get("observed_after_cancellation"),
                complete_items: row.get("complete_items"),
                incomplete: row.get("incomplete"),
                confirmed: row.get("confirmed"),
            },
            usage: usage(row),
        });
    }
    let next = if run.get("truncated") {
        Some(attempts.last().ok_or_else(damaged)?.position)
    } else {
        None
    };
    let kind = AgentRunKind::parse(run.get("run_kind")).ok_or_else(damaged)?;
    let initial = after.is_none() && kind == AgentRunKind::Author && run.get("initial");
    let created: Option<&str> = run.get("created_at_position");
    let mut steering = Vec::new();
    if initial {
        // Steering locks an existing Run before it appends the next Project Activity.
        let rows = client
            .query(
                concat!(
                    "SELECT position, id FROM (",
                    steering!("$5::text::numeric"),
                    ") AS inputs ORDER BY position::numeric"
                ),
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &run_id,
                    &(kind.max_run_steps() as i64),
                    &created,
                    &storyos_contracts::CommandKind::SteerAgentRun.as_str(),
                ],
            )
            .await
            .map_err(agent_run_database_error)?;
        for row in rows {
            let position = row
                .get::<_, &str>(0)
                .parse()
                .map_err(agent_run_parse_error)?;
            steering.push((position, row.get(1)));
        }
    }
    Ok(Some(AgentTraceSteps {
        kind,
        initial,
        creation_activity: initial.then_some(created.is_some()),
        steering,
        state: AgentRunStatus::parse(run.get("status")).ok_or_else(damaged)?,
        attempts,
        next,
    }))
}

fn usage(row: &tokio_postgres::Row) -> ModelUsage {
    // A Retrieve reconciles usage on its original Attempt (ADR 0057).
    if !matches!(
        row.get::<_, &str>("attempt_role"),
        "decision" | "successor" | "compaction" | "later_request" | "rejected_create"
    ) {
        return ModelUsage::Unknown;
    }
    let tokens = |name| {
        row.get::<_, Option<&str>>(name)
            .and_then(|n| n.parse().ok())
    };
    let Some((input_tokens, output_tokens)) = tokens("input_tokens").zip(tokens("output_tokens"))
    else {
        return ModelUsage::Unknown;
    };
    match row.get::<_, Option<&str>>("usage_kind") {
        Some("reported") => ModelUsage::Reported {
            input_tokens,
            output_tokens,
        },
        Some("estimated") => ModelUsage::Estimated {
            input_tokens,
            output_tokens,
        },
        _ => ModelUsage::Unknown,
    }
}
