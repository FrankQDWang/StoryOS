//! The Agent Decision of one terminal model response. The Create, the retrieval, and the
//! successor of a request decide a response with this one order (ADR 0084).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ModelResponse};
use storyos_core::{AgentDecisionOutcome, DeclaredLocation, validate_agent_decision};

/// The facts of one path that decide a response.
pub(crate) struct ResponseInputs<'a> {
    /// The Attempt payload whose Step Snapshot pinned the Tool Exposure of the request.
    pub attempt_payload: &'a serde_json::Value,
    /// The targets that a `propose_edit` call can change: the declared targets of the request
    /// for the Create and the successor, and the admitted Proposal targets of the Chapter of the
    /// Run for a retrieval.
    pub declared: &'a [DeclaredLocation],
    /// A Tool qualification probe makes no Agent Decision (ADR 0049).
    pub probe: bool,
}

pub(crate) struct ResponseDecision {
    pub outcome: AgentDecisionOutcome,
    /// The evidence of the ToolCall batch, when the response has a Tool item.
    pub batch_evidence: Option<serde_json::Value>,
}

/// Validates the ToolCall batch of `response` against the Step Snapshot and the current
/// authority, screens its `propose_edit` calls, and selects the Agent Decision.
pub(crate) async fn decide_response(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    inputs: ResponseInputs<'_>,
    response: &ModelResponse,
) -> Result<ResponseDecision, CompleteAgentRunError> {
    if inputs.probe {
        return Ok(ResponseDecision {
            outcome: AgentDecisionOutcome::NoDecision,
            batch_evidence: None,
        });
    }
    let batch =
        crate::agent_run_tool_call::validate_batch(client, inputs.attempt_payload, response)
            .await?;
    let batch =
        crate::agent_run_propose_edit::screen(client, claim, inputs.declared, response, batch)
            .await?;
    Ok(ResponseDecision {
        batch_evidence: crate::agent_run_tool_call::batch_evidence(&batch),
        outcome: validate_agent_decision(batch),
    })
}
