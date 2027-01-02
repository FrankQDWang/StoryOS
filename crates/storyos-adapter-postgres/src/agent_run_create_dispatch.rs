//! Records Create observations and builds the Create request of the active decision.

use storyos_application::{
    CacheUse, ClaimedAgentRun, CompleteAgentRunError, CreatePurpose, CreateRequest, DeclaredTarget,
    DispatchClaim, ModelResponse, ModelUsage, Observation, PriorInput, PriorResponseCalls,
    RejectionCondition, RequestAttempt, RequestContextItem,
};
use storyos_core::{
    AgentDecisionOutcome, FinishRuleOutcome, ResponseDisposition, ResponseFacts, apply_finish_rule,
    response_disposition,
};

use crate::agent_run_observation::{CreateResult, CreateSettlement, persist_create_result};
use crate::agent_run_response_decision::ResponseInputs;
use crate::agent_run_work::{RunPhaseRow, WorkPhase};

pub(crate) async fn record_create(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    dispatch: &DispatchClaim,
    request: &CreateRequest,
    observation: Observation,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let mut retained: serde_json::Value =
        serde_json::from_str(run.attempt_payload.as_deref().unwrap_or("null"))
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let probe = matches!(request.purpose, CreatePurpose::ToolQualification(_));
    let response = match observation {
        Observation::Terminal(response) => response,
        Observation::OutcomeUnknown { response_reference } => {
            return crate::agent_run_recovery::record_unknown_create(
                client,
                claim,
                run,
                dispatch,
                response_reference.as_ref(),
            )
            .await;
        }
        Observation::NotSubmitted => {
            return persist_create_result(
                client,
                claim,
                run,
                no_response(dispatch, CreateSettlement::NotSubmitted),
                retained,
            )
            .await;
        }
        Observation::Rejected { condition, detail } => {
            let reference_condition = match condition {
                RejectionCondition::ContinuationExpired => Some("confirmed_expired"),
                RejectionCondition::ContinuationUnusable => Some("confirmed_unusable"),
                RejectionCondition::InputTooLong | RejectionCondition::NoCondition => None,
            }
            .filter(|_| !probe && request.previous_response_reference.is_some());
            let Some(confirmed) = reference_condition else {
                let detail = detail.as_str();
                let result =
                    no_response(dispatch, CreateSettlement::Rejected { condition, detail });
                return persist_create_result(client, claim, run, result, retained).await;
            };
            let rejection = (confirmed, condition.text(&detail));
            return record_continuation_rejection(client, claim, run, dispatch, request, rejection)
                .await;
        }
    };
    let declared: Vec<_> = request
        .declared_targets
        .iter()
        .map(DeclaredTarget::location)
        .collect();
    // The batch validates against the Exposure that the Step Snapshot of this Attempt pinned.
    let decision = crate::agent_run_response_decision::decide_response(
        client,
        claim,
        ResponseInputs {
            attempt_payload: &retained,
            declared: &declared,
            probe,
        },
        &response,
    )
    .await?;
    if let Some(evidence) = decision.batch_evidence {
        retained["tool_call_batch"] = evidence;
    }
    let outcome = decision.outcome;
    let rule = match probe {
        true => FinishRuleOutcome::Settle(outcome),
        false => apply_finish_rule(
            crate::agent_run_finish_rule::finish_rule_limit(run)?,
            outcome,
            response.state,
            &response.items,
        ),
    };
    let outcome = match rule {
        FinishRuleOutcome::Settle(outcome) => outcome,
        rule @ (FinishRuleOutcome::NextRunStep | FinishRuleOutcome::NoResult) => {
            let settlement = match rule {
                FinishRuleOutcome::NextRunStep => CreateSettlement::NextRunStep,
                _ => CreateSettlement::NoResult,
            };
            let result = CreateResult {
                settlement,
                ..response_result(dispatch, &response)
            };
            return persist_create_result(client, claim, run, result, retained).await;
        }
    };
    // Core decides the disposition of the response (ADR 0084).
    let settlement = match response_disposition(&ResponseFacts {
        probe,
        outcome: &outcome,
        items: &response.items,
    }) {
        ResponseDisposition::FunctionRequested => CreateSettlement::FunctionRequested,
        ResponseDisposition::ToolCallsPending => CreateSettlement::ToolCallsPending,
        ResponseDisposition::Decision | ResponseDisposition::NoDecision => {
            CreateSettlement::Response
        }
    };
    let result = CreateResult {
        outcome,
        settlement,
        ..response_result(dispatch, &response)
    };
    persist_create_result(client, claim, run, result, retained).await
}

fn response_result<'a>(
    dispatch: &'a DispatchClaim,
    response: &'a ModelResponse,
) -> CreateResult<'a> {
    CreateResult {
        attempt_id: &dispatch.model_attempt_id,
        items: &response.items,
        response_items: &response.items,
        outcome: AgentDecisionOutcome::NoDecision,
        usage: response.usage,
        cache_use: response.cache_use,
        response_reference: response.response_reference.as_deref(),
        settlement: CreateSettlement::Response,
    }
}

fn no_response<'a>(
    dispatch: &'a DispatchClaim,
    settlement: CreateSettlement<'a>,
) -> CreateResult<'a> {
    CreateResult {
        attempt_id: &dispatch.model_attempt_id,
        items: &[],
        response_items: &[],
        outcome: AgentDecisionOutcome::NoDecision,
        usage: ModelUsage::Unknown,
        cache_use: CacheUse::Unknown,
        response_reference: None,
        settlement,
    }
}

/// Whether a new Create may continue the prior response, or must rebuild the full Context.
pub(crate) enum PriorContext {
    Continue,
    Rebuild,
    /// The later request of a compaction: the summary replaces the prior response, and the
    /// request starts a new transport.
    Summary,
}

/// Builds the provider-neutral Create request for the active decision. `calls` is the call of
/// each function output of `record` when the caller already loaded them with
/// `agent_run_output_calls::output_calls`; with `None`, the request loads them.
pub(crate) async fn create_request(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    record: &serde_json::Value,
    attempt: RequestAttempt,
    prior_context: PriorContext,
    calls: Option<Vec<storyos_core::CallText>>,
) -> Result<CreateRequest, CompleteAgentRunError> {
    let assembly = storyos_core::decode_assembly_record(record).ok_or_else(|| {
        CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "Invalid retained Context",
        )))
    })?;
    // A background Run has no Chapter, so it declares no Proposal target, and it is no probe.
    let (declared_targets, probe) = match run.kind.reads_chapter_work() {
        true => (
            declared_targets(client, claim, run.chapter()?).await?,
            crate::agent_run_tool_probe::probe_request(client, claim, run).await?,
        ),
        false => (Vec::new(), None),
    };
    let tool_exposure = crate::agent_run_tool_exposure::tool_exposure(client, claim, run).await?;
    // A Tool qualification probe settles after its one response, so the finish rule does not
    // apply to it, and its probe body sends no `tool_choice` (ADR 0049).
    let tool_choice = match &probe {
        Some(_) => storyos_core::ToolChoice::None,
        None => crate::agent_run_finish_rule::tool_choice(run)?,
    };
    let (prior_attempt, previous_response_reference, prior_input) = match &probe {
        Some(probe) => (
            None,
            probe.previous_response_reference.clone(),
            PriorInput::Current,
        ),
        None => {
            previous_response_reference(client, claim, run, prior_context, &tool_exposure.digest())
                .await?
        }
    };
    // The outputs answer the response of the prior Attempt.
    let prior = match (&prior_attempt, &previous_response_reference) {
        (Some(attempt), Some(_)) => Some(
            crate::agent_run_prior_response::PriorResponse::load(client, claim, attempt).await?,
        ),
        (_, None) | (None, _) => None,
    };
    let calls = match calls {
        Some(calls) => calls,
        None => crate::agent_run_output_calls::output_calls(client, claim, &assembly).await?,
    };
    let mut tool_outputs = crate::agent_run_output_calls::tool_outputs(
        &assembly,
        calls,
        prior.as_ref().and_then(|prior| prior.decision_id()),
    );
    if let Some(prior) = &prior {
        tool_outputs.extend(prior.earlier_run_outputs(claim));
    }
    let run_step = crate::agent_run_finish_rule::run_step_place(run)?;
    let (unexecuted_call_ids, prior_response) = match &prior {
        Some(prior) => (
            prior.unexecuted_calls(&tool_outputs)?,
            prior.calls(claim, run_step),
        ),
        None => (Vec::new(), PriorResponseCalls::Other),
    };
    let held_turns = match &prior {
        Some(prior) => prior.held_turns(claim),
        None => storyos_core::HeldTurns::None,
    };
    let input = record_input(record, assembly, &run.author_message, held_turns);
    let purpose = match (probe, run.kind) {
        (Some(probe), _) => CreatePurpose::ToolQualification(probe.request),
        (None, storyos_core::AgentRunKind::MemoryCapture) => {
            CreatePurpose::MemoryCapture(crate::memory_capture::input_kind(client, claim).await?)
        }
        (None, kind) => CreatePurpose::of_run(kind, /*capture_input*/ None)
            .ok_or_else(|| crate::agent_run_tool_authority::damaged("The purpose of the Run"))?,
    };
    Ok(CreateRequest {
        attempt,
        purpose,
        route: crate::model_registration::request_route(client, claim).await?,
        author_message: run.author_message.clone(),
        chapter_id: run.chapter_id.clone().unwrap_or_default(),
        passage_resolution: input.passage_resolution,
        passage_input: input.passage_input,
        context: input.context,
        earlier_author_messages: input.earlier_author_messages,
        earlier_turns: input.earlier_turns,
        declared_targets,
        selection_references: input.selection_references,
        previous_response_reference,
        prior_input,
        prior_response,
        tool_exposure,
        tool_choice,
        run_step,
        successor_of: None,
        tool_outputs,
        unexecuted_call_ids,
        changed_chapters: input.changed_chapters,
    }
    .with_sent_input())
}

/// The parts of the request input that the decision record of the active RunStep gives.
pub(crate) struct RecordInput {
    pub passage_resolution: Option<storyos_core::OrdinaryPassageResolution>,
    pub passage_input: Option<serde_json::Value>,
    pub context: Vec<RequestContextItem>,
    pub earlier_author_messages: Vec<String>,
    pub earlier_turns: Option<storyos_core::EarlierTurns>,
    pub selection_references: Vec<storyos_core::AdmittedSelection>,
    pub changed_chapters: Vec<i64>,
}

pub(crate) fn record_input(
    record: &serde_json::Value,
    assembly: storyos_core::CurrentPassageAssemblyRecord,
    author_message: &str,
    held_turns: storyos_core::HeldTurns<'_>,
) -> RecordInput {
    // A function output goes with its call, never in the user message (ADR 0089).
    let (earlier, current): (Vec<_>, Vec<_>) = assembly
        .selected
        .iter()
        .filter(|item| {
            !storyos_core::is_function_output(&assembly, item)
                && !storyos_core::is_earlier_turn(&assembly, item)
        })
        .partition(|item| storyos_core::is_earlier_author_message(&assembly, item));
    RecordInput {
        passage_resolution: assembly.operation_requirement.ordinary_resolution,
        passage_input: crate::passage_collection::passage_input(record, author_message),
        context: current
            .into_iter()
            .map(|item| RequestContextItem {
                source_class: item.source_class,
                content: item.content.clone(),
                full_input_only: storyos_core::is_conversation_skill(&assembly, item),
            })
            .collect(),
        earlier_author_messages: earlier
            .into_iter()
            .map(|item| item.content.clone())
            .collect(),
        earlier_turns: storyos_core::earlier_turns_of(&assembly, held_turns),
        changed_chapters: storyos_core::changed_chapters_of(&assembly, held_turns).to_vec(),
        selection_references: assembly
            .operation_requirement
            .selection_references
            .unwrap_or_default(),
    }
}

/// The admitted Proposal targets of the Chapter of `run`. A background Run has no Chapter, so
/// its requests declare no target (ADR 0094).
pub(crate) async fn run_declared_targets(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<Vec<DeclaredTarget>, CompleteAgentRunError> {
    match run.kind.reads_chapter_work() {
        true => declared_targets(client, claim, run.chapter()?).await,
        false => Ok(Vec::new()),
    }
}

/// The admitted Proposal targets that a request of the active decision declares.
pub(crate) async fn declared_targets(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    chapter_id: &str,
) -> Result<Vec<DeclaredTarget>, CompleteAgentRunError> {
    use crate::admitted_proposal_target::{active_record, load_admitted_targets};
    let Some(record) = active_record(client, claim).await? else {
        return Ok(Vec::new());
    };
    let mut declared: Vec<DeclaredTarget> =
        load_admitted_targets(client, claim, chapter_id, &record)
            .await?
            .into_iter()
            .map(|target| DeclaredTarget {
                chapter_id: target.chapter_id,
                block_id: target.block_id,
                base_revision_id: target.revision_id,
                collection: target.collection,
                kind: storyos_core::DeclaredTargetKind::ChapterBlock,
                block_text: target.block_text,
            })
            .collect();
    crate::open_candidates::declare(&record, &mut declared);
    crate::joinable_blocks::mark(client, claim, &record, &mut declared).await?;
    Ok(declared)
}

/// The Model Attempt whose response an incremental request continues, its destination reference, and
/// whether that response read the current input. A claimed Attempt sends its own request again.
async fn previous_response_reference(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    prior_context: PriorContext,
    tool_exposure_digest: &str,
) -> Result<(Option<String>, Option<String>, PriorInput), CompleteAgentRunError> {
    let (prior_attempt, prior_input) = match (&run.attempt_payload, prior_context) {
        (Some(payload), _) => {
            let payload: serde_json::Value = serde_json::from_str(payload)
                .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
            let binding = (payload.pointer("/wire/prior_continuation_binding_id"))
                .and_then(serde_json::Value::as_str);
            (
                match binding {
                    Some(binding) => attempt_of_binding(client, claim, binding).await?,
                    None => None,
                },
                crate::agent_run_continuation::parse_wire(&payload)
                    .map_or(PriorInput::Current, |wire| wire.prior_input),
            )
        }
        (None, PriorContext::Rebuild | PriorContext::Summary) => (None, PriorInput::Current),
        (None, PriorContext::Continue) => {
            match crate::update_project_assistance::read_assistance_record(
                client,
                &claim.project_scope,
            )
            .await
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?
            {
                Some(assistance) => {
                    let wire = crate::agent_run_continuation::decide_continuation(
                        client,
                        claim,
                        run.conversation_id.as_deref(),
                        &run.author_message,
                        &assistance,
                        tool_exposure_digest,
                    )
                    .await?;
                    (wire.prior_attempt_id, wire.prior_input)
                }
                None => (None, PriorInput::Current),
            }
        }
    };
    let reference = match &prior_attempt {
        Some(attempt) => response_reference(client, claim, attempt).await?,
        None => None,
    };
    Ok((prior_attempt, reference, prior_input))
}

/// The Model Attempt of the response `binding` that the stored request of the claimed Run continues.
async fn attempt_of_binding(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    binding: &str,
) -> Result<Option<String>, CompleteAgentRunError> {
    Ok(client
        .query_opt(
            concat!(
                "SELECT attempt.model_attempt_id::text FROM storyos.agent_runs AS run ",
                crate::agent_run_continued_reads::conversation_attempts!("run", "attempt"),
                " WHERE (run.owner_user_id, run.project_id, run.run_id) =
                        ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                    AND attempt.continuation_binding_id = $4::text::uuid"
            ),
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &binding,
            ],
        )
        .await
        .map_err(crate::agent_run_work::complete_unavailable)?
        .map(|row| row.get(/*idx*/ 0)))
}

/// The destination reference that the Model Attempt `attempt_id` produced.
pub(crate) async fn response_reference(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    attempt_id: &str,
) -> Result<Option<String>, CompleteAgentRunError> {
    Ok(client
        .query_opt(
            "SELECT payload->>'response_reference' FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &attempt_id,
            ],
        )
        .await
        .map_err(crate::agent_run_work::complete_unavailable)?
        .and_then(|row| row.get(0)))
}

/// A destination rejection confirms the prior reference condition. The rejected Create keeps its
/// own Destination Attempt and Outbound Disclosure Event, and the decision is rebuilt in this Run.
async fn record_continuation_rejection(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    dispatch: &DispatchClaim,
    request: &CreateRequest,
    (reference_condition, rejection): (&str, String),
) -> Result<WorkPhase, CompleteAgentRunError> {
    client
        .execute(
            "WITH confirmed AS (
               UPDATE storyos.model_attempts
                  SET payload = jsonb_set(payload, '{produced_binding,reference_condition}',
                                          to_jsonb($5::text))
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  AND payload->>'response_reference' = $4
                  AND payload ? 'produced_binding'
            RETURNING model_attempt_id),
             rejected AS (
               UPDATE storyos.model_attempts
                  SET attempt_role = 'rejected_create',
                      dispatch_state = 'settled',
                      payload = payload || jsonb_build_object('rejection', $6::text)
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  AND model_attempt_id = $3::text::uuid AND attempt_role = 'decision'
            RETURNING run_id)
             UPDATE storyos.context_assembly_manifests
                SET destination_context_manifest_id = NULL,
                    outbound_disclosure_manifest_id = NULL
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id IN (SELECT run_id FROM rejected)
                AND context_assembly_manifest_id = $7::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &dispatch.model_attempt_id,
                &request.previous_response_reference,
                &reference_condition,
                &rejection,
                &run.assembly_manifest_id,
            ],
        )
        .await
        .map_err(crate::agent_run_work::complete_unavailable)?;
    Ok(WorkPhase::Hold("rejection"))
}

#[cfg(test)]
#[path = "agent_run_create_dispatch_tests.rs"]
mod tests;
