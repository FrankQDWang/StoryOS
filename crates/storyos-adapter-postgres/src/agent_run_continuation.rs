use storyos_application::{
    AgentRunContinuationAdmission, AgentRunInputMapping, ClaimedAgentRun, CompleteAgentRunError,
    PriorInput, ProjectAssistanceRecord,
};
use storyos_core::{
    ContinuationIdentity, ContinuationInputMapping, ContinuationMappingInput,
    ContinuationReferenceCondition, HOST_FAKE_MAPPING_REVISION, ModelRegistration,
    ResponseAttemptFacts, ResponseAttemptRole, ToolExposure, continuation_mapping_can_represent,
    map_continuation_input, model_registration,
};

pub(crate) struct ContinuationWire {
    pub mapping: ContinuationInputMapping,
    pub prior_binding_id: Option<String>,
    /// The Model Attempt of `prior_binding_id`. The record of a request has only the binding, so the
    /// wire that `parse_wire` gives has none.
    pub prior_attempt_id: Option<String>,
    /// Whether the prior response read the current input. Only an incremental request has a
    /// replaced input (ADR 0085).
    pub prior_input: PriorInput,
    pub known_prior_binding_id: Option<String>,
    pub admission: ContinuationIdentity,
}

pub(crate) async fn decide_continuation(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    conversation_id: Option<&str>,
    author_message: &str,
    assistance: &ProjectAssistanceRecord,
    tool_exposure_digest: &str,
) -> Result<ContinuationWire, CompleteAgentRunError> {
    let admission = current_identity(
        claim,
        conversation_id.unwrap_or_default(),
        assistance,
        tool_exposure_digest,
    );
    // A background Run has no Conversation, so it has no prior binding, and each of its requests
    // sends the full input with the Tool outputs of the Run (ADR 0085).
    let prior = match conversation_id {
        Some(conversation_id) => load_prior_binding(client, claim, conversation_id).await?,
        None => None,
    };
    let known_prior_binding_id = prior.as_ref().map(|loaded| loaded.binding_id.clone());
    let mapping = map_continuation_input(&ContinuationMappingInput {
        current: admission.clone(),
        prior: prior.as_ref().map(|loaded| loaded.identity.clone()),
        // Only a mapping that uses continuation sends a prior reference. Create admission refuses
        // that mapping unless its profile qualifies it or a qualification is authorized.
        mapping_can_represent: continuation_mapping_can_represent(author_message)
            && model_registration(&assistance.model_registration_revision)
                .is_some_and(ModelRegistration::continues),
        prior_reference_unusable: prior
            .as_ref()
            .is_some_and(|loaded| loaded.reference != ContinuationReferenceCondition::Usable),
    });
    let (prior_binding_id, prior_input) = match mapping {
        ContinuationInputMapping::Incremental => (
            known_prior_binding_id.clone(),
            match crate::agent_run_tool_result::continuation_input_changed(
                client,
                claim,
                known_prior_binding_id.as_deref(),
                author_message,
            )
            .await?
            {
                true => PriorInput::Replaced,
                false => PriorInput::Current,
            },
        ),
        ContinuationInputMapping::None
        | ContinuationInputMapping::Full
        | ContinuationInputMapping::NewTransport => (None, PriorInput::Current),
    };
    let prior_attempt_id =
        (prior.filter(|_| prior_binding_id.is_some())).map(|prior| prior.attempt_id);
    Ok(ContinuationWire {
        mapping,
        prior_binding_id,
        prior_attempt_id,
        prior_input,
        known_prior_binding_id,
        admission,
    })
}

/// Clears the prior reference: the request sends the full input or starts a new transport.
pub(crate) fn clear_prior(wire: &mut ContinuationWire, mapping: ContinuationInputMapping) {
    wire.mapping = mapping;
    wire.prior_binding_id = None;
    wire.prior_attempt_id = None;
    wire.prior_input = PriorInput::Current;
}

pub(crate) fn encode_wire(wire: &ContinuationWire) -> serde_json::Value {
    serde_json::json!({
        "input_mapping": mapping_name(wire.mapping),
        "prior_continuation_binding_id": wire.prior_binding_id,
        "prior_input": prior_input_name(wire.prior_input),
        "known_prior_continuation_binding_id": wire.known_prior_binding_id,
        "admission": identity_value(&wire.admission)
    })
}

pub(crate) fn parse_wire(payload: &serde_json::Value) -> Option<ContinuationWire> {
    let continuation = payload.get("continuation")?;
    let admission = parse_identity(continuation.get("admission")?)?;
    Some(ContinuationWire {
        mapping: parse_mapping(
            continuation
                .get("input_mapping")
                .and_then(serde_json::Value::as_str),
        ),
        prior_binding_id: string_field(continuation, "prior_continuation_binding_id"),
        prior_attempt_id: None,
        prior_input: parse_prior_input(
            continuation
                .get("prior_input")
                .and_then(serde_json::Value::as_str),
        ),
        known_prior_binding_id: string_field(continuation, "known_prior_continuation_binding_id"),
        admission,
    })
}

pub(crate) fn encode_produced_binding(
    binding_id: &str,
    attempt_id: &str,
    identity: &ContinuationIdentity,
) -> serde_json::Value {
    let mut value = identity_value(identity);
    value["continuation_binding_id"] = serde_json::json!(binding_id);
    value["original_attempt_id"] = serde_json::json!(attempt_id);
    value
}

/// Gives the settled response of `attempt_id` its Model Continuation Binding, so that a later
/// request of the Conversation can continue it (ADR 0033). The wire
/// admission of `wire_payload` names the binding: a successor Attempt sends the request of its
/// predecessor, so it uses the wire admission of the predecessor (ADR 0088).
pub(crate) async fn bind_produced_continuation(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    attempt_id: &str,
    payload: &serde_json::Value,
    wire_payload: &serde_json::Value,
) -> Result<(), CompleteAgentRunError> {
    let binding = uuid::Uuid::now_v7().to_string();
    let mut next_payload = payload.clone();
    if let Some(wire) = parse_wire(wire_payload) {
        next_payload["produced_binding"] =
            encode_produced_binding(&binding, attempt_id, &wire.admission);
    }
    client
        .execute(
            "UPDATE storyos.model_attempts
                SET continuation_binding_id = $4::text::uuid,
                    dispatch_state = 'settled',
                    payload = $6::text::jsonb
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND model_attempt_id = $5::text::uuid
                AND continuation_binding_id IS NULL
                AND attempt_role IN ('decision', 'successor')",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &binding,
                &attempt_id,
                &next_payload.to_string(),
            ],
        )
        .await
        .map_err(crate::agent_run_work::complete_unavailable)?;
    Ok(())
}

pub(crate) fn inspect_mapping(mapping: ContinuationInputMapping) -> AgentRunInputMapping {
    match mapping {
        ContinuationInputMapping::None => AgentRunInputMapping::None,
        ContinuationInputMapping::Incremental => AgentRunInputMapping::Incremental,
        ContinuationInputMapping::Full => AgentRunInputMapping::Full,
        ContinuationInputMapping::NewTransport => AgentRunInputMapping::NewTransport,
    }
}

pub(crate) fn inspect_admission(identity: &ContinuationIdentity) -> AgentRunContinuationAdmission {
    AgentRunContinuationAdmission {
        processing_destination_identity: identity.destination_identity.clone(),
        evidence_revision: identity.evidence_revision.clone(),
        model_registration_revision: identity.registration.clone(),
        adapter_mapping: identity.adapter_mapping.clone(),
        project_model_use_binding_revision: identity.use_binding.clone(),
        external_compatibility_decision: identity.compatibility.clone(),
    }
}

pub(crate) fn default_inspect_admission() -> AgentRunContinuationAdmission {
    AgentRunContinuationAdmission {
        processing_destination_identity: String::new(),
        evidence_revision: String::new(),
        model_registration_revision: String::new(),
        adapter_mapping: String::new(),
        project_model_use_binding_revision: String::new(),
        external_compatibility_decision: String::new(),
    }
}

/// The identity of the current admission. `tool_exposure_digest` is the digest of the Tool
/// Exposure of this RunStep: a changed Exposure starts a new transport (ADR 0033, ADR 0084).
pub(crate) fn current_identity(
    claim: &ClaimedAgentRun,
    conversation_id: &str,
    assistance: &ProjectAssistanceRecord,
    tool_exposure_digest: &str,
) -> ContinuationIdentity {
    ContinuationIdentity {
        owner_user_id: claim.project_scope.owner_user_id.as_ref().to_owned(),
        project_id: claim.project_scope.project_id.as_ref().to_owned(),
        conversation_id: conversation_id.to_owned(),
        destination_identity: assistance.processing_destination_identity.clone(),
        evidence_revision: assistance
            .processing_destination_identity_evidence_revision
            .to_string(),
        registration: assistance.model_registration_revision.clone(),
        adapter_mapping: model_registration(&assistance.model_registration_revision)
            .map_or(HOST_FAKE_MAPPING_REVISION, |registration| {
                registration.mapping_revision
            })
            .to_owned(),
        use_binding: assistance.project_model_use_binding_revision.clone(),
        compatibility: assistance.external_compatibility_decision.clone(),
        covered_copy_restricted: false,
        tool_exposure_digest: tool_exposure_digest.to_owned(),
    }
}

/// The settled response that a request of the claimed Run can continue.
pub(crate) struct LoadedPrior {
    pub binding_id: String,
    pub attempt_id: String,
    pub run_id: String,
    pub identity: ContinuationIdentity,
    pub reference: ContinuationReferenceCondition,
    pub budget_exhausted: bool,
}

pub(crate) async fn load_prior_binding(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    conversation_id: &str,
) -> Result<Option<LoadedPrior>, CompleteAgentRunError> {
    // The facts of the candidates newest first: the bound Attempts of the Run of the request, and
    // the Attempts of the last RunStep of the nearest completed Run before it on the path, in
    // its Conversation (ADR 0137). Core selects (ADR 0102).
    let rows = client
        .query(
            concat!(
                "WITH latest_completed AS (",
                crate::agent_run_continued_reads::newest_completed_run!(
                    "$4::text::uuid",
                    "$4::text::uuid",
                    "$3::text::uuid"
                ),
                ")
             SELECT attempt.attempt_role,
                    attempt.continuation_binding_id IS NOT NULL
                    AND attempt.dispatch_state = 'settled'
                    -- A function request response has calls with no output outside its Run, but
                    -- the response with the `finish` call that ended its Run gets an output for
                    -- each call in the next Run (ADR 0111).
                    AND (run.run_id = $4::text::uuid
                         OR attempt.payload #>> '{decision,kind}' IS DISTINCT FROM 'tool_request'
                         OR EXISTS (SELECT 1 FROM (",
                crate::agent_run_final_answer::counted_finish_rows!("run"),
                ") AS counted
                                     WHERE counted.model_attempt_id = attempt.model_attempt_id)),
                    run.run_id = $4::text::uuid, run.status = 'completed',
                    attempt.decision_position = run.active_decision_position,
                    attempt.dispatch_state = 'settled'
                    AND NOT attempt.payload ?| array['rejection', 'submission'],
                    attempt.model_attempt_id::text
               FROM storyos.model_attempts AS attempt
               JOIN storyos.agent_runs AS run
                 ON (run.owner_user_id, run.project_id, run.run_id) =
                    (attempt.owner_user_id, attempt.project_id, attempt.run_id)
              WHERE attempt.owner_user_id = $1::text::uuid
                AND attempt.project_id = $2::text::uuid
                -- The index has the Run and not the Conversation, so this names the two Runs first.
                AND attempt.run_id = ANY (ARRAY(
                      SELECT $4::text::uuid UNION ALL SELECT run_id FROM latest_completed))
                AND attempt.conversation_id = $3::text::uuid
                AND attempt.attempt_role IN ('decision', 'successor')
                AND ((run.run_id = $4::text::uuid
                      AND attempt.continuation_binding_id IS NOT NULL
                      AND attempt.dispatch_state = 'settled')
                     OR (run.run_id, attempt.decision_position) IN (
                          SELECT run_id, active_decision_position FROM latest_completed))
              ORDER BY run.run_id DESC, attempt.decision_position DESC,
                       attempt.attempt_role = 'successor' DESC"
            ),
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &conversation_id,
                &claim.run_id,
            ],
        )
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let facts = rows
        .iter()
        .map(response_attempt_facts)
        .collect::<Result<Vec<_>, _>>()?;
    let Some(row) = storyos_core::prior_response_attempt(&facts).map(|index| &rows[index]) else {
        return Ok(None);
    };
    let attempt_id: &str = row.get(/*idx*/ 6);
    let row = client
        .query_one(
            "SELECT continuation_binding_id::text, (payload->'produced_binding')::text, run_id::text
               FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &attempt_id,
            ],
        )
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let binding_id: String = row.get(/*idx*/ 0);
    let Some(produced) = row.get::<_, Option<&str>>(/*idx*/ 1) else {
        return Ok(None);
    };
    let produced: serde_json::Value = serde_json::from_str(produced)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let Some(identity) = parse_identity(&produced) else {
        return Ok(None);
    };
    let reference = match (produced.get("reference_condition")).and_then(serde_json::Value::as_str)
    {
        Some("confirmed_expired") => ContinuationReferenceCondition::ConfirmedExpired,
        Some("confirmed_unusable") => ContinuationReferenceCondition::ConfirmedUnusable,
        _ => ContinuationReferenceCondition::Usable,
    };
    Ok(Some(LoadedPrior {
        binding_id,
        attempt_id: attempt_id.to_owned(),
        run_id: row.get(/*idx*/ 2),
        identity,
        reference,
        budget_exhausted: (produced.get("budget_exhausted")).and_then(serde_json::Value::as_bool)
            == Some(true),
    }))
}

/// The Core facts of a stored decision or successor Attempt. The row starts with its role,
/// whether it is bound, of the Run of the request, of a completed Run, at the last RunStep, and
/// whether it responded.
fn response_attempt_facts(
    row: &tokio_postgres::Row,
) -> Result<ResponseAttemptFacts, CompleteAgentRunError> {
    let role = match row.get::<_, &str>(/*idx*/ 0) {
        "decision" => ResponseAttemptRole::Decision,
        "successor" => ResponseAttemptRole::Successor,
        _ => {
            return Err(crate::agent_run_work::complete_unavailable(
                std::io::Error::other("The role of a response Attempt is unknown"),
            ));
        }
    };
    Ok(ResponseAttemptFacts {
        role,
        bound: row.get(/*idx*/ 1),
        own_run: row.get(/*idx*/ 2),
        run_completed: row.get(/*idx*/ 3),
        last_run_step: row.get(/*idx*/ 4),
        responded: row.get(/*idx*/ 5),
    })
}

fn identity_value(identity: &ContinuationIdentity) -> serde_json::Value {
    serde_json::json!({
        "owner_user_id": identity.owner_user_id,
        "project_id": identity.project_id,
        "conversation_id": identity.conversation_id,
        "processing_destination_identity": identity.destination_identity,
        "evidence_revision": identity.evidence_revision,
        "model_registration_revision": identity.registration,
        "adapter_mapping": identity.adapter_mapping,
        "project_model_use_binding_revision": identity.use_binding,
        "external_compatibility_decision": identity.compatibility,
        "covered_copy_restricted": identity.covered_copy_restricted,
        "tool_exposure_digest": identity.tool_exposure_digest
    })
}

pub(crate) fn parse_identity(value: &serde_json::Value) -> Option<ContinuationIdentity> {
    Some(ContinuationIdentity {
        owner_user_id: string_field(value, "owner_user_id")?,
        project_id: string_field(value, "project_id")?,
        conversation_id: string_field(value, "conversation_id")?,
        destination_identity: string_field(value, "processing_destination_identity")?,
        evidence_revision: string_field(value, "evidence_revision")?,
        registration: string_field(value, "model_registration_revision")?,
        adapter_mapping: string_field(value, "adapter_mapping")?,
        use_binding: string_field(value, "project_model_use_binding_revision")?,
        compatibility: string_field(value, "external_compatibility_decision")?,
        covered_copy_restricted: value
            .get("covered_copy_restricted")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false),
        // A binding from before the Tool Exposure had no Tool.
        tool_exposure_digest: string_field(value, "tool_exposure_digest")
            .unwrap_or_else(|| ToolExposure::empty().digest()),
    })
}

fn parse_mapping(name: Option<&str>) -> ContinuationInputMapping {
    match name {
        Some("incremental") => ContinuationInputMapping::Incremental,
        Some("full") => ContinuationInputMapping::Full,
        Some("new_transport") => ContinuationInputMapping::NewTransport,
        _ => ContinuationInputMapping::None,
    }
}

fn mapping_name(mapping: ContinuationInputMapping) -> &'static str {
    match mapping {
        ContinuationInputMapping::None => "none",
        ContinuationInputMapping::Incremental => "incremental",
        ContinuationInputMapping::Full => "full",
        ContinuationInputMapping::NewTransport => "new_transport",
    }
}

// An Attempt with no `prior_input` field sent no replaced input.
fn parse_prior_input(name: Option<&str>) -> PriorInput {
    match name {
        Some("replaced") => PriorInput::Replaced,
        _ => PriorInput::Current,
    }
}

fn prior_input_name(input: PriorInput) -> &'static str {
    match input {
        PriorInput::Current => "current",
        PriorInput::Replaced => "replaced",
    }
}

fn string_field(value: &serde_json::Value, field: &str) -> Option<String> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
#[path = "agent_run_continuation_tests.rs"]
mod tests;
