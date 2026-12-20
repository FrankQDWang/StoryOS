use std::sync::Mutex;

use crate::statement_cache::Client;
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError, ContractFaultObserver,
    ContractFaultPoint, DestinationRequest, ModelProviderAdapter, ModelResponse, ModelStreamSink,
    ModelUsage, NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest,
    complete_agent_run,
};
use storyos_core::{DeploymentDestination, NativeStreamItem, StreamItemRole, StreamItemState};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{
    DispatchEvidence, RuntimeClock, claim_run, dispatch_evidence, queued_run,
};

#[derive(Clone, Debug, PartialEq)]
struct ExchangeProbe {
    claimed_attempts: i64,
    run_locked: bool,
}

#[derive(Default)]
struct RecordedPoints(Mutex<Vec<ContractFaultPoint>>);

impl ContractFaultObserver for RecordedPoints {
    async fn reached(&self, point: ContractFaultPoint) {
        self.0.lock().unwrap().push(point);
    }
}

enum Probe {
    Refuse,
    InspectBeforeExchange,
    TakeOverBeforeExchange,
    CancelBeforeExchange,
    StreamTwoBatches,
}

/// Wraps the fake adapter and acts on the database at a deterministic point of the sequence.
struct ProbingDestination<'a> {
    admin: &'a Client,
    run_id: String,
    probe: Probe,
    seen: Mutex<Vec<ExchangeProbe>>,
    streamed: Mutex<Option<serde_json::Value>>,
}

impl ModelProviderAdapter for ProbingDestination<'_> {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        if matches!(self.probe, Probe::Refuse) {
            return Err(PreDispatchRefusal::CredentialUnavailable);
        }
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        match self.probe {
            Probe::Refuse => unreachable!("a refused request has no exchange"),
            // The probe streams the first RunStep. The fake answers the later RunSteps.
            Probe::StreamTwoBatches if self.streamed.lock().unwrap().is_none() => {
                let item = |item_id: &str, state, text: &str| NativeStreamItem {
                    item_id: item_id.to_owned(),
                    role: StreamItemRole::Assistant,
                    state,
                    text: Some(text.to_owned()),
                    summary: None,
                    call_id: None,
                    arguments: None,
                    refusal: None,
                    native_type: None,
                    name: None,
                };
                let first = [
                    item("1", StreamItemState::Provisional, "Guard"),
                    item("3", StreamItemState::Provisional, "Hold"),
                ];
                let second = [
                    item("1", StreamItemState::Complete, "Guard the voice"),
                    item("2", StreamItemState::Complete, "Keep it"),
                ];
                sink.append(&first).await;
                sink.append(&second).await;
                let streamed: String = self
                    .admin
                    .query_one(
                        "SELECT payload->>'items' FROM storyos.model_attempts
                          WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                            AND decision_position = 0",
                        &[&self.run_id],
                    )
                    .await
                    .unwrap()
                    .get(0);
                *self.streamed.lock().unwrap() = serde_json::from_str(&streamed).ok();
                return Observation::Terminal(ModelResponse {
                    state: storyos_core::StreamItemState::Complete,
                    items: second.to_vec(),
                    usage: ModelUsage::Unknown,
                    cache_use: storyos_application::CacheUse::Unknown,
                    response_reference: None,
                });
            }
            Probe::InspectBeforeExchange => {
                let claimed_attempts = self
                    .admin
                    .query_one(
                        "SELECT count(*) FROM storyos.model_attempts
                          WHERE run_id = $1::text::uuid
                            AND dispatch_state = 'uncertain'
                            AND outbound_disclosure_event_id IS NOT NULL
                            AND wire_payload_projection_id IS NOT NULL",
                        &[&self.run_id],
                    )
                    .await
                    .unwrap()
                    .get(0);
                let run_locked = self
                    .admin
                    .query_opt(
                        "SELECT 1 FROM storyos.agent_runs
                          WHERE run_id = $1::text::uuid FOR UPDATE NOWAIT",
                        &[&self.run_id],
                    )
                    .await
                    .is_err();
                self.seen.lock().unwrap().push(ExchangeProbe {
                    claimed_attempts,
                    run_locked,
                });
            }
            Probe::CancelBeforeExchange => {
                self.admin
                    .execute(
                        "UPDATE storyos.agent_runs
                            SET status = 'cancelled', fence_token = fence_token + 1,
                                lease_expires_at = NULL, wakeup_pending = true
                          WHERE run_id = $1::text::uuid AND status = 'claimed'",
                        &[&self.run_id],
                    )
                    .await
                    .unwrap();
            }
            Probe::StreamTwoBatches => {}
            Probe::TakeOverBeforeExchange => {
                self.admin
                    .execute(
                        "UPDATE storyos.agent_runs
                            SET claim_generation = claim_generation + 1,
                                fence_token = claim_generation + 1
                          WHERE run_id = $1::text::uuid",
                        &[&self.run_id],
                    )
                    .await
                    .unwrap();
            }
        }
        FakeDestination.exchange(prepared, sink).await
    }
}

/// Admits one fake-model AgentRun on a new chapter, then claims it with a known fence. The lease
/// is already expired, so a later Worker can drain a Run that a test leaves claimed.
async fn claimed_run(
    store: &PostgresProjectReader,
    admin: &Client,
    prefix: &str,
) -> ClaimedAgentRun {
    let (scope, _, run_id) =
        queued_run(store, prefix, DeploymentDestination::HostFakeToolLoop).await;
    claim_run(admin, scope, run_id).await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn prepare_refusal_records_no_dispatch_evidence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed_run(&store, &admin, "b91").await;
    let destination = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::Refuse,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };
    let points = RecordedPoints::default();

    let result = complete_agent_run(&store, &destination, &points, &RuntimeClock, &claim).await;

    assert_eq!(
        (result.ok(), points.0.into_inner().unwrap()),
        (Some(CompleteAgentRun::AlreadySettled), Vec::new())
    );
    assert_eq!(
        dispatch_evidence(&admin, &claim.run_id).await,
        DispatchEvidence {
            status: "refused".to_owned(),
            settlement: Some(
                r#"{"kind": "execution_refused", "capability": "destination_credential_unavailable"}"#
                    .to_owned()
            ),
            model_attempts: 0,
            disclosure_events: 0,
            destination_manifests: 0,
            items: None,
            decision_id: None,
        }
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn dispatch_claim_commits_before_an_exchange_with_no_open_transaction() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed_run(&store, &admin, "b92").await;
    let destination = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::InspectBeforeExchange,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };
    let points = RecordedPoints::default();

    let result = complete_agent_run(&store, &destination, &points, &RuntimeClock, &claim).await;

    assert_eq!(
        (
            result.ok(),
            destination.seen.into_inner().unwrap(),
            points.0.into_inner().unwrap()
        ),
        (
            Some(CompleteAgentRun::Settled),
            // The `finish` RunStep claims and commits one Attempt, and its `finish` call ends the
            // Run (ADR 0111).
            vec![ExchangeProbe {
                claimed_attempts: 1,
                run_locked: false,
            }],
            vec![
                ContractFaultPoint::DispatchClaimed,
                ContractFaultPoint::StreamCommitted,
                ContractFaultPoint::ToolCallsCommitted,
            ],
        )
    );
    let evidence = dispatch_evidence(&admin, &claim.run_id).await;
    assert_eq!(
        (
            evidence.status.as_str(),
            evidence.model_attempts,
            evidence.disclosure_events,
            evidence.decision_id.is_some()
        ),
        ("completed", 1, 1, true)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn stale_run_lease_fence_rejects_the_observation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed_run(&store, &admin, "b93").await;
    let destination = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::TakeOverBeforeExchange,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };
    let points = RecordedPoints::default();

    let result = complete_agent_run(&store, &destination, &points, &RuntimeClock, &claim).await;

    assert!(matches!(result, Err(CompleteAgentRunError::StaleFence)));
    assert_eq!(
        points.0.into_inner().unwrap(),
        vec![ContractFaultPoint::DispatchClaimed]
    );
    assert_eq!(
        dispatch_evidence(&admin, &claim.run_id).await,
        DispatchEvidence {
            status: "claimed".to_owned(),
            settlement: None,
            model_attempts: 1,
            disclosure_events: 1,
            destination_manifests: 1,
            items: Some("[]".to_owned()),
            decision_id: None,
        }
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_new_claim_of_a_cancelled_run_sends_one_abort_through_the_same_sequence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed_run(&store, &admin, "b94").await;
    let destination = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::CancelBeforeExchange,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };
    let fenced_points = RecordedPoints::default();
    let fenced =
        complete_agent_run(&store, &destination, &fenced_points, &RuntimeClock, &claim).await;
    let fence_token = admin
        .query_one(
            "UPDATE storyos.agent_runs
                SET claim_generation = claim_generation + 1,
                    fence_token = claim_generation + 1,
                    lease_expires_at = clock_timestamp()
              WHERE run_id = $1::text::uuid AND status = 'cancelled' AND wakeup_pending
          RETURNING fence_token",
            &[&claim.run_id],
        )
        .await
        .unwrap()
        .get(0);
    let cancelled_claim = ClaimedAgentRun {
        fence_token,
        ..claim.clone()
    };
    let points = RecordedPoints::default();

    let result = complete_agent_run(
        &store,
        &FakeDestination,
        &points,
        &RuntimeClock,
        &cancelled_claim,
    )
    .await;

    let page = store
        .agent_trace_steps(&claim.project_scope, &claim.run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let [original, duty] = page.attempts.as_slice() else {
        panic!("expected the original Attempt and its Abort");
    };
    assert_eq!(
        (
            duty.role.as_str(),
            duty.related_attempt_id.as_ref(),
            duty.observation.as_deref()
        ),
        ("abort", Some(&original.attempt_id), Some("acknowledged"))
    );
    assert_eq!(original.output.state(), "unknown");
    let abort = admin
        .query_one(
            "SELECT count(*), count(DISTINCT abort.outbound_disclosure_event_id),
                    min(abort.payload->>'result'),
                    bool_and(abort.payload->>'original_model_attempt_id'
                             = decision.model_attempt_id::text),
                    bool_and(run.wakeup_pending)
               FROM storyos.model_attempts AS abort
               JOIN storyos.model_attempts AS decision
                 ON decision.run_id = abort.run_id AND decision.attempt_role = 'decision'
               JOIN storyos.agent_runs AS run ON run.run_id = abort.run_id
              WHERE abort.run_id = $1::text::uuid AND abort.attempt_role = 'abort'",
            &[&claim.run_id],
        )
        .await
        .unwrap();
    assert!(matches!(fenced, Err(CompleteAgentRunError::StaleFence)));
    assert_eq!(
        (
            fenced_points.0.into_inner().unwrap(),
            result.ok(),
            points.0.into_inner().unwrap(),
            abort.get::<_, i64>(0),
            abort.get::<_, i64>(1),
            abort.get::<_, Option<String>>(2),
            abort.get::<_, Option<bool>>(3),
            abort.get::<_, Option<bool>>(4),
        ),
        (
            vec![ContractFaultPoint::DispatchClaimed],
            Some(CompleteAgentRun::AlreadySettled),
            vec![ContractFaultPoint::DispatchClaimed],
            1,
            1,
            Some("acknowledged".to_owned()),
            Some(true),
            Some(false),
        )
    );
    assert_eq!(
        dispatch_evidence(&admin, &claim.run_id).await,
        DispatchEvidence {
            status: "cancelled".to_owned(),
            settlement: None,
            model_attempts: 2,
            disclosure_events: 2,
            destination_manifests: 1,
            items: Some("[]".to_owned()),
            decision_id: None,
        }
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn stream_batches_keep_earlier_items_and_replace_by_item_id() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed_run(&store, &admin, "b95").await;
    let destination = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::StreamTwoBatches,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };
    let points = RecordedPoints::default();

    let result = complete_agent_run(&store, &destination, &points, &RuntimeClock, &claim).await;

    let page = store
        .agent_trace_steps(&claim.project_scope, &claim.run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let output = &page.attempts[0].output;
    assert_eq!(
        (output.state(), output.items, output.unconfirmed_items),
        ("stored", Some(2), Some(1))
    );

    // The settled items, and the stream items that the terminal response does not have (#2176).
    let persisted: String = admin
        .query_one(
            "SELECT jsonb_build_array(payload->'items', payload->'unconfirmed_stream_items')::text
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                AND decision_position = 0",
            &[&claim.run_id],
        )
        .await
        .unwrap()
        .get(0);
    let item = |item_id: &str, state: &str, text: &str| {
        serde_json::json!({
            "item_id": item_id, "role": "assistant", "state": state, "phase": state,
            "text": text, "summary": null, "call_id": null, "arguments": null,
            "refusal": null, "native_type": null, "name": null
        })
    };
    let kept = serde_json::json!([
        item("1", "complete", "Guard the voice"),
        item("3", "provisional", "Hold"),
        item("2", "complete", "Keep it"),
    ]);
    let settled = serde_json::json!([
        [
            item("1", "complete", "Guard the voice"),
            item("2", "complete", "Keep it")
        ],
        [item("3", "provisional", "Hold")],
    ]);
    assert_eq!(
        (
            result.ok(),
            destination.streamed.into_inner().unwrap(),
            serde_json::from_str::<serde_json::Value>(&persisted).ok(),
            points.0.into_inner().unwrap(),
        ),
        (
            // The text of the first RunStep gives the next RunStep, whose `finish` call counts.
            Some(CompleteAgentRun::Settled),
            Some(kept),
            Some(settled),
            vec![
                ContractFaultPoint::DispatchClaimed,
                ContractFaultPoint::StreamCommitted,
                ContractFaultPoint::StreamCommitted,
                ContractFaultPoint::DispatchClaimed,
                ContractFaultPoint::StreamCommitted,
                ContractFaultPoint::ToolCallsCommitted,
            ],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_refused_cancellation_duty_ends_the_cancelled_claim() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed_run(&store, &admin, "b96").await;
    let cancelling = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::CancelBeforeExchange,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };
    let fenced = complete_agent_run(
        &store,
        &cancelling,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await;
    let fence_token = admin
        .query_one(
            "UPDATE storyos.agent_runs
                SET claim_generation = claim_generation + 1,
                    fence_token = claim_generation + 1,
                    lease_expires_at = clock_timestamp()
              WHERE run_id = $1::text::uuid AND status = 'cancelled' AND wakeup_pending
          RETURNING fence_token",
            &[&claim.run_id],
        )
        .await
        .unwrap()
        .get(0);
    let refusing = ProbingDestination {
        admin: &admin,
        run_id: claim.run_id.clone(),
        probe: Probe::Refuse,
        seen: Mutex::default(),
        streamed: Mutex::default(),
    };

    let result = complete_agent_run(
        &store,
        &refusing,
        &NoContractFaults,
        &RuntimeClock,
        &ClaimedAgentRun {
            fence_token,
            ..claim.clone()
        },
    )
    .await;

    let row = admin
        .query_one(
            "SELECT run.wakeup_pending, attempt.payload->>'cancellation_duties_refused',
                    (SELECT count(*) FROM storyos.model_attempts AS abort
                      WHERE abort.run_id = run.run_id AND abort.attempt_role = 'abort')
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS attempt
                 ON attempt.run_id = run.run_id AND attempt.attempt_role = 'decision'
              WHERE run.run_id = $1::text::uuid",
            &[&claim.run_id],
        )
        .await
        .unwrap();
    assert!(matches!(fenced, Err(CompleteAgentRunError::StaleFence)));
    assert_eq!(
        (
            result.ok(),
            row.get::<_, bool>(0),
            row.get::<_, Option<String>>(1),
            row.get::<_, i64>(2),
        ),
        (
            Some(CompleteAgentRun::AlreadySettled),
            false,
            Some("destination_credential_unavailable".to_owned()),
            0,
        )
    );
}
