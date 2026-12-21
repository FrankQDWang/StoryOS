use storyos_application::{
    CacheUse, ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError, ModelUsage,
    RejectionCondition,
};
use storyos_core::{
    AgentDecisionKind, AgentDecisionOutcome, NativeStreamItem, ProseChangeCandidate,
};
use uuid::Uuid;

use crate::agent_run_work::{RunPhaseRow, WorkPhase, complete_unavailable, update_run};
use crate::open_block_proposal::ProseOpening;

/// The validated result of one Create exchange for the active decision Model Attempt.
pub(crate) struct CreateResult<'a> {
    pub attempt_id: &'a str,
    pub items: &'a [NativeStreamItem],
    /// Each item of the response: also an item that the finish rule of a recovery keeps out of
    /// `items`. A stream item that the response does not have leaves the items (#2176).
    pub response_items: &'a [NativeStreamItem],
    pub outcome: AgentDecisionOutcome,
    pub usage: ModelUsage,
    pub cache_use: CacheUse,
    pub response_reference: Option<&'a str>,
    pub settlement: CreateSettlement<'a>,
}

/// How the destination answered one Create.
pub(crate) enum CreateSettlement<'a> {
    Response,
    /// The response asks for a function, and its batch did not validate: no ToolCall exists
    /// (ADR 0084). The items stay as evidence, and the Run ends as `function_request_refusal`
    /// says.
    FunctionRequested,
    /// The Decision is a validated function request: its ToolCalls become durable with it, in
    /// state `pending`, and the claimed Run continues to the Tool Gateway.
    ToolCallsPending,
    /// A response with no function call and no final answer before the last RunStep (ADR 0091,
    /// ADR 0142): no Agent Decision, and the claimed Run continues to the next RunStep.
    NextRunStep,
    /// A complete response of the last RunStep with no text (ADR 0091, ADR 0111): no Agent
    /// Decision, and the Run completes. The response gets its continuation binding, so the next
    /// Run continues from it.
    NoResult,
    NotSubmitted,
    Rejected {
        condition: RejectionCondition,
        detail: &'a str,
    },
}

/// Records the stream and the Agent Decision of one Create exchange.
pub(crate) async fn persist_create_result(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    result: CreateResult<'_>,
    retained_payload: serde_json::Value,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let (decision_id, hold) = match &result.outcome {
        AgentDecisionOutcome::NoDecision => (None, None),
        AgentDecisionOutcome::Decision {
            advances_continuation,
            ..
        } => (
            Some(Uuid::now_v7().to_string()),
            advances_continuation.then_some("decision"),
        ),
    };
    let mut payload = retained_payload;
    match result.settlement {
        // No response came back, so no stream item is settled.
        CreateSettlement::NotSubmitted | CreateSettlement::Rejected { .. } => {
            crate::model_attempt_items::merge_record_items(&mut payload, result.items);
        }
        CreateSettlement::Response
        | CreateSettlement::FunctionRequested
        | CreateSettlement::ToolCallsPending
        | CreateSettlement::NextRunStep
        | CreateSettlement::NoResult => {
            crate::model_attempt_items::settle_record_items(
                &mut payload,
                result.items,
                result.response_items,
            );
        }
    }
    payload["decision"] = match (&result.outcome, decision_id.as_deref()) {
        (
            AgentDecisionOutcome::Decision {
                kind,
                advances_continuation,
            },
            Some(decision_id),
        ) => encode_decision(kind, decision_id, *advances_continuation),
        _ => serde_json::Value::Null,
    };
    payload["usage"] = encode_usage(result.usage);
    if let Some(cache) = payload.get_mut("cache") {
        cache["observed"] = crate::provider_evidence::encode_cache_use(result.cache_use);
    }
    if let Some(reference) = result.response_reference {
        payload["response_reference"] = serde_json::json!(reference);
    }
    if matches!(
        result.settlement,
        CreateSettlement::Response
            | CreateSettlement::FunctionRequested
            | CreateSettlement::ToolCallsPending
            | CreateSettlement::NextRunStep
            | CreateSettlement::NoResult
    ) {
        let usage_kind = payload["usage"]["kind"]
            .as_str()
            .unwrap_or("unknown")
            .to_owned();
        crate::provider_evidence::settle(&mut payload, &usage_kind, result.response_reference);
    }
    let mut refusal = None;
    match result.settlement {
        CreateSettlement::Response | CreateSettlement::NoResult => {}
        CreateSettlement::FunctionRequested => refusal = function_request_refusal(&payload),
        CreateSettlement::ToolCallsPending | CreateSettlement::NextRunStep => {}
        CreateSettlement::NotSubmitted => {
            payload["submission"] = serde_json::json!("not_submitted")
        }
        CreateSettlement::Rejected { condition, detail } => {
            payload["rejection"] = serde_json::json!(condition.text(detail));
            // The author sees the refusal as one result sentence (ADR 0040).
            let capability = match condition {
                RejectionCondition::InputTooLong => "conversation_too_long",
                RejectionCondition::ContinuationExpired
                | RejectionCondition::ContinuationUnusable
                | RejectionCondition::NoCondition => "destination_refused",
            };
            refusal = Some(serde_json::json!({
                "kind": "execution_refused",
                "capability": capability
            }));
        }
    }
    client
        .execute(
            "UPDATE storyos.model_attempts
                SET decision_id = $4::text::uuid,
                    dispatch_state = $5,
                    payload = $6::text::jsonb
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND attempt_role = 'decision' AND model_attempt_id=$7::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &decision_id,
                &if hold.is_some() {
                    "uncertain"
                } else {
                    "settled"
                },
                &payload.to_string(),
                &result.attempt_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    // The ToolCalls of a durable function request Decision, in the same transaction.
    if let (
        Some(decision_id),
        AgentDecisionOutcome::Decision {
            kind: AgentDecisionKind::ToolRequest { calls },
            ..
        },
    ) = (decision_id.as_deref(), &result.outcome)
    {
        crate::agent_run_tool_call::insert_tool_calls(
            client,
            claim,
            &crate::agent_run_tool_call::ToolCallOwner {
                run_id: &claim.run_id,
                decision_position: &run.decision_position,
                model_attempt_id: result.attempt_id,
                decision_id,
            },
            calls,
        )
        .await?;
    }
    if matches!(result.settlement, CreateSettlement::NextRunStep) {
        return crate::agent_run_finish_rule::open_after_no_answer(
            client,
            claim,
            run,
            result.attempt_id,
            &payload,
        )
        .await;
    }
    if matches!(result.settlement, CreateSettlement::NoResult) {
        crate::agent_run_continuation::bind_produced_continuation(
            client,
            claim,
            result.attempt_id,
            &payload,
            &payload,
        )
        .await?;
    }
    let tool_calls = matches!(result.settlement, CreateSettlement::ToolCallsPending);
    update_run(
        client,
        claim,
        match (&refusal, hold) {
            (Some(_), _) => "refused",
            (None, Some(_)) => "claimed",
            (None, None) if tool_calls => "claimed",
            (None, None) => "completed",
        },
        refusal.as_ref(),
        /*clear_lease*/ hold.is_none() && !tool_calls,
    )
    .await?;
    Ok(match hold {
        Some(kind) => WorkPhase::Hold(kind),
        None if tool_calls => WorkPhase::ToolCalls,
        None => WorkPhase::Done(CompleteAgentRun::Settled),
    })
}

/// The refusal of a Run whose response asks for a function and whose batch did not validate
/// (ADR 0084), from the refusal label of the batch evidence on `attempt_payload`. `None`: the Run
/// completes with no refusal (ADR 0091).
pub(crate) fn function_request_refusal(
    attempt_payload: &serde_json::Value,
) -> Option<serde_json::Value> {
    let label = attempt_payload
        .pointer("/tool_call_batch/refusal")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    storyos_core::function_request_refusal_capability(label).map(|capability| {
        serde_json::json!({
            "kind": "execution_refused",
            "capability": capability
        })
    })
}

/// Opens the Proposal of one selected prose change of the Run.
pub(crate) async fn open_selected_proposal(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    decision_id: &str,
    text: &str,
    produced: Option<&[ProseChangeCandidate]>,
    targets: Vec<crate::admitted_proposal_target::AdmittedTarget>,
) -> Result<ProseOpening, CompleteAgentRunError> {
    if let Some((record, target)) =
        crate::candidate_revision_target::admitted(client, claim, produced).await?
    {
        crate::revise_candidate_generation::apply(
            client,
            claim,
            &record,
            &target,
            produced.unwrap_or_default(),
        )
        .await
    } else {
        crate::open_block_proposal::open_selected_prose_change(
            client,
            claim,
            decision_id,
            text,
            &run.author_message,
            produced,
            targets,
        )
        .await
    }
}

pub(crate) fn encode_decision(
    kind: &AgentDecisionKind,
    decision_id: &str,
    advances_continuation: bool,
) -> serde_json::Value {
    // The stored Decision keeps its `selected` member: each stored Decision is selected.
    match kind {
        AgentDecisionKind::Advisory { text } => serde_json::json!({
            "kind": "advisory",
            "decision_id": decision_id,
            "selected": true,
            "text": text,
            "authoritative": false,
            "advances_continuation": advances_continuation
        }),
        AgentDecisionKind::ToolRequest { calls } => serde_json::json!({
            "kind": "tool_request",
            "decision_id": decision_id,
            "selected": true,
            "call_ids": calls
                .iter()
                .map(storyos_core::RequestedToolCall::call_id)
                .collect::<Vec<_>>(),
            "authoritative": false,
            "advances_continuation": advances_continuation
        }),
    }
}

pub(crate) fn encode_usage(usage: ModelUsage) -> serde_json::Value {
    match usage {
        ModelUsage::Reported {
            input_tokens,
            output_tokens,
        } => serde_json::json!({
            "kind": "reported",
            "input_tokens": input_tokens,
            "output_tokens": output_tokens
        }),
        ModelUsage::Estimated {
            input_tokens,
            output_tokens,
        } => serde_json::json!({
            "kind": "estimated",
            "input_tokens": input_tokens,
            "output_tokens": output_tokens
        }),
        ModelUsage::Unknown => serde_json::json!({ "kind": "unknown" }),
    }
}
