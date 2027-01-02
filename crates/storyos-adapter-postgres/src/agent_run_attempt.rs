use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, CreatePurpose, CreateRequest, ProjectAssistanceRecord,
    WirePayloadProjection,
};
use storyos_core::{
    ContinuationInputMapping, DeclaredTargetKind, DestinationKind, RuntimeQualification,
};
use uuid::Uuid;

use crate::agent_run_continuation::clear_prior;
use crate::agent_run_expiry::RebuildDispatch;
use crate::agent_run_work::{LockedRun, RunPhaseRow, complete_unavailable};

/// Commits the dispatch claim: the Model Attempt, its Wire Payload Projection, and its
/// Outbound Disclosure Event, which starts as OutcomeUnknown. `None` means that the prior
/// reference or the prior input that the claim decides again is not that of the prepared request.
pub(crate) async fn persist_uncertain_attempt(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    assistance: &ProjectAssistanceRecord,
    rebuild: Option<&RebuildDispatch>,
    request: &CreateRequest,
    projection: &WirePayloadProjection,
) -> Result<Option<String>, CompleteAgentRunError> {
    let RunPhaseRow {
        conversation_id,
        assembly_manifest_id,
        ..
    } = run;
    let LockedRun {
        author_message,
        chapter_id,
        decision_position,
        ..
    } = &run.locked;
    let model_attempt_id = Uuid::now_v7().to_string();
    let destination_attempt_id = Uuid::now_v7().to_string();
    let outbound_disclosure_event_id = Uuid::now_v7().to_string();
    let destination_context_manifest_id = Uuid::now_v7().to_string();
    let outbound_disclosure_manifest_id = Uuid::now_v7().to_string();
    let wire_payload_projection_id = Uuid::now_v7().to_string();
    let mut continuation = crate::agent_run_continuation::decide_continuation(
        client,
        claim,
        conversation_id.as_deref(),
        author_message,
        assistance,
        &request.tool_exposure.digest(),
    )
    .await?;
    let model_invocation_id = match rebuild {
        Some(dispatch) => {
            clear_prior(&mut continuation, ContinuationInputMapping::Full);
            dispatch.model_invocation_id.clone()
        }
        None => Uuid::now_v7().to_string(),
    };
    // The later request of a compaction sends the summary in place of the prior response.
    if run.later_request {
        clear_prior(&mut continuation, ContinuationInputMapping::NewTransport);
    }
    // A probe sends no prior binding of the Conversation. Its wire payload names the prior
    // response that a function output probe continues.
    let probe = match &request.purpose {
        CreatePurpose::ToolQualification(probe) => {
            clear_prior(&mut continuation, ContinuationInputMapping::Full);
            Some(probe.probe())
        }
        CreatePurpose::Decision
        | CreatePurpose::CompactionSummary
        | CreatePurpose::MemoryCapture(_)
        | CreatePurpose::MemoryConsolidation
        | CreatePurpose::IntentPass
        | CreatePurpose::Subrun => None,
    };
    let decided_reference = match &continuation.prior_attempt_id {
        Some(attempt) => {
            crate::agent_run_create_dispatch::response_reference(client, claim, attempt).await?
        }
        None => None,
    };
    if probe.is_none()
        && (decided_reference != request.previous_response_reference
            || continuation.prior_input != request.prior_input)
    {
        return Ok(None);
    }
    let mut payload = serde_json::json!({
        "execution_profile": {
            "profile_revision": projection.execution_profile,
            "mapping_revision": projection.mapping_revision,
            "network_io": assistance.destination != DestinationKind::HostFake,
            "provider_bound": "unknown"
        },
        "wire": {
            "digest": projection.digest,
            "author_message": author_message,
            "chapter_id": chapter_id,
            "prior_continuation_binding_id": continuation.prior_binding_id,
            // A later continuation compares its input with this one (ADR 0085).
            "current_input_digest": request.current_input().digest()
        },
        "items": [],
        "decision": null,
        "usage": { "kind": "unknown" },
        "continuation": crate::agent_run_continuation::encode_wire(&continuation),
        "evidence": evidence_values(
            &model_attempt_id,
            author_message,
            assembly_manifest_id,
            continuation.known_prior_binding_id.as_deref(),
        )
    });
    let joinable: Vec<&str> = request
        .declared_targets
        .iter()
        .filter(|target| matches!(target.kind, DeclaredTargetKind::JoinableBlock { .. }))
        .map(|target| target.block_id.as_str())
        .collect();
    if !joinable.is_empty() {
        payload["wire"]["joinable_block_ids"] = serde_json::json!(joinable);
    }
    if let Some(setting) = projection.cache_setting {
        payload["cache"] = crate::provider_evidence::encode_cache_setting(setting);
    }
    if crate::provider_evidence::real_route(&payload)
        && let Some(evidence) = payload["evidence"].as_array_mut()
    {
        for item in evidence.iter_mut() {
            if item["kind"] == "provider_report" {
                item["report"] = serde_json::json!(crate::provider_evidence::PENDING_REPORT);
            }
        }
    }
    // The Step Snapshot of the Tool Exposure. A later validation reads it, never the
    // current Registration.
    payload["step_snapshot"] = serde_json::json!({
        "tool_exposure": request.tool_exposure.snapshot(),
    });
    // ADR 0051: the grant and the scope that admitted this disclosure.
    payload["disclosure_grant"] = serde_json::json!({
        "grant_id": run.grant_id,
        "grant_scope": run.grant_scope,
    });
    if let Some(probe) = probe {
        payload["tool_qualification"] = serde_json::json!(probe.as_str());
    }
    if assistance.runtime_qualification == RuntimeQualification::QualificationAuthorized {
        payload["runtime_qualification"] =
            serde_json::json!(assistance.runtime_qualification.as_str());
    }
    if let Some(bytes) = &projection.serialized_payload {
        payload["wire"]["serialized_payload"] = serde_json::json!(bytes);
        payload["evidence"][0]["content"] = serde_json::json!(bytes);
    }
    client
        .execute(
            "UPDATE storyos.context_assembly_manifests
                SET destination_context_manifest_id = $4::text::uuid,
                    outbound_disclosure_manifest_id = $5::text::uuid,
                    disclosure_grant_id = $7::text::uuid, disclosure_grant_scope = $8
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND context_assembly_manifest_id=$6::text::uuid
                AND destination_context_manifest_id IS NULL",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &destination_context_manifest_id,
                &outbound_disclosure_manifest_id,
                &assembly_manifest_id,
                &run.grant_id,
                &run.grant_scope,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    insert_model_attempt(
        client,
        &NewModelAttempt {
            claim,
            model_attempt_id: &model_attempt_id,
            destination_attempt_id: &destination_attempt_id,
            outbound_disclosure_event_id: &outbound_disclosure_event_id,
            destination_context_manifest_id: &destination_context_manifest_id,
            outbound_disclosure_manifest_id: &outbound_disclosure_manifest_id,
            wire_payload_projection_id: &wire_payload_projection_id,
            model_invocation_id: &model_invocation_id,
            conversation_id: conversation_id.as_deref(),
            payload: &payload,
            role: AttemptRole::Decision,
            decision_position,
        },
    )
    .await
    .map_err(complete_unavailable)?;
    Ok(Some(model_attempt_id))
}

/// The role of a new Model Attempt row.
#[derive(Clone, Copy)]
pub(crate) enum AttemptRole {
    Decision,
    Successor,
    Compaction,
}

impl AttemptRole {
    fn as_str(self) -> &'static str {
        match self {
            Self::Decision => "decision",
            Self::Successor => "successor",
            Self::Compaction => "compaction",
        }
    }
}

/// The values of one new Model Attempt row of the claimed AgentRun.
pub(crate) struct NewModelAttempt<'a> {
    pub(crate) claim: &'a ClaimedAgentRun,
    pub(crate) model_attempt_id: &'a str,
    pub(crate) destination_attempt_id: &'a str,
    pub(crate) outbound_disclosure_event_id: &'a str,
    pub(crate) destination_context_manifest_id: &'a str,
    pub(crate) outbound_disclosure_manifest_id: &'a str,
    pub(crate) wire_payload_projection_id: &'a str,
    pub(crate) model_invocation_id: &'a str,
    pub(crate) conversation_id: Option<&'a str>,
    pub(crate) payload: &'a serde_json::Value,
    pub(crate) role: AttemptRole,
    pub(crate) decision_position: &'a str,
}

/// Writes `attempt` as a Model Attempt row whose dispatch state is `uncertain`.
pub(crate) async fn insert_model_attempt(
    client: &crate::statement_cache::Client,
    attempt: &NewModelAttempt<'_>,
) -> Result<(), tokio_postgres::Error> {
    client
        .execute(
            "INSERT INTO storyos.model_attempts
               (owner_user_id, project_id, run_id, model_attempt_id, destination_attempt_id,
                outbound_disclosure_event_id, destination_context_manifest_id,
                outbound_disclosure_manifest_id, wire_payload_projection_id, model_invocation_id,
                conversation_id, dispatch_state, payload, attempt_role, decision_position)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::uuid, $7::text::uuid, $8::text::uuid,
                     $9::text::uuid, $10::text::uuid, $11::text::uuid, 'uncertain',
                     $12::text::jsonb, $13::text, $14::text::numeric)",
            &[
                &attempt.claim.project_scope.owner_user_id.as_ref(),
                &attempt.claim.project_scope.project_id.as_ref(),
                &attempt.claim.run_id,
                &attempt.model_attempt_id,
                &attempt.destination_attempt_id,
                &attempt.outbound_disclosure_event_id,
                &attempt.destination_context_manifest_id,
                &attempt.outbound_disclosure_manifest_id,
                &attempt.wire_payload_projection_id,
                &attempt.model_invocation_id,
                &attempt.conversation_id,
                &attempt.payload.to_string(),
                &attempt.role.as_str(),
                &attempt.decision_position,
            ],
        )
        .await?;
    Ok(())
}

pub(crate) fn evidence_values(
    attempt_id: &str,
    author_message: &str,
    assembly_manifest_id: &str,
    known_prior_binding_id: Option<&str>,
) -> Vec<serde_json::Value> {
    let mut values = vec![
        serde_json::json!({
            "kind": "sent_content",
            "attempt_id": attempt_id,
            "availability": "current",
            "content": author_message
        }),
        serde_json::json!({
            "kind": "stored_reference",
            "attempt_id": attempt_id,
            "availability": "current",
            "reference_id": assembly_manifest_id
        }),
    ];
    if let Some(reference_id) = known_prior_binding_id {
        values.push(serde_json::json!({
            "kind": "stored_reference",
            "attempt_id": attempt_id,
            "availability": "current",
            "reference_id": reference_id
        }));
    }
    values.push(serde_json::json!({
        "kind": "provider_report",
        "attempt_id": attempt_id,
        "availability": "current",
        "report": crate::provider_evidence::FAKE_REPORT
    }));
    values.push(serde_json::json!({
        "kind": "provider_opaque",
        "attempt_id": attempt_id,
        "availability": "unknown",
        "unknown_facts": ["provider_internal_content"]
    }));
    values
}
