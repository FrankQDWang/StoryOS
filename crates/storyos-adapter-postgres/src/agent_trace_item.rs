//! The source of one private Agent Trace item, in the current Project Scope.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{HOST_TOOL_REGISTRATION, START_SUBRUN_TOOL_SPEC, ToolOperation};

use super::{agent_run_database_error, agent_run_parse_error, end_agent_run_read};
use crate::PostgresProjectReader;

/// A source and, for a response, one field of one item at a zero-based index.
#[derive(Clone, Copy)]
pub enum AgentTraceItem {
    Initial,
    Steering,
    Request,
    OutputText(u32),
    OutputSummary(u32),
    OutputRefusal(u32),
    Arguments,
    Result,
}

/// A missing or restricted field has no content. An empty string is an available value.
pub struct AgentTraceContent {
    pub content: Option<String>,
}

impl PostgresProjectReader {
    /// No record for a different Project, Run, item or reader.
    pub async fn agent_trace_item(
        &self,
        scope: &ProjectScope,
        run_id: &str,
        id: &str,
        item: AgentTraceItem,
    ) -> Result<Option<AgentTraceContent>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let owner = scope.owner_user_id.as_ref();
        let project = scope.project_id.as_ref();
        let (source, field, index) = match item {
            AgentTraceItem::Initial => ("initial", "", 0),
            AgentTraceItem::Steering => ("steering", "", 0),
            AgentTraceItem::Request => ("request", "", 0),
            AgentTraceItem::Arguments => ("arguments", "", 0),
            AgentTraceItem::Result => ("result", "", 0),
            AgentTraceItem::OutputText(i) => ("output", "text", i),
            AgentTraceItem::OutputSummary(i) => ("output", "summary", i),
            AgentTraceItem::OutputRefusal(i) => ("output", "refusal", i),
        };
        let row = if matches!(item, AgentTraceItem::Initial | AgentTraceItem::Steering) {
            client
                .query_opt(INPUT, &[&owner, &project, &run_id, &id, &source])
                .await
        } else {
            client
                .query_opt(
                    EXCHANGE,
                    &[
                        &owner,
                        &project,
                        &run_id,
                        &id,
                        &i64::from(index),
                        &HOST_TOOL_REGISTRATION.id,
                        &HOST_TOOL_REGISTRATION.revision,
                        &START_SUBRUN_TOOL_SPEC.revision,
                        &ToolOperation::StartSubrun.function_name(),
                        &source,
                        &field,
                    ],
                )
                .await
        }
        .map_err(agent_run_database_error);
        let Some(row) = end_agent_run_read(&client, row).await? else {
            return Ok(None);
        };
        let mut content: Option<String> = row.get(0);
        if !field.is_empty()
            && let Some(value) = &content
        {
            let fields = serde_json::from_str(value).map_err(agent_run_parse_error)?;
            let stored = crate::model_attempt_items::stored_item(&fields);
            content = stored.text.map(|text| text.original().into_owned());
        }
        Ok(Some(AgentTraceContent { content }))
    }
}

const INPUT: &str = "SELECT CASE WHEN $5 = 'initial' THEN run.author_message
          WHEN jsonb_typeof(input.payload->'author_message') = 'string' THEN input.payload->>'author_message' END
     FROM storyos.agent_runs AS run
     JOIN storyos.projects USING (owner_user_id, project_id)
     LEFT JOIN storyos.domain_receipts AS receipt ON $5 = 'steering'
       AND (receipt.owner_user_id, receipt.project_id, receipt.author_command_admission_id) =
           (run.owner_user_id, run.project_id, $4::text::uuid)
       AND receipt.command_kind = 'steerAgentRun'
     LEFT JOIN storyos.project_activity_event_payloads AS input
       ON (input.owner_user_id, input.project_id, input.receipt_id) =
          (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
      AND input.event_kind = 'agent_run_steering_retained'
      AND input.payload->>'run_id' = run.run_id::text
      AND input.payload->>'conversation_id' = run.conversation_id::text
      AND input.payload->>'steering_input_id' = receipt.author_command_admission_id::text
    WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
      AND run.run_kind = 'author'
      AND CASE WHEN $5 = 'initial' THEN run.run_id = $4::text::uuid ELSE input.receipt_id IS NOT NULL END
      AND current_user = 'storyos_runtime' AND session_user = current_user
      AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.domain_receipts')
      AND row_security_active('storyos.project_activity_event_payloads')";

// Check both forms that the compaction install checks, also on the prior Attempt of a summary.
macro_rules! unrestricted {
    ($name:literal) => {
        concat!(
            "COALESCE(", $name, ".payload->'covered_copy_restricted', 'false'::jsonb) = 'false'::jsonb
             AND COALESCE(", $name, ".payload #> '{produced_binding,covered_copy_restricted}', 'false'::jsonb) = 'false'::jsonb"
        )
    };
}

const EXCHANGE: &str = concat!(
    super::agent_trace_calls::subruns!(),
    "
    SELECT CASE
      WHEN COALESCE(p.covered_copy_restricted,'false'::jsonb) <> 'false'::jsonb
        OR COALESCE(p.produced_binding->'covered_copy_restricted','false'::jsonb) <> 'false'::jsonb THEN NULL
      WHEN $10 = 'request' AND attempt.attempt_role = 'successor'
        AND (original.model_attempt_id IS NULL OR NOT (", unrestricted!("original"), ")) THEN NULL
      WHEN compact.install_state = 'installed' AND attempt.attempt_role <> 'compaction'
        AND (producer.model_attempt_id IS NULL OR NOT (", unrestricted!("producer"), ")) THEN NULL
      WHEN (attempt.attempt_role = 'compaction' OR compact.install_state = 'installed')
        AND (prior.model_attempt_id IS NULL OR NOT (", unrestricted!("prior"), ")) THEN NULL
      WHEN $10 = 'request' THEN
        CASE WHEN jsonb_typeof(p.wire->'serialized_payload') = 'string'
              AND (attempt.attempt_role = 'compaction'
                   OR (p.evidence #>> '{0,kind}' = 'sent_content'
                       AND p.evidence #>> '{0,attempt_id}' = attempt.model_attempt_id::text
                       AND p.evidence #>> '{0,availability}' = 'current'
                       AND jsonb_typeof(p.evidence #> '{0,content}') = 'string'))
              THEN p.wire->>'serialized_payload' END
      WHEN $10 = 'output' AND jsonb_typeof(item->$11::text) = 'string'
        THEN jsonb_build_object('text', item->$11::text,
              'escaped_fields', CASE WHEN jsonb_typeof(item->'escaped_fields') = 'array'
                AND item->'escaped_fields' ? $11 THEN jsonb_build_array('text') END)::text
      WHEN $10 = 'arguments' AND jsonb_typeof(call.arguments) IN ('object','string')
        THEN call.arguments #>> '{}'
      WHEN $10 = 'result' AND call.state IN ('settled','refused')
        AND call.result_bytes = octet_length(call.result_text) THEN call.result_text END
      FROM storyos.agent_runs AS run
      JOIN storyos.projects USING (owner_user_id, project_id)
      LEFT JOIN storyos.tool_calls AS call ON $10 IN ('arguments','result')
       AND (call.owner_user_id, call.project_id, call.run_id, call.tool_call_id) =
           (run.owner_user_id, run.project_id, run.run_id, $4::text::uuid)
      JOIN storyos.model_attempts AS attempt
        ON (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.model_attempt_id) =
           (run.owner_user_id, run.project_id, run.run_id,
             CASE WHEN $10 IN ('arguments','result') THEN call.model_attempt_id ELSE $4::text::uuid END)
       AND attempt.conversation_id IS NOT DISTINCT FROM run.conversation_id
       AND (call.tool_call_id IS NULL OR (attempt.attempt_role IN ('decision','successor')
            AND (attempt.decision_id, attempt.decision_position) = (call.decision_id, call.decision_position)))
      LEFT JOIN LATERAL jsonb_to_record(attempt.payload)
        AS p(wire jsonb, items jsonb, evidence jsonb, covered_copy_restricted jsonb, produced_binding jsonb,
             predecessor_model_attempt_id text) ON true
      LEFT JOIN storyos.model_attempts AS original ON $10 = 'request' AND attempt.attempt_role = 'successor'
       AND (original.owner_user_id, original.project_id, original.run_id, original.decision_position,
            original.model_invocation_id, original.conversation_id) =
           (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.decision_position,
            attempt.model_invocation_id, attempt.conversation_id)
       AND original.attempt_role = 'decision' AND original.model_attempt_id::text = p.predecessor_model_attempt_id
      LEFT JOIN LATERAL (
         SELECT CASE WHEN $10 = 'output' AND $5::bigint <= 2147483647
                       AND jsonb_typeof(p.items) = 'array'
                     THEN p.items->($5::int) END AS item
      ) AS output ON true
      LEFT JOIN storyos.active_context_compactions AS compact
        ON (compact.owner_user_id, compact.project_id, compact.run_id, compact.decision_position) =
           (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.decision_position)
      LEFT JOIN storyos.model_attempts AS producer ON compact.install_state = 'installed'
       AND attempt.attempt_role <> 'compaction' AND producer.attempt_role = 'compaction'
       AND (producer.owner_user_id, producer.project_id, producer.run_id, producer.decision_position,
            producer.model_attempt_id, producer.model_invocation_id, producer.conversation_id) =
           (compact.owner_user_id, compact.project_id, compact.run_id, compact.decision_position,
            compact.producer_model_attempt_id, compact.producer_invocation_id, run.conversation_id)
       AND producer.payload #>> '{wire,prior_model_attempt_id}' = compact.prior_model_attempt_id::text
      LEFT JOIN storyos.model_attempts AS prior
        ON (prior.owner_user_id, prior.project_id, prior.conversation_id, prior.model_attempt_id) =
           (attempt.owner_user_id, attempt.project_id, attempt.conversation_id,
             CASE WHEN attempt.attempt_role <> 'compaction' THEN compact.prior_model_attempt_id
                  WHEN pg_input_is_valid(p.wire->>'prior_model_attempt_id', 'uuid')
                  THEN (p.wire->>'prior_model_attempt_id')::uuid END)
       AND prior.attempt_role IN ('decision','successor')
       AND (attempt.attempt_role <> 'compaction' OR compact.compaction_id IS NULL OR
           (compact.producer_model_attempt_id, compact.producer_invocation_id, compact.prior_model_attempt_id) =
           (attempt.model_attempt_id, attempt.model_invocation_id, prior.model_attempt_id))
     WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
       AND (run.run_kind = 'author' OR (run.run_kind = 'subrun' AND $10 = 'output' AND $11 = 'text'
          AND EXISTS (SELECT 1 FROM subruns WHERE subrun_run_id = run.run_id)
          AND ", crate::subrun_read::text_entry!(), "))
       AND current_user = 'storyos_runtime' AND session_user = current_user
       AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.tool_calls')
       AND row_security_active('storyos.model_attempts') AND row_security_active('storyos.subrun_requests')
       AND row_security_active('storyos.active_context_compactions')"
);
