//! The function calling probe of one AgentRun (ADR 0049).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ToolProbeRequest};
use storyos_core::ToolProbe;

use crate::agent_run_work::{RunPhaseRow, complete_unavailable};

/// The probe of one AgentRun and the prior response reference that it continues.
pub(crate) struct ProbeRequest {
    pub request: ToolProbeRequest,
    pub previous_response_reference: Option<String>,
}

/// The probe that the author message of `run` asks for under the current compatibility
/// Decision, or `None` for an ordinary request. A function output probe continues the function
/// call of an earlier probe of the same Conversation, Registration, and destination; without
/// one, it has no call ID.
pub(crate) async fn probe_request(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<Option<ProbeRequest>, CompleteAgentRunError> {
    let qualification =
        crate::update_project_assistance::read_assistance_record(client, &claim.project_scope)
            .await
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?
            .map(|record| record.runtime_qualification);
    let Some(probe) = qualification.and_then(|qualification| {
        storyos_core::tool_probe(
            &run.author_message,
            &run.model_registration_revision,
            qualification,
        )
    }) else {
        return Ok(None);
    };
    Ok(match probe {
        ToolProbe::FunctionCall => Some(ProbeRequest {
            request: ToolProbeRequest::FunctionCall,
            previous_response_reference: None,
        }),
        ToolProbe::FunctionCallOutput => {
            let prior = prior_function_call(client, claim, run).await?;
            let (previous_response_reference, call_id) = prior.unzip();
            Some(ProbeRequest {
                request: ToolProbeRequest::FunctionCallOutput { call_id },
                previous_response_reference,
            })
        }
    })
}

/// The response reference and the call ID of the latest function call probe of the Conversation.
/// The probe must have the Registration, and thus the mapping, and the destination of `run`.
async fn prior_function_call(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<Option<(String, String)>, CompleteAgentRunError> {
    Ok(client
        .query_opt(
            "SELECT attempt.payload->>'response_reference',
                    jsonb_build_object('call_id', item->'call_id',
                                       'escaped_fields', item->'escaped_fields')::text,
                    item->>'call_id'
               FROM storyos.model_attempts AS attempt
               JOIN storyos.agent_runs AS prior
                 ON (prior.owner_user_id, prior.project_id, prior.run_id) =
                    (attempt.owner_user_id, attempt.project_id, attempt.run_id)
               JOIN storyos.project_external_use_binding_revisions AS binding
                 ON (binding.owner_user_id, binding.project_id,
                     binding.project_model_use_binding_revision) =
                    (prior.owner_user_id, prior.project_id,
                     prior.project_model_use_binding_revision)
              CROSS JOIN LATERAL jsonb_array_elements(
                      COALESCE(attempt.payload->'items', '[]'::jsonb)) AS item
              WHERE attempt.owner_user_id = $1::text::uuid AND attempt.project_id = $2::text::uuid
                AND attempt.conversation_id = $3::text::uuid
                AND attempt.payload->>'tool_qualification' = $4
                AND attempt.payload->>'response_reference' IS NOT NULL
                AND item->>'native_type' = 'function_call' AND item->>'call_id' IS NOT NULL
                AND prior.model_registration_revision::text = $5
                AND binding.processing_destination_identity::text = $6
              ORDER BY attempt.model_attempt_id DESC
              LIMIT 1",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &run.conversation_id,
                &ToolProbe::FunctionCall.as_str(),
                &run.model_registration_revision,
                &run.binding_identity,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .map(|row| {
            let call_id = probe_call_id(row.get(/*idx*/ 1), row.get(/*idx*/ 2));
            (row.get(/*idx*/ 0), call_id)
        }))
}

/// The call ID of a stored function call item, as the model gave it: the function output probe
/// sends it to the model. `fields` and `sql_text` are as `sql_field_text` reads them.
pub(crate) fn probe_call_id(fields: &str, sql_text: String) -> String {
    crate::model_attempt_items::sql_field_text(fields, |item| item.call_id, sql_text)
}

/// True when the decision Attempt of `payload` is a Tool qualification probe. Its response
/// makes no Agent Decision on any path (ADR 0049).
pub(crate) fn is_probe(payload: &serde_json::Value) -> bool {
    payload.get("tool_qualification").is_some()
}
