//! The fence of an interrupted ToolCall and the late result after it (S5-08, ADR 0086). The
//! cancel transaction writes one ToolCall Cancellation fence on each dispatched ToolCall and
//! settles it `unknown`; the next claim after a Worker restart writes a restart fence the same
//! way. The Worker stops only after it reads a committed fence, and it can only drop the
//! exchange. A result that arrives after the fence settles the disclosure and the effect evidence
//! of its exact Destination Attempt only.

use serde_json::{Value, json};
use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, ProjectScope, ToolCallRequest, ToolDispatchClaim,
};
use storyos_core::{ToolAttemptSettlement, ToolCallState, ToolObservation};
use uuid::Uuid;

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, append_event, locked, refuse};
use crate::agent_run_tool_dispatch::settled_attempt;
use crate::agent_run_work::complete_unavailable;
use crate::statement_cache::together;

/// What fenced a dispatched ToolCall, with the Run fence token that the fence committed with.
#[derive(Clone, Copy)]
pub(crate) enum ToolCallFence {
    /// The ToolCall Cancellation fence of `cancelAgentRun`.
    Cancellation { fence_generation: u64 },
    /// The next claim of the Run after the Worker that dispatched the ToolCall lost its lease.
    Restart { fence_token: i64 },
}

impl ToolCallFence {
    fn record(self) -> Value {
        let (cause, token) = match self {
            Self::Cancellation { fence_generation } => {
                ("run_cancelled", fence_generation.to_string())
            }
            Self::Restart { fence_token } => ("worker_restart", fence_token.to_string()),
        };
        // The MCP transport has no remote abort: the Host only drops its local exchange.
        json!({
            "fence_id": Uuid::now_v7().to_string(),
            "cause": cause,
            "run_fence_token": token,
            "local_stop": "drop_exchange",
            "remote_abort": "unsupported",
        })
    }
}

/// Fences each ToolCall of `tool_calls` whose Run is in `runs`, the Runs that the author cancels with
/// their new fence generations, in the cancel transaction and so before any local stop. A `pending`
/// ToolCall refuses before its claim; a `dispatched` ToolCall settles `unknown` with its fence, and
/// nothing is sent.
pub(crate) async fn fence_on_cancel(
    client: &crate::statement_cache::Client,
    project_scope: &ProjectScope,
    runs: &[(String, u64)],
    tool_calls: &[(String, ToolCallRow)],
) -> Result<(), CompleteAgentRunError> {
    let fenced = tool_calls.iter().filter_map(|(run_id, row)| {
        let (_, fence_generation) = runs.iter().find(|(cancelled, _)| cancelled == run_id)?;
        let fence = ToolCallFence::Cancellation {
            fence_generation: *fence_generation,
        };
        Some(async move {
            let run = ClaimedAgentRun {
                project_scope: project_scope.clone(),
                run_id: run_id.clone(),
                // The cancel transaction holds the Run lock; no fence check follows.
                fence_token: 0,
            };
            match row.state {
                ToolCallState::Pending => {
                    refuse(
                        client,
                        &run,
                        row,
                        ToolCallState::Refused,
                        storyos_core::RUN_CANCELLED_REFUSAL,
                    )
                    .await
                }
                _ => settle_interrupted(client, &run, row, fence).await,
            }
        })
    });
    together(fenced).await.into_iter().collect()
}

/// Settles a `dispatched` ToolCall `unknown` with its fence: the outcome of the exchange is not
/// known, and no Gateway sends it again.
pub(crate) async fn settle_interrupted(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    fence: ToolCallFence,
) -> Result<(), CompleteAgentRunError> {
    let settlement =
        storyos_core::settle_tool_call(row.plan()?.tool.spec, &ToolObservation::OutcomeUnknown);
    let mut attempt = settled_attempt(
        row,
        settlement.attempt.as_str(),
        settlement.outcome.record(),
    );
    attempt["fence"] = fence.record();
    attempt["reservation"] = storyos_core::ToolCallClass::Unknown.reservation();
    crate::agent_run_tool_authority::resolve(
        client,
        claim,
        row,
        Resolution {
            state: settlement.state,
            refusal: None,
            attempt: Some(&attempt),
            outcome: Some(settlement.outcome.record()),
            result: None,
        },
    )
    .await
}

/// Records the observation of a Worker whose lease a fence ended, as evidence of its exact
/// Destination Attempt. Only a ToolCall that a fence settled takes it, one time; the state stays
/// `unknown`, the result text never becomes the result of the ToolCall, no Source Snapshot is
/// captured, and the reservation stays. A ToolCall that no fence settled yet keeps nothing: the
/// next claim settles it.
pub(crate) async fn record_late(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    request: &ToolCallRequest,
    dispatch: &ToolDispatchClaim,
    observation: &ToolObservation,
) -> Result<(), CompleteAgentRunError> {
    let Some(row) = locked(client, claim, &request.tool_call_id, ToolCallState::Unknown)
        .await?
        .filter(|row| {
            row.destination_attempt_id.as_deref() == Some(dispatch.destination_attempt_id.as_str())
        })
    else {
        return Ok(());
    };
    let Some(mut attempt) = row.attempt.clone().filter(|attempt| {
        attempt.get("fence").is_some() && attempt.get("late_observation").is_none()
    }) else {
        return Ok(());
    };
    let late = storyos_core::late_tool_evidence(request.tool.spec, observation);
    let class = storyos_core::tool_call_class(
        ToolCallState::Unknown,
        Some(ToolAttemptSettlement::OutcomeUnknown),
        Some(late.attempt),
    );
    let outcome = late.outcome.record();
    attempt["late_observation"] = json!({
        "settlement": late.attempt.as_str(),
        "outcome": outcome,
        "disclosure_confirmation": {
            "event_id": attempt["outbound_disclosure_event"]["event_id"].clone(),
            "state": outcome["outbound_disclosure"].clone(),
        },
        "result_text": late.result.as_ref().map(|result| result.text.as_str()),
        "result_digest": late.result.as_ref().map(|result| result.digest.as_str()),
        "result_bytes": late.result.as_ref().map(|result| result.bytes),
    });
    client
        .execute(
            "UPDATE storyos.tool_calls SET attempt = $4::text::jsonb, effect_outcome = $5::text::jsonb
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND tool_call_id = $3::text::uuid AND state = 'unknown'",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &row.tool_call_id,
                &attempt.to_string(),
                &outcome.to_string(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    append_event(
        client,
        claim,
        "tool_call_late_result",
        &json!({
            "tool_call_id": row.tool_call_id,
            "call_id": row.call_id,
            "destination_attempt_id": row.destination_attempt_id,
            "class": class.map(storyos_core::ToolCallClass::as_str),
            "outcome": outcome,
            "result_bytes": late.result.as_ref().map(|result| result.bytes),
        }),
    )
    .await
}

#[cfg(test)]
#[path = "agent_run_tool_recovery_tests.rs"]
pub(crate) mod tests;
