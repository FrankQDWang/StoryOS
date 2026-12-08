//! The calls of the function outputs of a decision request, and its Tool outputs (ADR 0089). A
//! request sends the call of each output only in a full input, and the estimate of that input
//! counts them (#2156).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ToolOutput, ToolOutputOrigin};
use storyos_core::CurrentPassageAssemblyRecord;

use crate::agent_run_tool_authority::damaged;
use crate::agent_run_work::complete_unavailable;

/// The read of the stored call of each function output, by its position in the request.
pub(crate) const OUTPUT_CALLS_QUERY: &str =
    "SELECT input.ordinal, call.function_name, call.arguments::text
   FROM unnest($4::text[], $5::text[]) WITH ORDINALITY AS input(tool_call_id, call_id, ordinal)
   JOIN storyos.tool_calls AS call
     ON call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
    AND call.run_id = $3::text::uuid AND call.tool_call_id = input.tool_call_id::uuid
    AND call.call_id = input.call_id";

/// The call of each function output of `assembly`, in item order: each selected `tool_result`
/// item and each output of a load, by the Core role rule (ADR 0089). The call of each output is
/// the stored ToolCall that the item names. An assembly with no function output reads nothing.
pub(crate) async fn output_calls(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    assembly: &CurrentPassageAssemblyRecord,
) -> Result<Vec<storyos_core::CallText>, CompleteAgentRunError> {
    let pairs = storyos_core::function_outputs(assembly);
    if pairs.is_empty() {
        return Ok(Vec::new());
    }
    let (tool_call_ids, call_ids): (Vec<&str>, Vec<&str>) = pairs
        .iter()
        .map(|(source, _)| (source.tool_call_id.as_str(), source.call_id.as_str()))
        .unzip();
    let mut stored: std::collections::BTreeMap<i64, tokio_postgres::Row> = client
        .query(
            OUTPUT_CALLS_QUERY,
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &tool_call_ids,
                &call_ids,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .into_iter()
        .map(|row| (row.get(/*idx*/ 0), row))
        .collect();
    let mut calls = Vec::new();
    for (ordinal, (source, item)) in (1_i64..).zip(pairs) {
        if item.source_version != source.source_version() {
            return Err(damaged("The tool_result Context item is damaged"));
        }
        let row = stored
            .remove(&ordinal)
            .ok_or_else(|| damaged("The ToolCall of a tool_result is missing"))?;
        calls.push(storyos_core::CallText {
            name: row.get(/*idx*/ 1),
            arguments: canonical_arguments(row.get(/*idx*/ 2))?,
        });
    }
    Ok(calls)
}

/// The function outputs of `assembly`, in item order, with `calls`, the call of each output that
/// `output_calls` gives. The outputs of the Decision `prior_decision_id` of the prior response
/// answer that response; the others belong to earlier RunSteps.
pub(crate) fn tool_outputs(
    assembly: &CurrentPassageAssemblyRecord,
    calls: Vec<storyos_core::CallText>,
    prior_decision_id: Option<&str>,
) -> Vec<ToolOutput> {
    (storyos_core::function_outputs(assembly).into_iter())
        .zip(calls)
        .map(|((source, item), call)| ToolOutput {
            call_id: source.call_id.clone(),
            name: call.name,
            arguments: call.arguments,
            output: item.content.clone(),
            origin: match prior_decision_id == Some(source.decision_id.as_str()) {
                true => ToolOutputOrigin::PriorResponse,
                false => ToolOutputOrigin::EarlierStep,
            },
        })
        .collect()
}

/// The arguments of a stored call as the request sends them. A call that failed its validation
/// keeps its arguments text as a JSON string.
pub(crate) fn canonical_arguments(stored: &str) -> Result<String, CompleteAgentRunError> {
    let arguments: serde_json::Value = serde_json::from_str(stored)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(match arguments {
        serde_json::Value::String(text) => text,
        arguments => storyos_core::canonical_json(&arguments),
    })
}
