//! The source of one private Agent Trace item, in the current Project Scope.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{
    AgentRunKind, AgentTraceAccess, HOST_TOOL_REGISTRATION, START_SUBRUN_TOOL_SPEC, ToolOperation,
};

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
    /// The text of one Block of the Chapter Revision with the item ID, by its number from 1.
    Block(u32),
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
        if let AgentTraceItem::Block(number) = item {
            let text =
                super::agent_trace_manuscript::block_text(&client, scope, run_id, id, number);
            let text = text.await;
            return end_agent_run_read(&client, text).await;
        }
        let owner = scope.owner_user_id.as_ref();
        let project = scope.project_id.as_ref();
        let access = if matches!(item, AgentTraceItem::Arguments | AgentTraceItem::Result) {
            AgentTraceAccess::calls
        } else {
            AgentTraceAccess::steps
        };
        let kinds = |grant| {
            AgentRunKind::ALL
                .into_iter()
                .filter(|kind| access(*kind) == grant)
                .map(AgentRunKind::name)
                .collect::<Vec<_>>()
        };
        let full = kinds(AgentTraceAccess::Author);
        let (source, output) = match item {
            AgentTraceItem::Initial | AgentTraceItem::Steering | AgentTraceItem::Block(_) => {
                (None, None)
            }
            AgentTraceItem::Request => (Some("request"), None),
            AgentTraceItem::Arguments => (Some("arguments"), None),
            AgentTraceItem::Result => (Some("result"), None),
            AgentTraceItem::OutputText(i) => (Some("output"), Some(("text", i64::from(i)))),
            AgentTraceItem::OutputSummary(i) => (Some("output"), Some(("summary", i64::from(i)))),
            AgentTraceItem::OutputRefusal(i) => (Some("output"), Some(("refusal", i64::from(i)))),
        };
        let row = if let Some(source) = source {
            let (field, index) = output.unzip();
            client
                .query_opt(
                    EXCHANGE,
                    &[
                        &owner,
                        &project,
                        &run_id,
                        &id,
                        &index,
                        &HOST_TOOL_REGISTRATION.id,
                        &HOST_TOOL_REGISTRATION.revision,
                        &START_SUBRUN_TOOL_SPEC.revision,
                        &ToolOperation::StartSubrun.function_name(),
                        &source,
                        &field,
                        &full,
                        &kinds(AgentTraceAccess::SubrunText),
                        &crate::provider_evidence::FAKE_REPORT,
                    ],
                )
                .await
        } else if matches!(item, AgentTraceItem::Initial) {
            client
                .query_opt(INITIAL, &[&owner, &project, &run_id, &id, &full])
                .await
        } else {
            client
                .query_opt(
                    STEERING,
                    &[
                        &owner,
                        &project,
                        &run_id,
                        &(AgentRunKind::Author.max_run_steps() as i64),
                        &id,
                        &storyos_contracts::CommandKind::SteerAgentRun.as_str(),
                        &full,
                    ],
                )
                .await
        }
        .map_err(agent_run_database_error);
        let Some(row) = end_agent_run_read(&client, row).await? else {
            return Ok(None);
        };
        let mut content: Option<String> = row.get(0);
        if matches!(item, AgentTraceItem::Arguments) && row.get(1) {
            content = content.as_deref().and_then(recovered_arguments);
        }
        // SQL sends only the selected field and maps its escape flag to the same key.
        if output.is_some()
            && let Some(value) = &content
        {
            let fields = serde_json::from_str(value).map_err(agent_run_parse_error)?;
            let stored = crate::model_attempt_items::stored_item(&fields);
            content = stored.text.map(|text| text.original().into_owned());
        }
        Ok(Some(AgentTraceContent { content }))
    }
}

// The same argument can have different stored forms on the Attempt and the ToolCall.
fn recovered_arguments(evidence: &str) -> Option<String> {
    let record: serde_json::Value = serde_json::from_str(evidence).ok()?;
    let field = crate::model_attempt_items::stored_item(&record).arguments?;
    let original = field.original();
    let stored = record["stored"].as_str()?;
    let value = serde_json::from_str::<serde_json::Value>(stored).ok()?;
    if let serde_json::Value::String(text) = value {
        return storyos_core::RefusedToolCall::matches_stored_text(
            &original,
            &text,
            record["digest"].as_str()?,
        )
        .then_some(text);
    }
    let spec = storyos_core::tool_spec(record["spec"].as_str()?)?;
    let raw: serde_json::Value = serde_json::from_str(&original).ok()?;
    if !raw.is_object() || spec.operation.function_name() != record["name"].as_str()? {
        return None;
    }
    let arguments = spec.intake(&raw).ok()?.arguments();
    (arguments == value).then(|| stored.to_owned())
}

const INITIAL: &str = "SELECT run.author_message
     FROM storyos.agent_runs AS run
     JOIN storyos.projects USING (owner_user_id, project_id)
    WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
      AND run.run_id = $4::text::uuid AND run.run_kind = ANY($5)
      AND current_user = 'storyos_runtime' AND session_user = current_user
      AND row_security_active('storyos.agent_runs')";

const STEERING: &str = concat!(
    "SELECT CASE WHEN jsonb_typeof(input.payload->'author_message') = 'string' THEN input.payload->>'author_message' END
        FROM (",
    super::agent_trace_steps::steering!("(SELECT created.project_activity_position
        FROM storyos.project_activity_event_payloads AS created
       WHERE (created.owner_user_id, created.project_id, created.receipt_id) =
             (run.owner_user_id, run.project_id, run.receipt_id)
         AND created.event_kind = 'agent_run_created' AND created.payload->>'run_id' = run.run_id::text)"),
    ") AS selected
        JOIN storyos.project_activity_event_payloads AS input USING (owner_user_id, project_id, project_activity_position)
        JOIN storyos.projects USING (owner_user_id, project_id)
        JOIN storyos.agent_runs AS target USING (owner_user_id, project_id)
       WHERE selected.id = $5 AND target.run_id = $3::text::uuid AND target.run_kind = ANY($7)
         AND current_user = 'storyos_runtime' AND session_user = current_user
         AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.domain_receipts')
         AND row_security_active('storyos.project_activity_event_payloads')"
);

// Check both forms that the compaction install checks, also on the prior Attempt of a summary.
macro_rules! unrestricted {
    ($name:literal) => {
        concat!(
            "jsonb_typeof(", $name, ".payload) = 'object' AND COALESCE(", $name, ".payload->'covered_copy_restricted', 'false'::jsonb) = 'false'::jsonb
             AND COALESCE(", $name, ".payload #> '{produced_binding,covered_copy_restricted}', 'false'::jsonb) = 'false'::jsonb"
        )
    };
}

const EXCHANGE: &str = concat!(
    super::agent_trace_calls::subruns!(),
    "
    SELECT CASE
      WHEN jsonb_typeof(attempt.payload) IS DISTINCT FROM 'object'
        OR ($10 <> 'result' AND (jsonb_typeof(p.wire) IS DISTINCT FROM 'object'
            OR jsonb_typeof(p.items) IS DISTINCT FROM 'array'))
        OR COALESCE(p.covered_copy_restricted,'false'::jsonb) <> 'false'::jsonb
        OR COALESCE(p.produced_binding->'covered_copy_restricted','false'::jsonb) <> 'false'::jsonb THEN NULL
      -- A rejected Create releases its manifest for the rebuild (ADR 0053).
      WHEN attempt.attempt_role = 'rejected_create'
        AND p.rejection IS NULL THEN NULL
      WHEN attempt.attempt_role = 'compaction'
        AND (manifest.manifest_role = 'compaction' AND manifest.context_assembly_manifest_id::text = p.assembly_manifest_id)
            IS NOT TRUE THEN NULL
      WHEN attempt.attempt_role IN ('decision','retrieval','late_retrieval','successor')
        AND (manifest.manifest_role IN ('decision','later_request')) IS NOT TRUE THEN NULL
      WHEN attempt.attempt_role IN ('retrieval','late_retrieval','successor')
        AND original.model_attempt_id IS NULL THEN NULL
      -- A successor repeats the request. It has its own response.
      WHEN $10 = 'request' AND (attempt.attempt_role = 'successor' OR
          (attempt.attempt_role = 'decision' AND origin.successor->>'successor_model_attempt_id' IS NOT NULL))
        AND (successor.model_attempt_id IS NOT NULL
             AND ", unrestricted!("successor"), "
             AND (attempt.attempt_role = 'decision' OR (", unrestricted!("original"), "))
             AND successor.payload->>'predecessor_model_attempt_id' = origin.id::text
             AND origin.successor->>'predecessor_model_attempt_id' = origin.id::text
             AND origin.successor->>'model_invocation_id' = attempt.model_invocation_id::text
             AND origin.successor->>'successor_model_attempt_id' = successor.model_attempt_id::text
             AND successor.payload #>> '{projection,digest}' = origin.wire->>'digest'
             AND successor.payload #> '{wire,serialized_payload}' = origin.wire->'serialized_payload'
             AND origin.sent->>'kind' = 'sent_content' AND successor.payload #>> '{evidence,0,kind}' = 'sent_content'
             AND origin.sent->>'availability' = 'current' AND origin.sent->>'attempt_id' = origin.id::text
             AND jsonb_typeof(origin.sent->'content') = 'string'
             AND successor.payload #>> '{evidence,0,availability}' = 'current'
             AND successor.payload #>> '{evidence,0,attempt_id}' = successor.model_attempt_id::text
             AND jsonb_typeof(successor.payload #> '{evidence,0,content}') = 'string') IS NOT TRUE THEN NULL
      -- Both Retrieve operations identify the original Create. A late observation does not replace its stream.
      WHEN attempt.attempt_role IN ('retrieval','late_retrieval')
        AND ((", unrestricted!("original"), ") AND p.original_model_attempt_id = original.model_attempt_id::text
             AND p.response_reference_id = origin.recovery->>'response_reference_id'
             AND p.evidence #>> '{0,kind}' = 'stored_reference'
             AND p.evidence #>> '{0,reference_id}' = p.response_reference_id
             AND p.evidence #>> '{0,attempt_id}' = attempt.model_attempt_id::text
             AND p.evidence #>> '{0,availability}' = 'current'
             AND attempt.destination_context_manifest_id = retrieved.destination_context_manifest_id
             AND attempt.outbound_disclosure_manifest_id = retrieved.outbound_disclosure_manifest_id
             AND CASE attempt.attempt_role WHEN 'retrieval' THEN p.operation = 'retrieve_original_result'
                  ELSE p.operation = 'retrieve_late_result' AND origin.successor->>'late_result_checked' = 'true'
                   AND origin.successor->>'successor_model_attempt_id' = successor.model_attempt_id::text
                   AND successor.payload->>'predecessor_model_attempt_id' = original.model_attempt_id::text END)
             IS NOT TRUE THEN NULL
      WHEN (attempt.attempt_role IN ('retrieval','late_retrieval')
            OR recovered.arguments
            OR (attempt.attempt_role = 'decision' AND $10 = 'output'
                AND (retrieved.model_attempt_id IS NOT NULL OR assembly.context_assembly_manifest_id IS NOT NULL
                  OR origin.recovery->>'retrieval_attempt_id' IS NOT NULL OR origin.recovery->>'disposition' = 'settled')))
        AND (origin.recovery->>'reconciled' = 'true'
          AND origin.recovery->>'owner_user_id' = run.owner_user_id::text
          AND origin.recovery->>'project_id' = run.project_id::text
          AND origin.recovery->>'conversation_id' = COALESCE(run.conversation_id::text, '')
          AND origin.recovery->>'original_model_attempt_id' = origin.id::text
          AND origin.recovery->>'retrieval_attempt_id' = retrieved.model_attempt_id::text
          AND origin.recovery->>'response_reference_id' = origin.recovery->>'reference_id'
          AND origin.recovery->>'response_reference_id' = retrieved.payload->>'response_reference_id'
          -- Only a selected result releases the original reservation at recovery.
          AND origin.recovery->'reservation_released' = to_jsonb(origin.recovery->>'disposition' = 'settled')
          AND origin.recovery->'supplies_decision' = to_jsonb(origin.decision_id IS NOT NULL)
          AND origin.recovery->'supplies_tool_call' = to_jsonb(origin.decision_kind IS NOT DISTINCT FROM 'tool_request')
          AND (origin.recovery->>'disposition' <> 'settled' OR (
             origin.response_reference = origin.recovery->>'reference_id'
             AND retrieved.dispatch_state = 'settled'
             AND retrieved.payload->>'result' IN ('complete_selected','complete_function_request')
             AND ", unrestricted!("retrieved"), "
             AND jsonb_typeof(origin.wire) = 'object' AND jsonb_typeof(retrieved.payload->'wire') = 'object'
             AND retrieved.payload #>> '{evidence,0,kind}' = 'stored_reference'
             AND retrieved.payload #>> '{evidence,0,availability}' = 'current'))
          AND CASE
            -- An unselected Retrieve leaves the original stream under its own manifest.
            WHEN attempt.attempt_role = 'decision' AND $10 = 'output'
             AND origin.recovery->>'disposition' IN ('kept_unknown','evidence_only') THEN attempt.dispatch_state = 'uncertain'
            WHEN (origin.recovery->>'assembly_manifest_id' = assembly.context_assembly_manifest_id::text
              AND (retrieved.destination_context_manifest_id, retrieved.outbound_disclosure_manifest_id) =
                  (assembly.destination_context_manifest_id, assembly.outbound_disclosure_manifest_id)) IS NOT TRUE THEN false
            WHEN origin.network_io = 'false'::jsonb THEN origin.evidence @> jsonb_build_array(jsonb_build_object(
                 'kind','provider_report','attempt_id',origin.id::text,'availability','current','report',$14::text))
            -- Only settlement adds the stored_reference of the received response.
            WHEN origin.network_io = 'true'::jsonb THEN attempt.attempt_role <> 'late_retrieval'
                 AND origin.recovery->>'disposition' = 'settled' AND (
                       SELECT count(*) FROM jsonb_array_elements(
                          CASE WHEN jsonb_typeof(origin.evidence) = 'array' THEN origin.evidence END) AS proof
                        WHERE proof @> jsonb_build_object('kind','stored_reference','attempt_id',origin.id::text,
                            'availability','current','reference_id',origin.response_reference))
                       -- A manifest or prior binding with the same ID needs its own entry.
                       = 1 + (manifest.context_assembly_manifest_id::text = origin.response_reference)::int
                         + CASE jsonb_typeof(origin.prior_binding)
                             WHEN 'null' THEN 0
                             WHEN 'string' THEN (origin.prior_binding = to_jsonb(origin.response_reference))::int END
          END
          AND (origin.recovery->>'disposition' = 'settled' OR (
              origin.decision_id IS NULL AND origin.decision_kind IS NULL
              AND origin.recovery->'advances_continuation' = 'false'::jsonb
              AND ((origin.recovery->>'disposition' = 'kept_unknown' AND retrieved.payload->>'result' IN ('unknown','incomplete'))
                   OR (origin.recovery->>'disposition' = 'evidence_only' AND run.status = 'cancelled'
                       AND retrieved.payload->>'result' IN ('complete_selected','complete_function_request')))))
          AND retrieved.payload #>> '{evidence,0,attempt_id}' = retrieved.model_attempt_id::text
          AND retrieved.payload #>> '{evidence,0,reference_id}' = origin.recovery->>'reference_id'
          AND retrieved.payload->>'original_model_attempt_id' = origin.id::text
          AND retrieved.payload->>'operation' = 'retrieve_original_result'
          AND retrieved.model_invocation_id = attempt.model_invocation_id
          AND retrieved.conversation_id IS NOT DISTINCT FROM run.conversation_id) IS NOT TRUE THEN NULL
      -- The Retrieve supplies the arguments. The Tool supplies its own result.
      WHEN recovered.arguments AND (origin.recovery->>'disposition' = 'settled'
          AND origin.recovery->'supplies_decision' = 'true'::jsonb
          AND origin.recovery->'supplies_tool_call' = 'true'::jsonb
          AND retrieved.payload->>'result' = 'complete_selected'
          AND origin.sent->>'kind' = 'sent_content' AND origin.sent->>'availability' = 'current'
          AND origin.sent->>'attempt_id' = origin.id::text
          AND ", super::agent_trace_calls::selected_batch!(), ") IS NOT TRUE THEN NULL
      -- A selected response is kept on both Attempts. Settlement can change item order.
      WHEN $10 = 'output' AND attempt.attempt_role IN ('decision','retrieval')
       AND origin.recovery->>'disposition' = 'settled'
       AND (SELECT count(*) FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(peer.items) = 'array' THEN peer.items END) AS sibling
                 WHERE sibling->>'item_id' = item->>'item_id' AND sibling->$11 = item->$11
                   AND COALESCE(sibling->'escaped_fields' ? $11, false) = COALESCE(item->'escaped_fields' ? $11, false)) <> 1
            THEN NULL
      -- A later request still contains the summary if its installation row disappears.
      WHEN attempt.attempt_role <> 'compaction' AND (manifest.manifest_role = 'later_request'
            OR compact.install_state = 'installed' OR manifest.payload #>> '{selected,0,projection_mode}' = 'derived_summary')
        AND (manifest.manifest_role = 'later_request' AND compact.install_state = 'installed'
             AND manifest.payload #>> '{selected,0,projection_mode}' = 'derived_summary'
             AND compact.installed_model_attempt_id = origin.id
             AND compact.installed_model_invocation_id = attempt.model_invocation_id
             AND producer.model_attempt_id IS NOT NULL AND (", unrestricted!("producer"), ")) IS NOT TRUE THEN NULL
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
      WHEN recovered.arguments THEN (
        WITH selected AS (
            SELECT entry FROM jsonb_array_elements(p.items) AS entry WHERE entry->>'call_id' = call.call_id LIMIT 2
        ), source AS (
            SELECT entry FROM jsonb_array_elements(CASE WHEN jsonb_typeof(peer.items) = 'array' THEN peer.items END)
                AS entry WHERE entry->>'call_id' = call.call_id LIMIT 2
        )
        SELECT CASE WHEN count(*) = 1 AND bool_and(selected.entry = source.entry
            AND jsonb_typeof(selected.entry->'item_id') = 'string'
            AND selected.entry->>'name' = call.function_name
            AND selected.entry->>'role' = 'tool' AND selected.entry->>'state' = 'complete'
            AND selected.entry->>'native_type' = 'function_call'
            AND jsonb_typeof(selected.entry->'arguments') = 'string')
          AND (jsonb_typeof(call.arguments) = 'object'
            OR (jsonb_typeof(call.arguments) = 'string' AND call.state = 'refused'))
          THEN jsonb_build_object('spec', call.tool_spec_revision, 'name', call.function_name,
              'arguments', min(selected.entry->>'arguments'), 'stored', call.arguments::text,
              'digest', CASE WHEN jsonb_typeof(call.arguments) = 'string' THEN call.argument_digest END,
              'escaped_fields', CASE WHEN bool_or(jsonb_typeof(selected.entry->'escaped_fields') = 'array'
                AND selected.entry->'escaped_fields' ? 'arguments') THEN jsonb_build_array('arguments') END)::text END
          FROM selected CROSS JOIN source)
      WHEN $10 = 'arguments' AND jsonb_typeof(call.arguments) IN ('object','string')
        THEN call.arguments #>> '{}'
      WHEN $10 = 'result' AND call.state IN ('settled','refused')
        AND call.result_bytes = octet_length(call.result_text) THEN call.result_text END,
        recovered.arguments AS recovered_arguments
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
      LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(attempt.payload) = 'object' THEN attempt.payload END)
        AS p(wire jsonb, items jsonb, evidence jsonb, covered_copy_restricted jsonb, produced_binding jsonb,
             execution_profile jsonb, continuation jsonb,
             original_model_attempt_id text, response_reference_id text, response_reference text, operation text, rejection text, assembly_manifest_id text,
             original_result_retrieval jsonb, unknown_create_successor jsonb, decision jsonb, tool_call_batch jsonb) ON true
      LEFT JOIN storyos.model_attempts AS original ON attempt.attempt_role IN ('successor','retrieval','late_retrieval')
       AND (original.owner_user_id, original.project_id, original.run_id, original.decision_position,
            original.model_invocation_id) = (attempt.owner_user_id, attempt.project_id, attempt.run_id,
             attempt.decision_position, attempt.model_invocation_id)
       AND original.conversation_id IS NOT DISTINCT FROM run.conversation_id AND original.attempt_role = 'decision'
      CROSS JOIN LATERAL (
          SELECT COALESCE(original.model_attempt_id, attempt.model_attempt_id) AS id,
            CASE WHEN original.model_attempt_id IS NULL THEN attempt.decision_id ELSE original.decision_id END AS decision_id,
            CASE WHEN original.model_attempt_id IS NULL THEN p.decision->>'kind'
                 ELSE original.payload #>> '{decision,kind}' END AS decision_kind,
            CASE WHEN original.model_attempt_id IS NULL THEN p.execution_profile->'network_io'
                 ELSE original.payload #> '{execution_profile,network_io}' END AS network_io,
            CASE WHEN original.model_attempt_id IS NULL THEN p.continuation->'known_prior_continuation_binding_id'
                 ELSE original.payload #> '{continuation,known_prior_continuation_binding_id}' END AS prior_binding,
            CASE WHEN original.model_attempt_id IS NULL THEN p.evidence ELSE original.payload->'evidence' END AS evidence,
            CASE WHEN original.model_attempt_id IS NULL THEN p.response_reference
                 ELSE original.payload->>'response_reference' END AS response_reference,
            CASE WHEN original.model_attempt_id IS NULL THEN p.original_result_retrieval
                 ELSE original.payload->'original_result_retrieval' END AS recovery,
            CASE WHEN original.model_attempt_id IS NULL THEN p.unknown_create_successor
                 ELSE original.payload->'unknown_create_successor' END AS successor,
            CASE WHEN original.model_attempt_id IS NULL THEN p.wire ELSE original.payload->'wire' END AS wire,
            CASE WHEN original.model_attempt_id IS NULL THEN p.evidence->0 ELSE original.payload #> '{evidence,0}' END AS sent
      ) AS origin
      LEFT JOIN storyos.context_assembly_manifests AS manifest
        ON (manifest.owner_user_id, manifest.project_id, manifest.run_id, manifest.decision_position,
            manifest.destination_context_manifest_id, manifest.outbound_disclosure_manifest_id) =
           (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.decision_position,
            COALESCE(original.destination_context_manifest_id, attempt.destination_context_manifest_id),
            COALESCE(original.outbound_disclosure_manifest_id, attempt.outbound_disclosure_manifest_id))
      LEFT JOIN storyos.model_attempts AS successor
        ON (successor.owner_user_id, successor.project_id, successor.run_id, successor.decision_position,
            successor.model_invocation_id) = (attempt.owner_user_id, attempt.project_id, attempt.run_id,
             attempt.decision_position, attempt.model_invocation_id)
       AND successor.attempt_role = 'successor' AND successor.conversation_id IS NOT DISTINCT FROM run.conversation_id
      LEFT JOIN storyos.model_attempts AS retrieved
        ON (retrieved.owner_user_id, retrieved.project_id, retrieved.run_id, retrieved.decision_position) =
           (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.decision_position)
       AND retrieved.attempt_role = 'retrieval'
      LEFT JOIN storyos.context_assembly_manifests AS assembly
        ON $10 IN ('arguments','output') AND attempt.attempt_role IN ('decision','retrieval','late_retrieval')
       AND assembly.manifest_role = 'retrieval'
       AND (assembly.owner_user_id, assembly.project_id, assembly.run_id, assembly.decision_position) =
           (attempt.owner_user_id, attempt.project_id, attempt.run_id, attempt.decision_position)
      CROSS JOIN LATERAL (
          SELECT $10 = 'arguments' AND attempt.attempt_role = 'decision' AND
              (origin.recovery IS NOT NULL OR retrieved.model_attempt_id IS NOT NULL
                OR assembly.context_assembly_manifest_id IS NOT NULL) AS arguments
      ) AS recovered
      CROSS JOIN LATERAL (
          SELECT CASE WHEN attempt.attempt_role = 'decision' THEN retrieved.payload->'items'
                      ELSE original.payload->'items' END AS items
      ) AS peer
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
       AND producer.payload->>'assembly_manifest_id' = compact.producer_manifest_id::text
      LEFT JOIN storyos.model_attempts AS prior
        ON (prior.owner_user_id, prior.project_id, prior.conversation_id, prior.model_attempt_id) =
           (attempt.owner_user_id, attempt.project_id, attempt.conversation_id,
             CASE WHEN attempt.attempt_role <> 'compaction' THEN compact.prior_model_attempt_id
                  WHEN pg_input_is_valid(p.wire->>'prior_model_attempt_id', 'uuid')
                  THEN (p.wire->>'prior_model_attempt_id')::uuid END)
       AND prior.attempt_role IN ('decision','successor')
       AND prior.dispatch_state = 'settled'
       AND prior.payload->>'response_reference' = CASE WHEN attempt.attempt_role = 'compaction'
           THEN p.wire->>'prior_response_reference' ELSE producer.payload #>> '{wire,prior_response_reference}' END
       AND EXISTS (SELECT 1 FROM storyos.agent_runs AS earlier
         JOIN storyos.context_assembly_manifests AS assembly USING (owner_user_id, project_id, run_id)
        WHERE (earlier.owner_user_id, earlier.project_id, earlier.run_id, earlier.conversation_id) =
              (prior.owner_user_id, prior.project_id, prior.run_id, prior.conversation_id)
          AND earlier.run_kind = 'author'
          AND ((prior.run_id = run.run_id AND prior.decision_position < attempt.decision_position)
            OR (prior.run_id <> run.run_id AND earlier.status = 'completed'))
          AND (assembly.destination_context_manifest_id, assembly.outbound_disclosure_manifest_id) =
              (prior.destination_context_manifest_id, prior.outbound_disclosure_manifest_id)
          AND (compact.compaction_id IS NULL OR assembly.context_assembly_manifest_id = compact.prior_manifest_id))
       AND (attempt.attempt_role <> 'compaction' OR compact.compaction_id IS NULL OR
           (compact.producer_model_attempt_id, compact.producer_invocation_id, compact.prior_model_attempt_id) =
           (attempt.model_attempt_id, attempt.model_invocation_id, prior.model_attempt_id))
     WHERE (run.owner_user_id, run.project_id, run.run_id) = ($1::text::uuid, $2::text::uuid, $3::text::uuid)
       AND (run.run_kind = ANY($12) OR (run.run_kind = ANY($13) AND $10 = 'output' AND $11 = 'text'
          AND EXISTS (SELECT 1 FROM subruns WHERE subrun_run_id = run.run_id)
          AND ", crate::subrun_read::text_entry!(), "))
       AND current_user = 'storyos_runtime' AND session_user = current_user
       AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.tool_calls')
       AND row_security_active('storyos.model_attempts') AND row_security_active('storyos.subrun_requests')
       AND row_security_active('storyos.active_context_compactions') AND row_security_active('storyos.context_assembly_manifests')"
);
