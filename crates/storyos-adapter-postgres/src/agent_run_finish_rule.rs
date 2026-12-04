//! The records of the finish rule of ADR 0091 section 4 as ADR 0111 amends it: the `tool_choice`
//! of the active RunStep from its position, and the next RunStep after a response with no
//! function call.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::ToolChoice;

use crate::agent_run_work::{RunPhaseRow, WorkPhase};

/// The `tool_choice` of the request of the active RunStep of `run`: its position decides (ADR
/// 0111). A capture has no `finish` call, so each of its requests requires a call (ADR 0094
/// section 5).
pub(crate) fn tool_choice(run: &RunPhaseRow) -> Result<ToolChoice, CompleteAgentRunError> {
    run_step_place(run).map(|place| run.kind.tool_choice(place.decision_position))
}

/// The RunStep limit of the active RunStep of `run`, from the limit of its kind.
pub(crate) fn run_step_limit(
    run: &RunPhaseRow,
) -> Result<storyos_core::RunStepLimit, CompleteAgentRunError> {
    run_step_place(run).map(|place| run.kind.run_step_limit(place.decision_position))
}

/// The RunStep limit that the finish rule applies to a response of the active RunStep of `run`.
pub(crate) fn finish_rule_limit(
    run: &RunPhaseRow,
) -> Result<storyos_core::FinishRuleLimit, CompleteAgentRunError> {
    run_step_place(run).map(|place| run.kind.finish_rule_limit(place.decision_position))
}

/// The place of the active RunStep of `run` against the limit of its kind (ADR 0103 section 5).
pub(crate) fn run_step_place(
    run: &RunPhaseRow,
) -> Result<storyos_core::RunStepPlace, CompleteAgentRunError> {
    run.decision_position
        .parse::<u64>()
        .map(|position| run.kind.run_step_place(position))
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))
}

/// The finish rule for a response that a recovery path settles in the active RunStep of `run`,
/// with the `tool_choice` of that RunStep, as for a created response (ADR 0091, ADR 0088). The
/// Host executes no call of the last RunStep. A response of that RunStep that advances the
/// continuation keeps its calls as evidence, because the request that names it answers each of
/// them (ADR 0091 section 5). The calls of another response leave the items.
pub(crate) fn recovered_outcome(
    run: &RunPhaseRow,
    response: &mut storyos_application::ModelResponse,
    outcome: storyos_core::AgentDecisionOutcome,
) -> Result<storyos_core::FinishRuleOutcome, CompleteAgentRunError> {
    let limit = run_step_limit(run)?;
    let rule = storyos_core::apply_finish_rule(
        finish_rule_limit(run)?,
        outcome,
        response.state,
        &response.items,
    );
    let advances = matches!(
        rule,
        storyos_core::FinishRuleOutcome::NoResult
            | storyos_core::FinishRuleOutcome::Settle(
                storyos_core::AgentDecisionOutcome::Decision {
                    advances_continuation: true,
                    ..
                }
            )
    );
    if !run.kind.keeps_calls(limit) && !advances {
        response
            .items
            .retain(|item| item.role != storyos_core::StreamItemRole::Tool);
    }
    Ok(rule)
}

/// Binds the settled response of a text with no function call as the prior response of the next
/// RunStep, and opens that RunStep. The model reads its own text when it continues.
pub(crate) async fn open_after_text(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    attempt_id: &str,
    payload: &serde_json::Value,
) -> Result<WorkPhase, CompleteAgentRunError> {
    crate::agent_run_continuation::bind_produced_continuation(
        client, claim, attempt_id, payload, payload,
    )
    .await?;
    crate::agent_run_tool_result::open_next_step(client, claim, run).await
}

#[cfg(test)]
#[path = "agent_run_finish_rule_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "agent_run_finish_rule_recovery_tests.rs"]
mod recovery_tests;
