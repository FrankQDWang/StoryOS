use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::json;
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunWorkStore, BackgroundWork, CompleteAgentRun, CompleteAgentRunError, DestinationRequest,
    ModelProviderAdapter, ModelStreamSink, NoContractFaults, Observation, PreDispatchRefusal,
    PreparedRequest, complete_agent_run,
};
use tracing_subscriber::fmt::writer::MakeWriterExt;

use crate::shared_tests::agent_run_finish_rule::calls;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::rename;
use crate::shared_tests::command_sequence_background_run::claim_in_project;
use crate::shared_tests::command_sequence_structure::update_chapter;
use crate::shared_tests::command_sequence_support::{CommandCall, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::{project, start};
use crate::shared_tests::memory_capture_loop::{record, script, settlement};
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run, dispatch_evidence};
use crate::shared_tests::stream_commit_contention::dispatched;

/// Count the exchanges with the fake destination across claims.
#[derive(Default)]
struct Capture {
    exchanges: AtomicUsize,
}

impl ModelProviderAdapter for Capture {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        self.exchanges.fetch_add(1, Ordering::SeqCst);
        FakeDestination.exchange(prepared, sink).await
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_lock_wait_keeps_the_capture_queued_but_permits_the_author_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (other, gate) = stores().await;
    let (scope, chapter, source) = project(&store, &admin, "a98").await;
    let (waiting, waiting_chapter, new_source) = project(&store, &admin, "d2b").await;
    let input = script(&[
        (
            "read_chapter",
            json!({"chapter": 1, "first_block": null, "last_block": null}),
        ),
        record(json!([{"type": "character", "title": "Lin", "text": "Lin rows."}])),
    ]);
    let capture = start(&store, &scope, &source, &input).await.unwrap();
    let active = claim_in_project(&store, &scope).await.unwrap();
    assert_eq!(active.run_id, capture.run_id);
    // One expired claim has an accepted Create. The other has no Attempt yet.
    dispatched(&store, &active).await;
    admin
        .execute(
            "UPDATE storyos.agent_runs SET lease_expires_at = clock_timestamp()
          WHERE run_id = $1::text::uuid",
            &[&capture.run_id],
        )
        .await
        .unwrap();
    let fresh = start(&store, &waiting, &new_source, &script(&[record(json!([]))]))
        .await
        .unwrap();
    let expired = claim_run(&admin, waiting.clone(), fresh.run_id.clone()).await;
    let author = Admission::default()
        .admit(&store, &scope, &chapter, "a99")
        .await;
    let command = rename(&store, &waiting, 0xa9a5, &waiting_chapter, "Harbor").await;
    let model = Capture::default();
    during_command_wait(&store, &gate, &command, async {
        let claim = claim_in_project(&store, &scope).await.unwrap();
        assert_eq!(claim.run_id, author);
        complete_agent_run(
            &store,
            &FakeDestination,
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        assert_eq!(dispatch_evidence(&admin, &author).await.status, "completed");

        let first = claim_in_project(&store, &waiting).await.unwrap();
        assert_eq!(first.run_id, fresh.run_id);

        // The earlier Worker lost its fence after its last decision. Only the
        // current owner can return the Run to the queue and report the delay.
        let reports = Arc::new(AtomicUsize::new(0));
        let count = reports.clone();
        let writer = (move || {
            count.fetch_add(1, Ordering::SeqCst);
            std::io::sink()
        })
        .with_filter(|metadata| metadata.target().ends_with("::agent_run_give_way"));
        let subscriber = tracing_subscriber::fmt().with_writer(writer).finish();
        let _events = tracing::subscriber::set_default(subscriber);
        let lost = store
            .give_way_if_needed(&expired, /*position*/ 0, FakeDestination::ADAPTERS)
            .await;
        assert!(matches!(lost, Err(CompleteAgentRunError::StaleFence)), "{lost:?}");
        assert_eq!(reports.load(Ordering::SeqCst), 0);
        let result = complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &first)
            .await
            .unwrap();
        assert_eq!(result, CompleteAgentRun::DeferredForCommand);
        assert_eq!(reports.load(Ordering::SeqCst), 1);
        assert_eq!(model.exchanges.load(Ordering::SeqCst), 0);
        let evidence = dispatch_evidence(&admin, &fresh.run_id).await;
        assert_eq!(
            (evidence.status.as_str(), evidence.model_attempts),
            ("queued", 0)
        );
        assert!(claim_in_project(&store, &waiting).await.is_none());

        let recovered = claim_in_project(&store, &scope).await.unwrap();
        assert_eq!(recovered.run_id, capture.run_id);
        let result =
            complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &recovered)
                .await
                .unwrap();
        assert_eq!(result, CompleteAgentRun::DeferredForCommand);
        let settled = calls(&admin, &capture.run_id).await;
        assert_eq!(settled.len(), 1);
        assert_eq!(settled[0][2], "settled");
        let row = json_of(
            &admin,
            "SELECT jsonb_build_array(status, active_decision_position, lease_expires_at IS NULL)::text
               FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&capture.run_id],
        ).await;
        assert_eq!(row, json!(["queued", 1, true]));
        assert_eq!(model.exchanges.load(Ordering::SeqCst), 1);
        assert!(claim_in_project(&store, &scope).await.is_none());
    })
    .await;

    // An unmarked wait of the same role must not stop the next step.
    during_unmarked_wait(&other, &gate, async {
        let resumed = claim_in_project(&store, &scope).await.unwrap();
        assert_eq!(resumed.run_id, capture.run_id);
        complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &resumed)
            .await
            .unwrap();
        assert_eq!(model.exchanges.load(Ordering::SeqCst), 2);
        let first = claim_in_project(&store, &waiting).await.unwrap();
        assert_eq!(first.run_id, fresh.run_id);
        complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &first)
            .await
            .unwrap();
    })
    .await;
    assert_eq!(model.exchanges.load(Ordering::SeqCst), 3);
    assert_eq!(
        dispatch_evidence(&admin, &fresh.run_id).await.status,
        "completed"
    );
    assert_eq!(
        settlement(&admin, &capture.run_id).await,
        json!([
            "completed",
            "settled",
            "observations_recorded",
            null,
            [[1, "character", "Lin", "Lin rows.", "waiting"]]
        ])
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_wait_between_claims_delays_only_the_next_background_request() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (_, gate) = stores().await;
    let (scope, chapter, source) = project(&store, &admin, "6ae").await;
    let input = script(&[
        (
            "read_chapter",
            json!({"chapter": 1, "first_block": null, "last_block": null}),
        ),
        record(json!([])),
    ]);
    let capture = start(&store, &scope, &source, &input).await.unwrap();
    let command = rename(&store, &scope, 0x6af5, &chapter, "West pier").await;
    let model = Capture::default();
    let active = claim_in_project(&store, &scope).await.unwrap();
    assert_eq!(active.run_id, capture.run_id);
    dispatched(&store, &active).await;
    during_command_wait(&store, &gate, &command, async {
        let result = complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &active)
            .await
            .unwrap();
        assert_eq!(result, CompleteAgentRun::DeferredForCommand);
        assert_eq!(model.exchanges.load(Ordering::SeqCst), 1);
    })
    .await;
    let next = claim_in_project(&store, &scope).await.unwrap();
    assert_eq!(next.run_id, capture.run_id);
    complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &next)
        .await
        .unwrap();
    assert_eq!(model.exchanges.load(Ordering::SeqCst), 2);
    assert_eq!(
        settlement(&admin, &capture.run_id).await,
        json!(["completed", "settled", "no_observation", null, []])
    );
}

/// Hold the Challenge until the action ends. Let the command finish before the next claim.
async fn during_command_wait(
    store: &crate::PostgresProjectReader,
    gate: &crate::statement_cache::Client,
    command: &CommandCall<storyos_application::UpdateChapterInput>,
    action: impl Future<Output = ()>,
) {
    gate.batch_execute("BEGIN").await.unwrap();
    gate.query_one(
        "SELECT 1 FROM storyos.project_command_challenges
          WHERE project_id = $1::text::uuid AND idempotency_key = $2::text::uuid FOR UPDATE",
        &[
            &command.envelope.project_scope.project_id.as_ref(),
            &command.envelope.challenge_binding.idempotency_key,
        ],
    )
    .await
    .unwrap();
    let submit = update_chapter(store, command);
    let during_wait = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while store.background_work().await.unwrap() == BackgroundWork::Ready {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the command must wait for the Challenge row");
        action.await;
        gate.batch_execute("ROLLBACK").await.unwrap();
    };
    let (result, ()) = tokio::join!(submit, during_wait);
    result.unwrap();
}

/// Start an ordinary runtime lock wait before the action and release it after the action.
async fn during_unmarked_wait(
    store: &crate::PostgresProjectReader,
    gate: &crate::statement_cache::Client,
    action: impl Future<Output = ()>,
) {
    let waiter = store.connect().await.unwrap();
    let pid: i32 = waiter
        .query_one("SELECT pg_backend_pid()", &[])
        .await
        .unwrap()
        .get(0);
    gate.batch_execute("BEGIN").await.unwrap();
    let key: i32 = gate
        .query_one(
            "SELECT pg_backend_pid(), pg_advisory_xact_lock(pg_backend_pid())",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let (wait, ()) = tokio::join!(
        async {
            waiter
                .query_one("SELECT pg_advisory_xact_lock($1::int)", &[&key])
                .await
        },
        async {
            tokio::time::timeout(Duration::from_secs(10), async {
                while !gate
                    .query_one(
                        "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1))",
                        &[&pid],
                    )
                    .await
                    .unwrap()
                    .get::<_, bool>(0)
                {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the other session must wait for the lock");
            action.await;
            gate.batch_execute("ROLLBACK").await.unwrap();
        }
    );
    wait.unwrap();
}
