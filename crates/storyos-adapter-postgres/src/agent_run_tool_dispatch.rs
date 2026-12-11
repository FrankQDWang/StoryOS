//! The Tool Gateway store (ADR 0084). Each operation is one serializable transaction
//! that checks the Run Lease fence first. The dispatch claim checks the current authority again
//! and commits the Admission Decision, the Wire Payload Projection, the Destination Attempt, the
//! Outbound Disclosure Event in OutcomeUnknown, and the request reservation before I/O. A ToolCall
//! that a crash left `dispatched` settles `unknown` with its restart fence and is not sent again
//! (ADR 0086).

use serde_json::{Value, json};
use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, CredentialReference, EmbeddingResult,
    PreDispatchRefusal, QuestionSearch, SubrunWork, ToolCallRequest, ToolDispatchClaim,
    ToolDispatchRecord, ToolDispatchStore, ToolWork, WirePayloadProjection,
};
use storyos_core::{ToolCallState, ToolObservation};
use uuid::Uuid;

use super::PostgresProjectReader;
use crate::agent_run_tool_authority::{
    Resolution, ToolCallRow, locked, next_unresolved, quarantine, read_authority, refuse, resolve,
};
use crate::agent_run_tool_context::{ToolContext, commit_tool_context, committed_tool_context};
use crate::agent_run_tool_recovery::{ToolCallFence, record_late, settle_interrupted};
use crate::agent_run_work::{WorkPhase, complete_unavailable, load_run_phase};

impl ToolDispatchStore for PostgresProjectReader {
    #[tracing::instrument(skip_all, level = "debug")]
    async fn next_tool_call(
        &self,
        claim: &ClaimedAgentRun,
    ) -> Result<Option<ToolWork>, CompleteAgentRunError> {
        self.in_tool_transaction(claim, async |client| {
            let run = load_run_phase(client, claim).await?;
            if run.settled() {
                return Ok(None);
            }
            let limit = crate::agent_run_finish_rule::run_step_limit(&run)?;
            while let Some(row) = next_unresolved(client, claim).await? {
                if row.state == ToolCallState::Dispatched {
                    let fence = ToolCallFence::Restart {
                        fence_token: claim.fence_token,
                    };
                    settle_interrupted(client, claim, &row, fence).await?;
                    continue;
                }
                // In the last RunStep, the Host executes only the call that the kind of the Run
                // allows there (ADR 0091, ADR 0094).
                let operation =
                    storyos_core::tool_spec(&row.spec_revision).map(|spec| spec.operation);
                if operation.is_some_and(|operation| !run.kind.executes_call(limit, operation)) {
                    refuse(
                        client,
                        claim,
                        &row,
                        ToolCallState::Refused,
                        "run_step_limit",
                    )
                    .await?;
                    continue;
                }
                if let Some(spec) =
                    storyos_core::host_tool(&row.registration_revision, &row.spec_revision)
                {
                    // A `start_subrun` call settles only after its Subrun ended.
                    if spec.operation == storyos_core::ToolOperation::StartSubrun {
                        match crate::subrun::begin(client, claim, &row).await? {
                            Some(work) => return Ok(Some(ToolWork::Subrun(work))),
                            None => continue,
                        }
                    }
                    // A `hybrid_search_manuscript` call needs the vector of its question.
                    if let Some(search) = crate::agent_run_hybrid_search::question_search(
                        client,
                        &row,
                        spec,
                        self.embedding_registration,
                    )
                    .await?
                    {
                        return Ok(Some(ToolWork::QuestionSearch(search)));
                    }
                    crate::agent_run_host_tool::execute(client, claim, &row, spec).await?;
                    // The settled output call of a background Run completed its Run (ADR 0094,
                    // ADR 0101). Each other unresolved ToolCall of the Run gets its result in the
                    // same transaction (#1814).
                    if matches!(
                        spec.operation,
                        storyos_core::ToolOperation::RecordMemoryObservations
                            | storyos_core::ToolOperation::ApplyMemoryOperations
                            | storyos_core::ToolOperation::RecordCharacterIntent
                    ) && load_run_phase(client, claim).await?.settled()
                    {
                        settle_after_completion(client, claim).await?;
                        return Ok(None);
                    }
                    continue;
                }
                let plan = row.plan()?;
                let authority = read_authority(client, claim, &row).await?;
                if let Err(refusal) = authority.admit(&row, &plan) {
                    refuse(client, claim, &row, refusal.state(), refusal.code()).await?;
                    continue;
                }
                // Gates one to six commit with this transaction, before the preparation and
                // before the dispatch claim.
                let endpoint = authority.endpoint.clone().unwrap_or_default();
                let manifest = commit_tool_context(
                    client,
                    claim,
                    ToolContext {
                        row: &row,
                        plan: &plan,
                        endpoint: &endpoint,
                        authority: &authority.evidence,
                    },
                )
                .await?;
                return Ok(Some(ToolWork::Dispatch(ToolCallRequest {
                    tool_call_id: row.tool_call_id,
                    registration: plan.registration,
                    tool: plan.tool,
                    server_arguments: plan.server_arguments,
                    endpoint,
                    credential_reference: authority.credential_reference.map(CredentialReference),
                    context_assembly_manifest_id: manifest,
                })));
            }
            Ok(None)
        })
        .await
    }

    async fn record_question_search(
        &self,
        claim: &ClaimedAgentRun,
        search: &QuestionSearch,
        result: EmbeddingResult,
    ) -> Result<(), CompleteAgentRunError> {
        self.in_tool_transaction(claim, async |client| {
            if load_run_phase(client, claim).await?.settled() {
                return Ok(());
            }
            crate::agent_run_hybrid_search::record(client, claim, search, result).await
        })
        .await
    }

    async fn take_subrun(
        &self,
        claim: &ClaimedAgentRun,
        work: &SubrunWork,
    ) -> Result<Option<ClaimedAgentRun>, CompleteAgentRunError> {
        let lease_seconds = self.agent_run_lease_seconds()?;
        self.in_tool_transaction(claim, async |client| {
            if load_run_phase(client, claim).await?.settled() {
                return Ok(None);
            }
            crate::subrun::take(client, claim, work, lease_seconds).await
        })
        .await
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn commit_tool_dispatch_claim(
        &self,
        claim: &ClaimedAgentRun,
        request: &ToolCallRequest,
        projection: &WirePayloadProjection,
    ) -> Result<Option<ToolDispatchClaim>, CompleteAgentRunError> {
        self.in_tool_transaction(claim, async |client| {
            let run = load_run_phase(client, claim).await?;
            let Some(row) =
                locked(client, claim, &request.tool_call_id, ToolCallState::Pending).await?
            else {
                return Ok(None);
            };
            if run.settled() {
                return Ok(None);
            }
            let plan = row.plan()?;
            let authority = read_authority(client, claim, &row).await?;
            if let Err(refusal) = authority.admit(&row, &plan) {
                refuse(client, claim, &row, refusal.state(), refusal.code()).await?;
                return Ok(None);
            }
            // The authority or the endpoint changed after the preparation: prepare again.
            if authority.endpoint.as_deref() != Some(request.endpoint.as_str())
                || authority.credential_reference.as_deref()
                    != request
                        .credential_reference
                        .as_ref()
                        .map(|reference| reference.0.as_str())
            {
                return Ok(None);
            }
            // The claim refers to the committed manifest of this preparation. A manifest of
            // other authority evidence means that the authority changed: prepare again.
            let Some(manifests) = committed_tool_context(
                client,
                claim,
                &row,
                &request.context_assembly_manifest_id,
                &authority.evidence,
            )
            .await?
            else {
                return Ok(None);
            };
            let destination_attempt_id = Uuid::now_v7().to_string();
            let attempt = json!({
                "context_assembly": manifests.record(),
                "admission_decision": {
                    "decision": "admitted",
                    "grant_id": authority.grant_id,
                    "grant_scope": storyos_core::GrantScope::ResearchToolV1.as_str(),
                    "authority": authority.evidence,
                    "effect_request": plan.effect.record(),
                },
                "wire_payload_projection": {
                    "execution_profile": projection.execution_profile,
                    "mapping_revision": projection.mapping_revision,
                    "digest": projection.digest,
                    "serialized_payload": projection.serialized_payload,
                },
                "destination_attempt": {
                    "endpoint": request.endpoint,
                    "settlement": Value::Null,
                },
                "outbound_disclosure_event": {
                    "event_id": Uuid::now_v7().to_string(),
                    "source_class": plan.effect.outbound_disclosure.source_class(),
                    "state": "outcome_unknown",
                },
                "reservation": storyos_core::claimed_tool_reservation(),
            });
            client
                .execute(
                    "UPDATE storyos.tool_calls
                        SET state = 'dispatched', destination_attempt_id = $4::text::uuid,
                            attempt = $5::text::jsonb
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND tool_call_id = $3::text::uuid AND state = 'pending'",
                    &[
                        &claim.project_scope.owner_user_id.as_ref(),
                        &claim.project_scope.project_id.as_ref(),
                        &row.tool_call_id,
                        &destination_attempt_id,
                        &attempt.to_string(),
                    ],
                )
                .await
                .map_err(complete_unavailable)?;
            Ok(Some(ToolDispatchClaim {
                destination_attempt_id,
            }))
        })
        .await
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn record_tool_call(
        &self,
        claim: &ClaimedAgentRun,
        record: ToolDispatchRecord<'_>,
    ) -> Result<(), CompleteAgentRunError> {
        self.in_tool_transaction(claim, async |client| {
            let fenced = match load_run_phase(client, claim).await {
                Ok(_) => false,
                Err(CompleteAgentRunError::StaleFence) => true,
                Err(error) => return Err(error),
            };
            match record {
                ToolDispatchRecord::Refusal { .. } if fenced => {
                    Err(CompleteAgentRunError::StaleFence)
                }
                ToolDispatchRecord::Exchange {
                    claim: dispatch,
                    request,
                    observation,
                } if fenced => record_late(client, claim, request, dispatch, &observation).await,
                ToolDispatchRecord::Refusal { request, refusal } => {
                    let Some(row) =
                        locked(client, claim, &request.tool_call_id, ToolCallState::Pending)
                            .await?
                    else {
                        return Ok(());
                    };
                    let code = match refusal {
                        PreDispatchRefusal::CredentialUnavailable => {
                            "destination_credential_unavailable"
                        }
                        PreDispatchRefusal::UnsupportedRequest => "destination_request_unsupported",
                    };
                    refuse(client, claim, &row, ToolCallState::Refused, code).await
                }
                ToolDispatchRecord::Exchange {
                    claim: dispatch,
                    request,
                    observation,
                } => {
                    let Some(row) = locked(
                        client,
                        claim,
                        &request.tool_call_id,
                        ToolCallState::Dispatched,
                    )
                    .await?
                    .filter(|row| {
                        row.destination_attempt_id.as_deref()
                            == Some(dispatch.destination_attempt_id.as_str())
                    }) else {
                        return Ok(());
                    };
                    record_exchange(client, claim, &row, request, &observation).await
                }
            }
        })
        .await
    }
}

/// The work phase of a Run whose durable Decision requested ToolCalls: the Tool Gateway while a
/// ToolCall is unresolved, and then the continuation RunStep with the results.
pub(crate) async fn advance(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &crate::agent_run_work::RunPhaseRow,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let unresolved = crate::agent_run_tool_call::pending_tool_call_exists(client, claim).await?;
    match storyos_core::function_request_step(
        /*requests_function*/ true, /*supplies_tool_call*/ true, unresolved,
    ) {
        storyos_core::FunctionRequestStep::ToolGateway => Ok(WorkPhase::ToolCalls),
        storyos_core::FunctionRequestStep::Continue => {
            crate::agent_run_tool_result::open_continuation(client, claim, run).await
        }
        storyos_core::FunctionRequestStep::Refuse | storyos_core::FunctionRequestStep::Complete => {
            crate::agent_run_work::complete(client, claim).await
        }
    }
}

impl PostgresProjectReader {
    /// Runs `body` in one serializable transaction, and commits only when it succeeds.
    async fn in_tool_transaction<T>(
        &self,
        claim: &ClaimedAgentRun,
        body: impl AsyncFnOnce(&crate::statement_cache::Client) -> Result<T, CompleteAgentRunError>,
    ) -> Result<T, CompleteAgentRunError> {
        let transaction = self
            .begin_serializable_project_command_transaction(&claim.project_scope)
            .await
            .map_err(complete_unavailable)?;
        match body(&transaction.client).await {
            Ok(value) => {
                transaction.commit().await.map_err(complete_unavailable)?;
                Ok(value)
            }
            Err(error) => {
                let _rollback = transaction.rollback().await;
                Err(error)
            }
        }
    }
}

/// Refuses each unresolved ToolCall of the completed Run with `run_completed`. Each one is
/// `pending`: a Host ToolCall goes after the other ToolCalls of its response, so the output call
/// ran after each of them had settled. No request sends these results, because the Run is
/// complete.
async fn settle_after_completion(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<(), CompleteAgentRunError> {
    while let Some(row) = next_unresolved(client, claim).await? {
        refuse(client, claim, &row, ToolCallState::Refused, "run_completed").await?;
    }
    Ok(())
}

async fn record_exchange(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    request: &ToolCallRequest,
    observation: &ToolObservation,
) -> Result<(), CompleteAgentRunError> {
    let settlement = storyos_core::settle_tool_call(request.tool.spec, observation);
    if let ToolObservation::Drift(differences) = observation {
        quarantine(client, claim, row, differences).await?;
    }
    let mut attempt = settled_attempt(
        row,
        settlement.attempt.as_str(),
        settlement.outcome.record(),
    );
    if let Some(class) =
        storyos_core::tool_call_class(settlement.state, Some(settlement.attempt), None)
    {
        attempt["reservation"] = class.reservation();
    }
    resolve(
        client,
        claim,
        row,
        Resolution {
            state: settlement.state,
            refusal: settlement.refusal,
            attempt: Some(&attempt),
            outcome: Some(settlement.outcome.record()),
            result: settlement.result.as_ref(),
        },
    )
    .await?;
    // The result that the settlement validated is captured once, in the same transaction.
    let capture = storyos_core::capture_research_sources(
        request.tool.result_format,
        &row.plan()?.intake,
        &settlement,
    );
    crate::research_source::capture(client, claim, &row.tool_call_id, &capture).await
}

/// The claimed attempt record with its settlement. The Outbound Disclosure Event stays as the
/// claim recorded it (`outcome_unknown`); a separate confirmation records what the exchange proved.
pub(crate) fn settled_attempt(row: &ToolCallRow, settlement: &str, outcome: Value) -> Value {
    let mut attempt = row.attempt.clone().unwrap_or_else(|| json!({}));
    attempt["destination_attempt"]["settlement"] = json!(settlement);
    attempt["disclosure_confirmation"] = json!({
        "event_id": attempt["outbound_disclosure_event"]["event_id"].clone(),
        "state": outcome["outbound_disclosure"].clone(),
    });
    attempt
}

#[cfg(test)]
#[path = "agent_run_tool_dispatch_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "agent_run_tool_dispatch_completion_tests.rs"]
mod completion_tests;
