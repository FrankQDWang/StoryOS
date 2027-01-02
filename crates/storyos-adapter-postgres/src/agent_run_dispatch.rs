use storyos_application::{
    ClaimedAgentRun, CommittedCancellation, CompleteAgentRun, CompleteAgentRunError, CreatePurpose,
    DestinationRequest, DispatchClaim, DispatchRecord, ModelDispatchStore, NextDispatchWork,
    PreDispatchRefusal, RequestAttempt, ResponseReference, RetrievePurpose, StreamStop,
    WirePayloadProjection,
};
use storyos_core::NativeStreamItem;

use super::PostgresProjectReader;
use crate::agent_run_work::{
    CreateAdmission, RunPhaseRow, WorkPhase, admit_create, complete_unavailable, hold_if_requested,
    load_run_phase, load_work_phase, lock_run, settle_one_phase, update_run,
};
use crate::model_attempt_items::merge_items;
use crate::update_project_assistance::read_assistance_record;

impl ModelDispatchStore for PostgresProjectReader {
    async fn next_dispatch_work(
        &self,
        claim: &ClaimedAgentRun,
        adapters: &'static [storyos_core::ModelAdapter],
    ) -> Result<NextDispatchWork, CompleteAgentRunError> {
        let lease_seconds = self.agent_run_lease_seconds()?;
        let mut checked_step = None;
        loop {
            let transaction = self
                .begin_serializable_project_command_transaction(&claim.project_scope)
                .await
                .map_err(complete_unavailable)?;
            let phase = async {
                let selected = load_work_phase(&transaction.client, claim, checked_step).await?;
                let phase =
                    settle_one_phase(&transaction.client, claim, lease_seconds, selected).await?;
                advance_steering(&transaction.client, claim, lease_seconds, phase).await
            }
            .await;
            let phase = match phase {
                Ok(phase) => phase,
                Err(error) => {
                    let _rollback = transaction.rollback().await;
                    return Err(error);
                }
            };
            transaction.commit().await.map_err(complete_unavailable)?;
            match phase {
                WorkPhase::Done(result) => return Ok(NextDispatchWork::Settled(result)),
                WorkPhase::Hold(kind) => hold_if_requested(kind).await,
                WorkPhase::Dispatch(request) => return Ok(NextDispatchWork::Request(request)),
                WorkPhase::Abort(cancellation) => {
                    return Ok(NextDispatchWork::Abort(cancellation));
                }
                WorkPhase::ToolCalls => return Ok(NextDispatchWork::ToolCalls),
                WorkPhase::BetweenSteps(position) => {
                    checked_step = Some(position);
                    if let Some(result) = self.give_way_if_needed(claim, position, adapters).await?
                    {
                        return Ok(NextDispatchWork::Settled(result));
                    }
                }
            }
        }
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn commit_dispatch_claim(
        &self,
        claim: &ClaimedAgentRun,
        request: &DestinationRequest,
        projection: &WirePayloadProjection,
    ) -> Result<Option<DispatchClaim>, CompleteAgentRunError> {
        let lease_seconds = self.agent_run_lease_seconds()?;
        let transaction = self
            .begin_serializable_project_command_transaction(&claim.project_scope)
            .await
            .map_err(complete_unavailable)?;
        let client = &transaction.client;
        // A refused claim that recorded a pause commits that pause.
        let paused = std::sync::atomic::AtomicBool::new(/*v*/ false);
        let claimed = async {
            let run = load_run_phase(client, claim).await?;
            let request = match request {
                DestinationRequest::Create(create)
                    if create.purpose == CreatePurpose::CompactionSummary =>
                {
                    return crate::agent_run_compaction::summary::commit_claim(
                        client, claim, &run, create, projection,
                    )
                    .await;
                }
                DestinationRequest::Create(create) if create.successor_of.is_some() => {
                    let assistance = read_assistance_record(&**client, &claim.project_scope)
                        .await
                        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
                    let route = crate::agent_run_work::route_facts(&run, assistance.as_ref());
                    let available = assistance.as_ref().map(|record| record.availability)
                        == Some(storyos_core::AssistanceAvailability::Available);
                    // The successor gates run again with the current authority and pause it.
                    if run.settled() || !available || storyos_core::admit_route(&route).is_err() {
                        return Ok(None);
                    }
                    if !crate::agent_run_successor_dispatch::same_request(
                        client, claim, &run, create, projection,
                    )
                    .await?
                    {
                        paused.store(/*val*/ true, std::sync::atomic::Ordering::Relaxed);
                        return Ok(None);
                    }
                    return crate::agent_run_successor_dispatch::commit(
                        client, claim, &run, projection,
                    )
                    .await;
                }
                DestinationRequest::Create(create) => create,
                DestinationRequest::Retrieve(retrieve) => {
                    return commit_retrieve(client, claim, &run, retrieve, projection).await;
                }
                DestinationRequest::Abort(abort) => {
                    return crate::agent_run_abort::commit(client, claim, &run, abort, projection)
                        .await;
                }
            };
            // A source that became restricted after the install check refuses the claim. The
            // next work phase refuses the install, and the decision request does not go out
            // with the summary.
            if run.later_request
                && crate::agent_run_compaction::source_restricted_now(
                    client,
                    claim,
                    &run.decision_position,
                )
                .await?
            {
                return Ok(None);
            }
            if run.settled()
                || run.attempt_id.is_some()
                || run.author_message != request.author_message
                || run.chapter_id.as_deref().unwrap_or_default() != request.chapter_id
                || crate::agent_run_steering::advance_before_request(
                    client,
                    claim,
                    &run.decision_position,
                    lease_seconds,
                )
                .await?
            {
                return Ok(None);
            }
            let assistance = read_assistance_record(&**client, &claim.project_scope)
                .await
                .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
            let CreateAdmission::Dispatch {
                rebuild,
                exposure_digest,
            } = admit_create(client, claim, &run, assistance.as_ref()).await?
            else {
                return Ok(None);
            };
            // A Tool Exposure that changed after the request was built refuses the claim. The
            // next work phase builds the request again with the current Exposure, so the Step
            // Snapshot and the declared functions are the Exposure that this claim saw.
            if exposure_digest != request.tool_exposure.digest() {
                return Ok(None);
            }
            let assistance = assistance.ok_or_else(|| {
                CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
                    "Dispatch requires current assistance admission",
                )))
            })?;
            let Some(model_attempt_id) = crate::agent_run_attempt::persist_uncertain_attempt(
                client,
                claim,
                &run,
                &assistance,
                rebuild.as_deref(),
                request,
                projection,
            )
            .await?
            else {
                return Ok(None);
            };
            if run.later_request {
                crate::agent_run_compaction::mark_installed(
                    client,
                    claim,
                    &run.decision_position,
                    &model_attempt_id,
                )
                .await?;
            }
            if let Some(dispatch) = rebuild.as_deref() {
                crate::agent_run_expiry::insert_recovery(
                    client,
                    claim,
                    run.conversation()?,
                    &dispatch.row,
                    Some(model_attempt_id.as_str()),
                )
                .await?;
            }
            Ok(Some(DispatchClaim { model_attempt_id }))
        }
        .await;
        match claimed {
            Ok(Some(dispatch)) => {
                transaction.commit().await.map_err(complete_unavailable)?;
                Ok(Some(dispatch))
            }
            Ok(None) if paused.load(std::sync::atomic::Ordering::Relaxed) => {
                transaction.commit().await.map_err(complete_unavailable)?;
                Ok(None)
            }
            Ok(None) => {
                let _rollback = transaction.rollback().await;
                Ok(None)
            }
            Err(error) => {
                let _rollback = transaction.rollback().await;
                Err(error)
            }
        }
    }

    /// Appends the events in order. An event with a known item ID replaces that item. The
    /// transaction runs outside SSI (ADR 0058). The locks of the fenced Run row and of the target
    /// Attempt row keep the fence check and the payload merge correct.
    #[tracing::instrument(skip_all, level = "debug")]
    async fn append_model_stream_events(
        &self,
        claim: &ClaimedAgentRun,
        dispatch: &DispatchClaim,
        events: &[NativeStreamItem],
        reference: Option<&ResponseReference>,
    ) -> Result<Option<StreamStop>, CompleteAgentRunError> {
        let transaction = self
            .begin_project_command_transaction(&claim.project_scope)
            .await
            .map_err(complete_unavailable)?;
        let appended = async {
            let run = match lock_run(&transaction.client, claim).await {
                Err(CompleteAgentRunError::StaleFence) => return Ok(Some(StreamStop::StaleFence)),
                loaded => loaded?,
            };
            let target = transaction
                .client
                .query_opt(
                    "SELECT COALESCE(payload->'items', 'null'::jsonb)::text FROM storyos.model_attempts
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND run_id = $3::text::uuid AND model_attempt_id = $4::text::uuid
                        AND attempt_role IN ('decision', 'successor', 'compaction')
                        AND decision_id IS NULL
                      FOR UPDATE",
                    &[
                        &claim.project_scope.owner_user_id.as_ref(),
                        &claim.project_scope.project_id.as_ref(),
                        &claim.run_id,
                        &dispatch.model_attempt_id,
                    ],
                )
                .await
                .map_err(complete_unavailable)?;
            let Some(target) = target else {
                return Ok(Some(StreamStop::StaleFence));
            };
            if run.status == "cancelled" {
                return Ok(Some(StreamStop::Cancelled(CommittedCancellation {
                    route: crate::model_registration::request_route(&transaction.client, claim)
                        .await?,
                    model_attempt_id: dispatch.model_attempt_id.clone(),
                    response_reference: None,
                    abort_attempt: RequestAttempt::New,
                })));
            }
            if run.settled() {
                return Ok(Some(StreamStop::StaleFence));
            }
            let committed_items =
                serde_json::from_str::<serde_json::Value>(&target.get::<_, String>(/*idx*/ 0))
                    .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
            // An unchanged write wakes Run Watches. Even without events, a first reference
            // needs a write and an absent or non-array item list needs repair.
            if events.is_empty() && reference.is_none() && committed_items.is_array() {
                return Ok(None);
            }
            let items = merge_items(committed_items, events);
            let first = storyos_core::FirstParagraphs::of(&crate::agent_run_preview::preview_items(
                Some(&items),
            ));
            let retained = reference.map(crate::agent_run_recovery::encode_retained_reference);
            transaction
                .client
                .execute(
                    "UPDATE storyos.model_attempts
                        SET payload = jsonb_set(payload, '{items}', $5::text::jsonb)
                              || CASE WHEN $6::text IS NULL THEN '{}'::jsonb
                                      ELSE jsonb_build_object(
                                        'retained_reference', $6::text::jsonb,
                                        'response_reference', $6::text::jsonb->>'reference_id')
                                 END
                              -- The time that is already stored wins.
                              || CASE WHEN $7 OR $8 THEN jsonb_build_object('first_paragraph_at',
                                   CASE WHEN $7 THEN jsonb_build_object('change', clock_timestamp())
                                        ELSE '{}'::jsonb END
                                   || CASE WHEN $8 THEN jsonb_build_object('message', clock_timestamp())
                                           ELSE '{}'::jsonb END
                                   || COALESCE(payload->'first_paragraph_at', '{}'::jsonb))
                                 ELSE '{}'::jsonb END
                      WHERE owner_user_id = $1::text::uuid
                        AND project_id = $2::text::uuid
                        AND run_id = $3::text::uuid
                        AND model_attempt_id = $4::text::uuid AND decision_id IS NULL",
                    &[
                        &claim.project_scope.owner_user_id.as_ref(),
                        &claim.project_scope.project_id.as_ref(),
                        &claim.run_id,
                        &dispatch.model_attempt_id,
                        &items.to_string(),
                        &retained.map(|value| value.to_string()),
                        &first.change,
                        &first.message,
                    ],
                )
                .await
                .map_err(complete_unavailable)?;
            Ok(None)
        }
        .await
        .map_err(contention);
        match appended {
            Ok(None) => {
                transaction
                    .commit()
                    .await
                    .map_err(|error| contention(complete_unavailable(error)))?;
                Ok(None)
            }
            stopped => {
                let _rollback = transaction.rollback().await;
                stopped
            }
        }
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn renew_agent_run_lease(
        &self,
        claim: &ClaimedAgentRun,
    ) -> Result<Option<std::time::Duration>, CompleteAgentRunError> {
        self.renew_agent_run_lease_row(claim).await
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn record(
        &self,
        claim: &ClaimedAgentRun,
        record: DispatchRecord<'_>,
    ) -> Result<(), CompleteAgentRunError> {
        let lease_seconds = self.agent_run_lease_seconds()?;
        let transaction = self
            .begin_serializable_project_command_transaction(&claim.project_scope)
            .await
            .map_err(complete_unavailable)?;
        let client = &transaction.client;
        let phase = async {
            let run = load_run_phase(client, claim).await?;
            let settled = WorkPhase::Done(CompleteAgentRun::AlreadySettled);
            let phase = match record {
                DispatchRecord::Refusal {
                    refusal,
                    request: DestinationRequest::Abort(abort),
                } if run.status == "cancelled" => {
                    crate::agent_run_abort::record_unsupported(client, claim, abort, refusal)
                        .await?;
                    WorkPhase::Hold("recovery")
                }
                DispatchRecord::Refusal { refusal, .. } => {
                    let capability = match refusal {
                        PreDispatchRefusal::CredentialUnavailable => {
                            "destination_credential_unavailable"
                        }
                        PreDispatchRefusal::UnsupportedRequest => "destination_request_unsupported",
                    };
                    if run.status == "cancelled" {
                        crate::agent_run_recovery::refuse_cancellation_duties(
                            client, claim, &run, capability,
                        )
                        .await?;
                        return Ok(settled);
                    }
                    if run.settled() {
                        return Ok(settled);
                    }
                    update_run(
                        client,
                        claim,
                        "refused",
                        Some(&serde_json::json!({
                            "kind": "execution_refused",
                            "capability": capability
                        })),
                        /*clear_lease*/ true,
                    )
                    .await?;
                    WorkPhase::Done(CompleteAgentRun::Settled)
                }
                DispatchRecord::Exchange {
                    claim: dispatch,
                    request: DestinationRequest::Create(request),
                    observation,
                } if request.purpose == CreatePurpose::CompactionSummary => {
                    if run.settled() {
                        return Ok(settled);
                    }
                    crate::agent_run_compaction::summary::record(
                        client,
                        claim,
                        &run,
                        dispatch,
                        observation,
                    )
                    .await?
                }
                DispatchRecord::Exchange {
                    claim: dispatch,
                    request: DestinationRequest::Create(request),
                    observation,
                } if request.successor_of.is_some() => {
                    if run.settled() {
                        return Ok(settled);
                    }
                    crate::agent_run_successor_dispatch::record(
                        client,
                        claim,
                        &run,
                        dispatch,
                        request,
                        observation,
                    )
                    .await?
                }
                DispatchRecord::Exchange {
                    claim: dispatch,
                    request: DestinationRequest::Create(request),
                    observation,
                } => {
                    if run.decision_id.is_some()
                        || run.attempt_id.as_deref() != Some(dispatch.model_attempt_id.as_str())
                    {
                        return Ok(settled);
                    }
                    if run.status == "cancelled" {
                        return crate::agent_run_recovery::record_cancelled_create(
                            client,
                            claim,
                            &run,
                            dispatch,
                            observation,
                        )
                        .await;
                    }
                    if run.settled() {
                        return Ok(settled);
                    }
                    crate::agent_run_create_dispatch::record_create(
                        client,
                        claim,
                        &run,
                        dispatch,
                        request,
                        observation,
                    )
                    .await?
                }
                DispatchRecord::Exchange {
                    claim: dispatch,
                    request: DestinationRequest::Abort(abort),
                    observation,
                } => {
                    crate::agent_run_abort::record(client, claim, dispatch, abort, observation)
                        .await?
                }
                DispatchRecord::Exchange {
                    request: DestinationRequest::Retrieve(_),
                    ..
                } if run.settled() && run.status != "cancelled" => return Ok(settled),
                DispatchRecord::Exchange {
                    claim: dispatch,
                    request: DestinationRequest::Retrieve(retrieve),
                    observation,
                } => match retrieve.purpose {
                    RetrievePurpose::OriginalResult => {
                        crate::agent_run_retrieval_dispatch::record_original_result(
                            client,
                            claim,
                            &run,
                            dispatch,
                            observation,
                        )
                        .await?
                    }
                    RetrievePurpose::LateResult => {
                        crate::agent_run_retrieval_dispatch::record_late_result(
                            client,
                            claim,
                            &run,
                            dispatch,
                            observation,
                        )
                        .await?;
                        WorkPhase::Hold("recovery")
                    }
                },
            };
            advance_steering(client, claim, lease_seconds, phase).await
        }
        .await;
        let phase = match phase {
            Ok(phase) => phase,
            Err(error) => {
                let _rollback = transaction.rollback().await;
                return Err(error);
            }
        };
        transaction.commit().await.map_err(complete_unavailable)?;
        if let WorkPhase::Hold(kind) = phase {
            hold_if_requested(kind).await;
        }
        Ok(())
    }
}

impl PostgresProjectReader {
    pub(crate) fn agent_run_lease_seconds(&self) -> Result<i64, CompleteAgentRunError> {
        i64::try_from(self.readable_export_lease_ttl.as_secs())
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))
    }
}

/// Marks a serialization failure or a deadlock as contention, so that the stream sink runs the
/// transaction again.
fn contention(error: CompleteAgentRunError) -> CompleteAgentRunError {
    let CompleteAgentRunError::Unavailable(source) = error else {
        return error;
    };
    let mut next: Option<&(dyn std::error::Error + 'static)> = Some(source.as_ref());
    while let Some(current) = next {
        if let Some(
            &tokio_postgres::error::SqlState::T_R_SERIALIZATION_FAILURE
            | &tokio_postgres::error::SqlState::T_R_DEADLOCK_DETECTED,
        ) = current
            .downcast_ref::<tokio_postgres::Error>()
            .and_then(tokio_postgres::Error::code)
        {
            return CompleteAgentRunError::Contended(source);
        }
        next = current.source();
    }
    CompleteAgentRunError::Unavailable(source)
}

async fn advance_steering(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    lease_seconds: i64,
    phase: WorkPhase,
) -> Result<WorkPhase, CompleteAgentRunError> {
    if let WorkPhase::Done(CompleteAgentRun::Settled) = phase
        && crate::agent_run_steering::advance(client, claim, lease_seconds).await?
    {
        return Ok(WorkPhase::Hold("steering"));
    }
    Ok(phase)
}

async fn commit_retrieve(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    request: &storyos_application::RetrieveRequest,
    projection: &WirePayloadProjection,
) -> Result<Option<DispatchClaim>, CompleteAgentRunError> {
    let role = match request.purpose {
        RetrievePurpose::OriginalResult => "retrieval",
        RetrievePurpose::LateResult => "late_retrieval",
    };
    let claimed = client
        .query_one(
            "SELECT count(*) FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND attempt_role = $4
                AND decision_position = $5::text::numeric",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &role,
                &run.decision_position,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get::<_, i64>(0);
    // The work phase decided with this admission. A change since then is changed work.
    let assistance = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    if claimed > 0
        || (run.settled() && run.status != "cancelled")
        || !crate::agent_run_work::grant_admitted(run)
        || !assistance
            .is_some_and(|record| crate::agent_run_retrieval::route_admitted(run, &record))
    {
        return Ok(None);
    }
    crate::agent_run_retrieval_dispatch::commit(client, claim, run, request, projection)
        .await
        .map(Some)
}

#[cfg(test)]
#[path = "model_gateway_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "stream_commit_contention_tests.rs"]
pub(crate) mod stream_commit_contention_tests;

#[cfg(test)]
#[path = "stream_commit_payload_tests.rs"]
mod stream_commit_payload_tests;
