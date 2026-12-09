//! Recovery phases of one unknown create: original-result retrieval and the bounded successor.

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError, DestinationRequest, DispatchClaim,
    Observation, ProjectAssistanceRecord, ProjectScope, ReferenceRetrieval, ReportedBinding,
    RequestAttempt, ResponseReference,
};
use storyos_core::{LookupUnavailable, RetrievalBounds, RuntimeQualification, SuccessorLookup};

use crate::agent_run_create_dispatch::PriorContext;
use crate::agent_run_retrieval::{
    RetrievalAdvance, RetrievalFence, RetrievalRunWrite, RetrievalWork,
    advance_original_result_retrieval,
};
use crate::agent_run_successor::SuccessorWork;
use crate::agent_run_work::{RunPhaseRow, WorkPhase, complete_unavailable, update_run};
use crate::update_project_assistance::read_assistance_record;

/// Advances the retrieval subject and then the successor marker of the active decision.
pub(crate) async fn advance(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    payload: &serde_json::Value,
    assistance: Option<&ProjectAssistanceRecord>,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let follow_successor = payload.get("unknown_create_successor").is_some();
    if payload.get("original_result_retrieval").is_some() {
        let work = advance_original_result_retrieval(
            client,
            claim,
            payload,
            RetrievalAdvance::of(run),
            RetrievalFence::Open,
            if follow_successor {
                RetrievalRunWrite::Defer
            } else {
                RetrievalRunWrite::Write
            },
        )
        .await?;
        match work {
            RetrievalWork::Retrieve(request) => {
                return Ok(WorkPhase::Dispatch(Box::new(DestinationRequest::Retrieve(
                    *request,
                ))));
            }
            RetrievalWork::Done(result) if !follow_successor => {
                return Ok(WorkPhase::Done(result));
            }
            RetrievalWork::Done(_) => {}
        }
    }
    Ok(
        match crate::agent_run_successor::advance(client, claim, run, assistance).await? {
            SuccessorWork::Done(result) => WorkPhase::Done(result),
            SuccessorWork::Hold(kind) => WorkPhase::Hold(kind),
            SuccessorWork::Create(request) => {
                WorkPhase::Dispatch(Box::new(DestinationRequest::Create(request)))
            }
            SuccessorWork::Retrieve(request) => {
                WorkPhase::Dispatch(Box::new(DestinationRequest::Retrieve(request)))
            }
            SuccessorWork::ToolCalls => WorkPhase::ToolCalls,
        },
    )
}

/// A new claim of a cancelled Run does its cancellation duties: it re-observes an in-flight
/// Create once, reconciles a retrievable reference as evidence, and sends one Abort.
pub(crate) async fn settle_cancelled(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let payload: serde_json::Value =
        serde_json::from_str(run.attempt_payload.as_deref().unwrap_or("null"))
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let refused = payload.get("cancellation_duties_refused").is_some();
    if payload.get("original_result_retrieval").is_some() && !refused {
        let work = advance_original_result_retrieval(
            client,
            claim,
            &payload,
            RetrievalAdvance::of(run),
            RetrievalFence::Fenced,
            RetrievalRunWrite::Write,
        )
        .await?;
        if let RetrievalWork::Retrieve(request) = work {
            return Ok(WorkPhase::Dispatch(Box::new(DestinationRequest::Retrieve(
                *request,
            ))));
        }
    }
    let cancellation = if refused {
        None
    } else {
        crate::agent_run_abort::pending(client, claim, run).await?
    };
    if let Some(cancellation) = cancellation {
        if let Some(attempt_id) = run
            .attempt_id
            .as_deref()
            .filter(|attempt_id| *attempt_id == cancellation.model_attempt_id)
            && payload.get("original_result_retrieval").is_none()
            && payload.get("observed_after_cancellation").is_none()
            && run.decision_position == "0"
        {
            let record: serde_json::Value = serde_json::from_str(&run.assembly_payload)
                .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
            return Ok(WorkPhase::Dispatch(Box::new(DestinationRequest::Create(
                crate::agent_run_create_dispatch::create_request(
                    client,
                    claim,
                    run,
                    &record,
                    RequestAttempt::Claimed(DispatchClaim {
                        model_attempt_id: attempt_id.to_owned(),
                    }),
                    PriorContext::Continue,
                    /*calls*/ None,
                )
                .await?,
            ))));
        }
        return Ok(WorkPhase::Abort(cancellation));
    }
    client
        .execute(
            "UPDATE storyos.agent_runs
                SET wakeup_pending = false, lease_expires_at = NULL
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND fence_token = $4",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &claim.fence_token,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(WorkPhase::Done(CompleteAgentRun::AlreadySettled))
}

/// Records the reference of an unknown create as the retrieval subject of the active decision, at
/// each Decision position (ADR 0088). A probe has no recovery: its Attempt stays uncertain, and
/// the executor sends the probe again at most one time.
pub(crate) async fn record_unknown_create(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    dispatch: &DispatchClaim,
    reference: Option<&ResponseReference>,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let probe = run
        .attempt_payload
        .as_deref()
        .and_then(|payload| serde_json::from_str(payload).ok())
        .is_some_and(|payload| crate::agent_run_tool_probe::is_probe(&payload));
    if probe {
        update_run(
            client,
            claim,
            "waiting",
            Some(&serde_json::json!({"kind": "outcome_unknown", "reason": "unknown_result"})),
            /*clear_lease*/ true,
        )
        .await?;
        return Ok(WorkPhase::Done(CompleteAgentRun::Settled));
    }
    write_subject(client, claim, run, dispatch, reference).await?;
    Ok(WorkPhase::Hold("recovery"))
}

/// The re-observation of a cancelled Create supplies no Agent Decision. An unknown outcome keeps
/// its recovery facts as evidence for the fenced retrieval.
pub(crate) async fn record_cancelled_create(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    dispatch: &DispatchClaim,
    observation: Observation,
) -> Result<WorkPhase, CompleteAgentRunError> {
    if let Observation::OutcomeUnknown { response_reference } = &observation
        && run.decision_position == "0"
    {
        write_subject(client, claim, run, dispatch, response_reference.as_ref()).await?;
        crate::agent_run_successor::prohibit_automatic_successor(
            client,
            &claim.project_scope,
            &claim.run_id,
        )
        .await?;
    }
    // A late terminal response keeps its usage, cache use, and items as evidence only.
    let (usage, cache_use, items) = match &observation {
        Observation::Terminal(response) => (
            Some(crate::agent_run_observation::encode_usage(response.usage)),
            Some(crate::provider_evidence::encode_cache_use(
                response.cache_use,
            )),
            Some(crate::agent_run_observation::encode_items(&response.items)),
        ),
        Observation::NotSubmitted
        | Observation::Rejected { .. }
        | Observation::OutcomeUnknown { .. } => (None, None, None),
    };
    client
        .execute(
            "UPDATE storyos.model_attempts
                SET payload = CASE WHEN $5::text IS NOT NULL AND payload ? 'cache'
                                   THEN jsonb_set(payload, '{cache,observed}', $5::text::jsonb)
                                   ELSE payload END
                              || '{\"observed_after_cancellation\": true}'::jsonb
                              || CASE WHEN $4::text IS NULL THEN '{}'::jsonb
                                      ELSE jsonb_build_object('usage', $4::text::jsonb) END
                              || CASE WHEN $6::text IS NULL THEN '{}'::jsonb
                                      ELSE jsonb_build_object('observed_items', $6::text::jsonb) END
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &dispatch.model_attempt_id,
                &usage.map(|value| value.to_string()),
                &cache_use.map(|value| value.to_string()),
                &items.map(|value| value.to_string()),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(WorkPhase::Hold("recovery"))
}

async fn write_subject(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    dispatch: &DispatchClaim,
    reference: Option<&ResponseReference>,
) -> Result<(), CompleteAgentRunError> {
    let mut payload: serde_json::Value =
        serde_json::from_str(run.attempt_payload.as_deref().unwrap_or("null"))
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    if payload.get("original_result_retrieval").is_some() {
        return Ok(());
    }
    // A re-observation after a restart reports no reference. The stream committed it earlier.
    let reference = reference
        .cloned()
        .or_else(|| decode_retained_reference(&payload))
        .map(|mut reference| {
            if !retrieval_permitted(run, &payload) {
                reference.retrieval = ReferenceRetrieval::Unsupported;
            }
            reference
        });
    let reference = reference.as_ref();
    let identity = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?
        .map(|record| record.processing_destination_identity)
        .unwrap_or_default();
    // A background Run has no Conversation, so its subject binds no Conversation.
    payload["original_result_retrieval"] = crate::agent_run_retrieval::subject(
        reference,
        claim,
        run.conversation_id.as_deref().unwrap_or_default(),
        &identity,
        RetrievalAdvance::of(run).mapping_revision,
    );
    let lookup = match reference.map(|reference| reference.retrieval) {
        None => SuccessorLookup::Unavailable {
            reason: LookupUnavailable::MissingReference,
        },
        Some(ReferenceRetrieval::Unsupported) => SuccessorLookup::Unavailable {
            reason: LookupUnavailable::UnsupportedRetrieval,
        },
        Some(ReferenceRetrieval::Supported { .. }) => SuccessorLookup::StillUnknown,
    };
    let invocation_id: String = client
        .query_one(
            "SELECT model_invocation_id::text FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &dispatch.model_attempt_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get(0);
    // The successor marker follows the retrieval subject at each Decision position (ADR 0088).
    let unresolved_tool_call =
        crate::agent_run_tool_call::unresolved_tool_effect(client, claim).await?;
    if let Some(marker) = crate::agent_run_successor::prepare_subject(
        crate::agent_run_successor::conditions(run, &payload, unresolved_tool_call),
        &crate::agent_run_successor::SuccessorOrigin {
            predecessor_attempt_id: &dispatch.model_attempt_id,
            model_invocation_id: &invocation_id,
        },
        lookup,
    ) {
        payload["unknown_create_successor"] = marker;
    }
    payload["reservation"] = serde_json::json!({"kind": "worst_case", "released": false});
    let updated = client
        .execute(
            "UPDATE storyos.model_attempts SET payload = $4::text::jsonb
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid AND decision_id IS NULL",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &dispatch.model_attempt_id,
                &payload.to_string(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    if updated != 1 {
        return Err(CompleteAgentRunError::Unavailable(Box::new(
            std::io::Error::other("The unknown create could not record its reference"),
        )));
    }
    Ok(())
}

/// Whether the pinned Registration lets the Host retrieve a stored response of this Attempt.
fn retrieval_permitted(run: &RunPhaseRow, payload: &serde_json::Value) -> bool {
    let qualification = payload
        .get("runtime_qualification")
        .and_then(serde_json::Value::as_str)
        .and_then(RuntimeQualification::parse)
        .unwrap_or(RuntimeQualification::Qualified);
    storyos_core::model_registration(&run.model_registration_revision)
        .is_some_and(|registration| registration.retrieves(qualification))
}

/// The response reference that a stream reported, as the Attempt retains it.
pub(crate) fn encode_retained_reference(reference: &ResponseReference) -> serde_json::Value {
    let binding = &reference.reported_binding;
    serde_json::json!({
        "reference_id": reference.reference_id,
        "retrieval": match reference.retrieval {
            ReferenceRetrieval::Unsupported => "unsupported",
            ReferenceRetrieval::Supported { bounds: RetrievalBounds::DeclaredReadOnly } => {
                "declared_read_only"
            }
            ReferenceRetrieval::Supported { bounds: RetrievalBounds::Unknown } => "unknown_bounds",
        },
        "owner_user_id": binding.owner_user_id,
        "conversation_id": binding.conversation_id,
        "destination_identity": binding.destination_identity,
        "mapping_revision": binding.mapping_revision,
    })
}

fn decode_retained_reference(payload: &serde_json::Value) -> Option<ResponseReference> {
    let retained = payload.get("retained_reference")?;
    let text = |field: &str| {
        retained
            .get(field)
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    };
    Some(ResponseReference {
        reference_id: text("reference_id")?,
        retrieval: match text("retrieval")?.as_str() {
            "declared_read_only" => ReferenceRetrieval::Supported {
                bounds: RetrievalBounds::DeclaredReadOnly,
            },
            "unknown_bounds" => ReferenceRetrieval::Supported {
                bounds: RetrievalBounds::Unknown,
            },
            _ => ReferenceRetrieval::Unsupported,
        },
        reported_binding: ReportedBinding {
            owner_user_id: text("owner_user_id"),
            conversation_id: text("conversation_id"),
            destination_identity: text("destination_identity"),
            mapping_revision: text("mapping_revision")?,
        },
    })
}

/// Whether a decision or successor Attempt of the Run is in flight: dispatched with an unknown
/// outcome.
pub(crate) async fn in_flight_attempt(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<bool, CompleteAgentRunError> {
    Ok(client
        .query_one(
            "SELECT EXISTS (
               SELECT 1 FROM storyos.agent_runs AS run
                 JOIN storyos.model_attempts AS attempt
                   ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                      (run.owner_user_id, run.project_id, run.run_id)
                  AND (attempt.attempt_role = 'successor'
                       OR (attempt.attempt_role = 'decision'
                           AND attempt.decision_position = run.active_decision_position))
                WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                  AND run.run_id = $3::text::uuid
                  AND attempt.decision_id IS NULL AND attempt.dispatch_state = 'uncertain')",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get(0))
}

/// The cancel command sends no destination request. It leaves the cancellation duties of an
/// in-flight decision Attempt to a new Worker claim of the cancelled Run.
pub(crate) async fn mark_cancellation_duties(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<(), CompleteAgentRunError> {
    client
        .execute(
            "UPDATE storyos.agent_runs SET wakeup_pending = true
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND status = 'cancelled'",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}

/// A pre-dispatch refusal of a cancellation duty ends the duties of this cancelled Run, so the
/// Worker does not send the same refused request again.
pub(crate) async fn refuse_cancellation_duties(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    capability: &str,
) -> Result<(), CompleteAgentRunError> {
    client
        .execute(
            "WITH refused AS (
               UPDATE storyos.model_attempts
                  SET payload = payload || jsonb_build_object('cancellation_duties_refused', $5::text)
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  AND model_attempt_id = $6::text::uuid)
             UPDATE storyos.agent_runs
                SET wakeup_pending = false, lease_expires_at = NULL
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND fence_token = $4",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &claim.fence_token,
                &capability,
                &run.attempt_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}
