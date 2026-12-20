//! Read one page of Model Attempts without the request, the response or a provider reference.

use storyos_application::{CreateAgentRunError, ModelUsage, ProjectScope};
use storyos_core::{AgentRunKind, AgentRunStatus};

use super::{agent_run_database_error, agent_run_parse_error, end_agent_run_read};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

/// One Model Attempt. Each reference belongs to this Project and this Run.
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
    pub rebuilt: bool,
    pub late_evidence: bool,
    pub request: bool,
    pub output_items: Option<i32>,
    pub partial_output: bool,
    pub usage: ModelUsage,
}

/// A cursor separates RunSteps, so a Retrieve and a successor stay with their original request.
pub struct AgentTraceSteps {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub initial: bool,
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
        let result = steps(&client, scope, run_id, after).await;
        end_agent_run_read(&client, result).await
    }
}

// Each role is unique at a position. Limit the positions before any access to Attempt payloads.
const PAGE_SIZE: i64 = 4;
const ATTEMPTS: &str = "WITH selected AS MATERIALIZED (
    SELECT run.owner_user_id, run.project_id, run.run_id, run.run_kind, run.status,
           run.author_message IS NOT NULL AS initial
      FROM storyos.agent_runs AS run
      JOIN storyos.projects USING (owner_user_id, project_id)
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
SELECT run.run_kind, run.status, run.initial, (SELECT count(*) FROM positions) > $5 AS truncated,
       a.decision_position::text, a.attempt_role, a.model_attempt_id::text, a.model_invocation_id::text,
       a.dispatch_state, related.model_attempt_id::text AS related, a.decision_id::text,
       CASE WHEN compact.producer_model_attempt_id = a.model_attempt_id THEN compact.install_state END AS compaction,
       source.model_attempt_id::text AS installed_from,
       recovery.model_attempt_id IS NOT NULL AS rebuilt,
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
       COALESCE(p.items @? '$[*] ? (@.state != \"complete\")'
             OR p.result = 'incomplete' OR p.observation = 'outcome_unknown'
             OR a.dispatch_state = 'uncertain', false) AS partial_output,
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
      predecessor_model_attempt_id text, original_model_attempt_id text,
      rejection jsonb, submission text, observation text, result text) ON true
  LEFT JOIN storyos.active_context_compactions AS compact
    ON (compact.owner_user_id, compact.project_id, compact.run_id, compact.decision_position) =
       (a.owner_user_id, a.project_id, a.run_id, a.decision_position)
  LEFT JOIN storyos.model_attempts AS source
    ON compact.install_state = 'installed' AND compact.installed_model_attempt_id = a.model_attempt_id
   AND (source.owner_user_id, source.project_id, source.run_id, source.decision_position, source.model_attempt_id) =
       (a.owner_user_id, a.project_id, a.run_id, a.decision_position, compact.producer_model_attempt_id)
   AND source.attempt_role = 'compaction'
  LEFT JOIN storyos.context_reference_recoveries AS recovery
    ON (recovery.owner_user_id, recovery.project_id, recovery.successor_run_id, recovery.model_attempt_id) =
       (a.owner_user_id, a.project_id, a.run_id, a.model_attempt_id) AND recovery.disposition = 'rebuilt'
  LEFT JOIN storyos.model_attempts AS related
    ON (related.owner_user_id, related.project_id, related.run_id, related.decision_position,
        related.model_invocation_id) =
       (a.owner_user_id, a.project_id, a.run_id, a.decision_position, a.model_invocation_id)
   AND related.attempt_role = CASE a.attempt_role WHEN 'successor_abort' THEN 'successor' ELSE 'decision' END
   AND related.model_attempt_id::text = CASE WHEN a.attempt_role = 'successor' THEN p.predecessor_model_attempt_id
        WHEN a.attempt_role IN ('retrieval','late_retrieval','abort','successor_abort') THEN p.original_model_attempt_id END
 ORDER BY step.decision_position, array_position(ARRAY['compaction','rejected_create','decision','later_request',
           'retrieval','successor','late_retrieval','abort','successor_abort'], a.attempt_role::text)";

async fn steps(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    after: Option<u64>,
) -> Result<Option<AgentTraceSteps>, CreateAgentRunError> {
    let rows = client
        .query(
            ATTEMPTS,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &after.map(|position| position.to_string()),
                &PAGE_SIZE,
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
            rebuilt: row.get("rebuilt"),
            late_evidence: row.get("late_evidence"),
            request: row.get("request"),
            output_items: row.get("output_items"),
            partial_output: row.get("partial_output"),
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
    let mut steering = Vec::new();
    if initial {
        // A retained input can still wait for its RunStep. Its Activity owns the position.
        let rows = client.query(
            "SELECT input.payload->>'input_position', receipt.author_command_admission_id::text
               FROM storyos.project_activity_event_payloads AS input
               JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id)
              WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                AND input.event_kind = 'agent_run_steering_retained'
                AND input.payload->>'run_id' = run.run_id::text
                AND input.payload->>'conversation_id' = run.conversation_id::text
                AND input.payload->>'steering_input_id' = receipt.author_command_admission_id::text
              ORDER BY (input.payload->>'input_position')::numeric LIMIT $4",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &(kind.max_run_steps() as i64),
            ],
        ).await.map_err(agent_run_database_error)?;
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
