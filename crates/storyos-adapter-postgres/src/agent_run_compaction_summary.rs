//! The summary request of an active compaction through the Model Gateway (ADR 0039).

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, CreatePurpose, CreateRequest, DestinationRequest,
    DispatchClaim, ModelUsage, Observation, RequestAttempt, ToolOutput, ToolOutputOrigin,
    WirePayloadProjection,
};
use storyos_core::{
    AssistanceAvailability, SummaryObservation, compaction_assembly_record, encode_assembly_record,
    model_registration, stage_compaction, summary_text,
};
use uuid::Uuid;

use super::{complete_unavailable, load_chain_source, unavailable, write};
use crate::agent_run_attempt::{AttemptRole, NewModelAttempt, insert_model_attempt};
use crate::agent_run_work::{RunPhaseRow, WorkPhase, route_facts};
use crate::update_project_assistance::read_assistance_record;

/// The summary Attempt of the claimed AgentRun, the prior response reference that it sent, and
/// the prior Model Attempt of that reference.
pub(crate) struct SummaryAttempt {
    pub model_attempt_id: String,
    pub prior_reference: Option<String>,
    pub prior_model_attempt_id: Option<String>,
}

/// The summary Attempt of the RunStep at `decision_position` of the claimed AgentRun.
pub(crate) async fn load_summary_attempt(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    decision_position: &str,
) -> Result<Option<SummaryAttempt>, CompleteAgentRunError> {
    let row = client
        .query_opt(
            "SELECT model_attempt_id::text, payload->'wire'->>'prior_response_reference',
                    payload->'wire'->>'prior_model_attempt_id'
               FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND attempt_role = 'compaction'
                AND decision_position = $4::text::numeric",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &decision_position,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(row.map(|row| SummaryAttempt {
        model_attempt_id: row.get(/*idx*/ 0),
        prior_reference: row.get(/*idx*/ 1),
        prior_model_attempt_id: row.get(/*idx*/ 2),
    }))
}

/// The response chain that the ordinary decision request continues: the prior decision Attempt
/// of the Conversation and its response reference.
pub(crate) struct PriorChain {
    pub model_attempt_id: String,
    /// The Run of the prior response.
    pub run_id: String,
    pub reference: String,
    /// The reported input and output tokens of the prior response, or `None` when unreported.
    pub reported_tokens: Option<u64>,
    /// The Decision of the prior response, whose calls the request answers.
    pub decision_id: Option<String>,
    /// Whether the prior response read the current input of the request.
    pub prior_input: storyos_application::PriorInput,
    /// What the prior response called, for the RunStep of the request.
    pub prior_response: storyos_application::PriorResponseCalls,
    /// The output of each call of the response with the `finish` call of an earlier Run, as
    /// `PriorResponse::earlier_run_outputs` gives it.
    pub earlier_run_outputs: Vec<String>,
    /// The output of each call of the prior response that the Host did not execute, as
    /// `PriorResponse::unexecuted_call_outputs` gives it.
    pub unexecuted_call_outputs: Vec<String>,
}

/// The prior binding that the current continuation decision selects, or `None` when the decision
/// request continues no prior response. Then nothing is to be compacted. A prior binding with no
/// response reference continues nothing: the request sends its full input (ADR 0102).
pub(crate) async fn prior_chain(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<Option<PriorChain>, CompleteAgentRunError> {
    let Some(assistance) = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?
    else {
        return Ok(None);
    };
    let exposure = crate::agent_run_tool_exposure::tool_exposure(client, claim, run).await?;
    let continuation = crate::agent_run_continuation::decide_continuation(
        client,
        claim,
        Some(run.conversation()?),
        &run.author_message,
        &assistance,
        &exposure.digest(),
    )
    .await?;
    let Some(binding) = continuation.prior_binding_id else {
        return Ok(None);
    };
    let row = client
        .query_opt(
            "SELECT model_attempt_id::text, payload->>'response_reference',
                    CASE WHEN payload->'usage'->>'kind' = 'reported'
                         THEN ((payload->'usage'->>'input_tokens')::bigint
                               + (payload->'usage'->>'output_tokens')::bigint)::text END,
                    decision_id::text, run_id::text
               FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND continuation_binding_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &binding,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let Some(reference) = row.get::<_, Option<String>>(/*idx*/ 1) else {
        return Ok(None);
    };
    let prior = crate::agent_run_prior_response::PriorResponse::load(
        client,
        claim,
        crate::agent_run_prior_response::PriorKey::Binding(&binding),
    )
    .await?;
    let prior_response = prior.calls(claim, crate::agent_run_finish_rule::run_step_place(run)?);
    let earlier_run_outputs = (prior.earlier_run_outputs(claim).into_iter())
        .map(|output| output.output)
        .collect();
    let unexecuted_call_outputs =
        prior.unexecuted_call_outputs(crate::agent_run_finish_rule::run_step_place(run)?);
    Ok(Some(PriorChain {
        model_attempt_id: row.get(/*idx*/ 0),
        run_id: row.get(/*idx*/ 4),
        reference,
        reported_tokens: row
            .get::<_, Option<String>>(/*idx*/ 2)
            .and_then(|tokens| tokens.parse().ok()),
        decision_id: row.get(/*idx*/ 3),
        prior_input: continuation.prior_input,
        prior_response,
        earlier_run_outputs,
        unexecuted_call_outputs,
    }))
}

/// The summary request: no project content, and the response reference of the prior chain. The
/// outputs of the calls of the prior response go first, because each native function call needs
/// its output (ADR 0085, ADR 0091).
pub(crate) async fn summary_request(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    attempt: RequestAttempt,
    previous_response_reference: Option<String>,
    prior_model_attempt_id: Option<&str>,
) -> Result<DestinationRequest, CompleteAgentRunError> {
    let prior = previous_response_reference
        .as_ref()
        .and(prior_model_attempt_id);
    let (tool_outputs, unexecuted_call_ids) =
        waiting_outputs(client, claim, run.disclosure_request.as_ref(), prior).await?;
    Ok(DestinationRequest::Create(CreateRequest {
        attempt,
        purpose: CreatePurpose::CompactionSummary,
        route: crate::model_registration::request_route(client, claim).await?,
        author_message: run.author_message.clone(),
        chapter_id: run.chapter()?.to_owned(),
        passage_resolution: None,
        passage_input: None,
        context: Vec::new(),
        earlier_author_messages: Vec::new(),
        earlier_turns: None,
        declared_targets: Vec::new(),
        selection_references: Vec::new(),
        previous_response_reference,
        prior_input: storyos_application::PriorInput::Current,
        // The summary body sends its own instruction message after the outputs.
        prior_response: storyos_application::PriorResponseCalls::Other,
        tool_exposure: storyos_core::ToolExposure::empty(),
        tool_choice: storyos_core::ToolChoice::None,
        run_step: crate::agent_run_finish_rule::run_step_place(run)?,
        successor_of: None,
        tool_outputs,
        unexecuted_call_ids,
        changed_chapters: Vec::new(),
        later_text: false,
    }))
}

/// The outputs of the calls of the response of the prior Model Attempt `prior`, which wait for
/// the next request, and the calls of that response that the Host did not execute.
async fn waiting_outputs(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    decision: Option<&storyos_core::CurrentPassageAssemblyRecord>,
    prior: Option<&str>,
) -> Result<(Vec<ToolOutput>, Vec<String>), CompleteAgentRunError> {
    let Some(prior) = prior else {
        return Ok((Vec::new(), Vec::new()));
    };
    let prior = crate::agent_run_prior_response::PriorResponse::load(
        client,
        claim,
        crate::agent_run_prior_response::PriorKey::Attempt(prior),
    )
    .await?;
    let mut outputs = match decision {
        Some(decision) => crate::agent_run_output_calls::tool_outputs(
            decision,
            crate::agent_run_output_calls::output_calls(client, claim, decision).await?,
            prior.decision_id(),
        ),
        None => Vec::new(),
    };
    outputs.retain(|output| output.origin == ToolOutputOrigin::PriorResponse);
    outputs.extend(prior.earlier_run_outputs(claim));
    let unexecuted = prior.unexecuted_calls(&outputs)?;
    Ok((outputs, unexecuted))
}

/// The outputs that the summary request of the current prior chain sends.
async fn chain_outputs(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    decision: &storyos_core::CurrentPassageAssemblyRecord,
) -> Result<Vec<ToolOutput>, CompleteAgentRunError> {
    let prior = prior_chain(client, claim, run)
        .await?
        .map(|chain| chain.model_attempt_id);
    let (outputs, _) = waiting_outputs(client, claim, Some(decision), prior.as_deref()).await?;
    Ok(outputs)
}

/// The Context Assembly of a summary request that sends `outputs`.
fn summary_record(
    decision: &storyos_core::CurrentPassageAssemblyRecord,
    outputs: &[ToolOutput],
) -> storyos_core::CurrentPassageAssemblyRecord {
    let call_ids: Vec<&str> = outputs
        .iter()
        .map(|output| output.call_id.as_str())
        .collect();
    compaction_assembly_record(decision, &call_ids)
}

/// Commits the dispatch claim of the summary request: its Context Assembly, manifests, and Model
/// Attempt. `None` means that the work changed: the current admission refuses the request, or the
/// prior chain is not the chain of the prepared request.
pub(crate) async fn commit_claim(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    request: &CreateRequest,
    projection: &WirePayloadProjection,
) -> Result<Option<DispatchClaim>, CompleteAgentRunError> {
    if run.settled()
        || run.attempt_id.is_some()
        || load_summary_attempt(client, claim, &run.decision_position)
            .await?
            .is_some()
    {
        return Ok(None);
    }
    let Some(chain) = prior_chain(client, claim, run)
        .await?
        .filter(|chain| request.previous_response_reference.as_ref() == Some(&chain.reference))
    else {
        return Ok(None);
    };
    let decision_record = run
        .disclosure_request
        .as_ref()
        .ok_or_else(|| unavailable("Compaction requires the decision Context Assembly"))?;
    let record = summary_record(decision_record, &request.tool_outputs);
    let assistance = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    // The next phase decides a refusal durably, so a refusal here only means changed work.
    if admit(run, assistance.as_ref(), &record).is_err() {
        return Ok(None);
    }
    let [destination_manifest_id, outbound_manifest_id] =
        [(); 2].map(|()| Uuid::now_v7().to_string());
    // The Context Assembly Manifest committed in the next work phase (ADR 0039). The claim adds
    // the destination and disclosure manifests and the grant that admitted it.
    let Some(manifest) = client
        .query_opt(
            "UPDATE storyos.context_assembly_manifests
                SET destination_context_manifest_id = $4::text::uuid,
                    outbound_disclosure_manifest_id = $5::text::uuid,
                    disclosure_grant_id = $6::text::uuid, disclosure_grant_scope = $7
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND manifest_role = 'compaction'
                AND decision_position = $8::text::numeric
                AND destination_context_manifest_id IS NULL
          RETURNING context_assembly_manifest_id::text",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &destination_manifest_id,
                &outbound_manifest_id,
                &run.grant_id,
                &run.grant_scope,
                &run.decision_position,
            ],
        )
        .await
        .map_err(complete_unavailable)?
    else {
        return Ok(None);
    };
    let manifest_id: String = manifest.get(/*idx*/ 0);
    let model_attempt_id = Uuid::now_v7().to_string();
    let mut payload = serde_json::json!({
        "execution_profile": {
            "profile_revision": projection.execution_profile,
            "mapping_revision": projection.mapping_revision,
            "network_io": assistance.as_ref().map(|record| record.destination)
                != Some(storyos_core::DestinationKind::HostFake),
            "provider_bound": "unknown"
        },
        "purpose": "compaction_summary",
        "assembly_manifest_id": manifest_id,
        "wire": {
            "digest": projection.digest,
            "prior_response_reference": chain.reference,
            "prior_model_attempt_id": chain.model_attempt_id
        },
        "items": [],
        "usage": { "kind": "unknown" },
        "disclosure_grant": { "grant_id": run.grant_id, "grant_scope": run.grant_scope }
    });
    if let Some(bytes) = &projection.serialized_payload {
        payload["wire"]["serialized_payload"] = serde_json::json!(bytes);
    }
    if let Some(setting) = projection.cache_setting {
        payload["cache"] = crate::provider_evidence::encode_cache_setting(setting);
    }
    let [destination_attempt_id, outbound_disclosure_event_id] =
        [(); 2].map(|()| Uuid::now_v7().to_string());
    let [wire_payload_projection_id, model_invocation_id] =
        [(); 2].map(|()| Uuid::now_v7().to_string());
    insert_model_attempt(
        client,
        &NewModelAttempt {
            claim,
            model_attempt_id: &model_attempt_id,
            destination_attempt_id: &destination_attempt_id,
            outbound_disclosure_event_id: &outbound_disclosure_event_id,
            destination_context_manifest_id: &destination_manifest_id,
            outbound_disclosure_manifest_id: &outbound_manifest_id,
            wire_payload_projection_id: &wire_payload_projection_id,
            model_invocation_id: &model_invocation_id,
            conversation_id: run.conversation_id.as_deref(),
            payload: &payload,
            role: AttemptRole::Compaction,
            decision_position: &run.decision_position,
        },
    )
    .await
    .map_err(complete_unavailable)?;
    Ok(Some(DispatchClaim { model_attempt_id }))
}

/// Commits the operation requirement and the manifest of the summary request, with no project
/// content. This occurs before the store returns the request (ADR 0005, ADR 0039). The
/// dispatch claim adds the destination and disclosure manifests later.
pub(crate) async fn commit_assembly(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<(), CompleteAgentRunError> {
    let decision_record = run
        .disclosure_request
        .as_ref()
        .ok_or_else(|| unavailable("Compaction requires the decision Context Assembly"))?;
    let scope = [
        &claim.project_scope.owner_user_id.as_ref(),
        &claim.project_scope.project_id.as_ref(),
    ];
    let committed = client
        .query_opt(
            "SELECT 1 FROM storyos.context_assembly_manifests
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND manifest_role = 'compaction'
                AND decision_position = $4::text::numeric",
            &[scope[0], scope[1], &claim.run_id, &run.decision_position],
        )
        .await
        .map_err(complete_unavailable)?;
    if committed.is_some() {
        return Ok(());
    }
    let [requirement_id, snapshot_id, manifest_id] = [(); 3].map(|()| Uuid::now_v7().to_string());
    let outputs = chain_outputs(client, claim, run, decision_record).await?;
    let mut manifest_payload = encode_assembly_record(&summary_record(decision_record, &outputs));
    manifest_payload["operation_requirement"]["operation_requirement_id"] =
        serde_json::json!(requirement_id);
    manifest_payload["operation_requirement"]["input_snapshot_id"] = serde_json::json!(snapshot_id);
    super::write::insert_derived_assembly(
        client,
        claim,
        &super::write::DerivedAssembly {
            role: super::write::DerivedRole::Compaction,
            decision_requirement_id: &decision_record
                .operation_requirement
                .operation_requirement_id,
            decision_manifest_id: &run.assembly_manifest_id,
            requirement_id: &requirement_id,
            snapshot_id: &snapshot_id,
            manifest_id: &manifest_id,
            payload: &manifest_payload,
        },
    )
    .await
}

/// The current admission of the summary request: the pinned route and the grant scope over its
/// Context Assembly.
fn admit(
    run: &RunPhaseRow,
    assistance: Option<&storyos_application::ProjectAssistanceRecord>,
    record: &storyos_core::CurrentPassageAssemblyRecord,
) -> Result<(), &'static str> {
    if assistance.map(|record| record.availability) != Some(AssistanceAvailability::Available) {
        return Err("assistance_unavailable");
    }
    let mut facts = route_facts(run, assistance);
    facts.grant.request = Some(record);
    storyos_core::admit_route(&facts)
}

/// Whether the current admission admits the summary request before its dispatch claim. A
/// refused summary request leaves the decision request with the ordinary continuation.
pub(crate) async fn admitted(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<bool, CompleteAgentRunError> {
    let decision_record = run
        .disclosure_request
        .as_ref()
        .ok_or_else(|| unavailable("Compaction requires the decision Context Assembly"))?;
    let assistance = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(admit(
        run,
        assistance.as_ref(),
        &summary_record(
            decision_record,
            &chain_outputs(client, claim, run, decision_record).await?,
        ),
    )
    .is_ok())
}

/// Settles the summary Attempt with its observation, and stages its result: the summary, or a
/// refusal when the request supplied no complete summary.
pub(crate) async fn record(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    dispatch: &DispatchClaim,
    observation: Observation,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let (items, usage, cache_use, reference, summary) = match &observation {
        Observation::Terminal(response) => (
            response.items.clone(),
            response.usage,
            Some(response.cache_use),
            response.response_reference.clone(),
            summary_text(&response.items),
        ),
        Observation::OutcomeUnknown { response_reference } => (
            Vec::new(),
            ModelUsage::Unknown,
            None,
            response_reference
                .as_ref()
                .map(|reference| reference.reference_id.clone()),
            None,
        ),
        Observation::NotSubmitted | Observation::Rejected { .. } => {
            (Vec::new(), ModelUsage::Unknown, None, None, None)
        }
    };
    let stored: String = client
        .query_one(
            "SELECT (payload->'items')::text FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid AND attempt_role = 'compaction'",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &dispatch.model_attempt_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get::<_, Option<String>>(/*idx*/ 0)
        .unwrap_or_else(|| "[]".to_owned());
    let stored: serde_json::Value = serde_json::from_str(&stored)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    // A terminal response settles the stream items (#2176). With no response, the stream items
    // stay.
    let mut settled = serde_json::json!({"items": stored});
    match &observation {
        Observation::Terminal(_) => {
            crate::model_attempt_items::settle_record_items(&mut settled, &items, &items);
        }
        Observation::OutcomeUnknown { .. }
        | Observation::NotSubmitted
        | Observation::Rejected { .. } => {
            crate::model_attempt_items::merge_record_items(&mut settled, &items);
        }
    }
    let row = client
        .query_one(
            "UPDATE storyos.model_attempts
                SET dispatch_state = 'settled',
                    payload = payload || $4::text::jsonb
                      || jsonb_build_object('usage', $5::text::jsonb, 'observation', $6::text)
                      || CASE WHEN $7::text IS NULL THEN '{}'::jsonb
                              ELSE jsonb_build_object('response_reference', $7::text) END
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid AND attempt_role = 'compaction'
          RETURNING payload::text, model_invocation_id::text",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &dispatch.model_attempt_id,
                &settled.to_string(),
                &crate::agent_run_observation::encode_usage(usage).to_string(),
                &observation_kind(&observation),
                &reference,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let mut payload: serde_json::Value = serde_json::from_str(&row.get::<_, String>(/*idx*/ 0))
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    if let (Some(cache), Some(cache_use)) = (payload.get_mut("cache"), cache_use) {
        cache["observed"] = crate::provider_evidence::encode_cache_use(cache_use);
        client
            .execute(
                "UPDATE storyos.model_attempts SET payload = $4::text::jsonb
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND model_attempt_id = $3::text::uuid",
                &[
                    &claim.project_scope.owner_user_id.as_ref(),
                    &claim.project_scope.project_id.as_ref(),
                    &dispatch.model_attempt_id,
                    &payload.to_string(),
                ],
            )
            .await
            .map_err(complete_unavailable)?;
    }
    let registration = model_registration(&run.model_registration_revision)
        .ok_or_else(|| unavailable("The Model Registration revision is unknown"))?;
    let prior_attempt = payload
        .pointer("/wire/prior_model_attempt_id")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| unavailable("The summary source is missing"))?;
    let source = load_chain_source(client, claim, prior_attempt).await?;
    let staged = stage_compaction(
        &write::compaction_source(&source),
        SummaryObservation {
            adapter: registration.adapter,
            mapping_revision: payload
                .pointer("/execution_profile/mapping_revision")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(registration.mapping_revision)
                .to_owned(),
            summary,
        },
    );
    write::insert_staged(
        client,
        claim,
        run,
        &source,
        &staged,
        &write::Producer {
            model_attempt_id: dispatch.model_attempt_id.clone(),
            manifest_id: payload
                .get("assembly_manifest_id")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| unavailable("The summary manifest is missing"))?
                .to_owned(),
            invocation_id: row.get(/*idx*/ 1),
            usage_kind: match usage {
                ModelUsage::Reported { .. } => "reported",
                ModelUsage::Estimated { .. } => "estimated",
                ModelUsage::Unknown => "unknown",
            },
        },
    )
    .await?;
    Ok(WorkPhase::Hold("compaction"))
}

fn observation_kind(observation: &Observation) -> &'static str {
    match observation {
        Observation::NotSubmitted => "not_submitted",
        Observation::Rejected { .. } => "rejected",
        Observation::Terminal(_) => "terminal",
        Observation::OutcomeUnknown { .. } => "outcome_unknown",
    }
}

#[cfg(test)]
#[path = "agent_run_compaction_summary_tests.rs"]
pub(crate) mod tests;
