use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::json;
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunWorkStore, BackgroundWork, DestinationRequest, ModelProviderAdapter, ModelStreamSink,
    NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest, RefusableCommandError,
    complete_agent_run,
};
use tokio::sync::Notify;

use crate::shared_tests::agent_run_finish_rule::calls;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_background_run::claim_in_project;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::{project, start};
use crate::shared_tests::memory_capture_loop::{record, script, settlement};
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};

/// Hold the first exchange of a capture until the Project command waits on its Challenge.
#[derive(Default)]
struct Capture {
    exchanges: AtomicUsize,
    started: Notify,
    release: Notify,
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
        if self.exchanges.fetch_add(1, Ordering::SeqCst) == 0 {
            self.started.notify_one();
            self.release.notified().await;
        }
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
    let author = Admission::default()
        .admit(&store, &scope, &chapter, "a99")
        .await;
    let command = Admission::default()
        .issued(&store, &scope, &chapter, "a9a")
        .await;

    gate.batch_execute("BEGIN").await.unwrap();
    gate.query_one(
        "SELECT 1 FROM storyos.project_command_challenges
          WHERE project_id = $1::text::uuid AND idempotency_key = $2::text::uuid FOR UPDATE",
        &[
            &scope.project_id.as_ref(),
            &command.envelope.challenge_binding.idempotency_key,
        ],
    )
    .await
    .unwrap();
    let model = Capture::default();
    let submit = async {
        model.started.notified().await;
        store
            .create_agent_run(&command.envelope, &command.input)
            .await
    };
    let during_wait = async {
        let release = async {
            tokio::time::timeout(Duration::from_secs(10), async {
                while store.background_work().await.unwrap() == BackgroundWork::Ready {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the command must wait for the Challenge row");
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
            model.release.notify_one();
        };
        let (result, ()) = tokio::join!(
            complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &active),
            release,
        );
        result.unwrap();
        let queued = || async {
            let row = json_of(
                &admin,
                "SELECT jsonb_build_array(status, active_decision_position, lease_expires_at IS NULL)::text
                   FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
                &[&capture.run_id],
            ).await;
            assert_eq!(row, json!(["queued", 1, true]));
            assert_eq!(model.exchanges.load(Ordering::SeqCst), 1);
            assert!(claim_in_project(&store, &scope).await.is_none());
        };
        queued().await;
        let first = calls(&admin, &capture.run_id).await;
        assert_eq!(first.len(), 1);
        assert_eq!(first[0][2], "settled");

        // Recreate a lost claim at this same boundary. Recovery can take the lease, but it
        // must release the claim again without a second exchange while the command waits.
        let expired = claim_run(&admin, scope.clone(), capture.run_id.clone()).await;
        let recovered = claim_in_project(&store, &scope).await.unwrap();
        assert_eq!(recovered.run_id, capture.run_id);
        assert_eq!(recovered.fence_token, expired.fence_token + 1);
        complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &recovered)
            .await
            .unwrap();
        queued().await;
        gate.batch_execute("ROLLBACK").await.unwrap();
    };
    let (result, ()) = tokio::join!(submit, during_wait);
    // The author Run can settle after the waiting command took its snapshot. Retry that
    // contention refusal once with the same Challenge and key.
    match result {
        Err(RefusableCommandError::RefusedBeforeAdmission(
            storyos_core::CreateAgentRunRefusal::ConversationBusy,
        )) => store
            .create_agent_run(&command.envelope, &command.input)
            .await
            .unwrap(),
        result => result.unwrap(),
    };

    // An unmarked wait of the same role must not stop the next step.
    during_unmarked_wait(&other, &gate, async {
        assert_eq!(
            store.background_work().await.unwrap(),
            BackgroundWork::Ready
        );
        let next = claim_in_project(&store, &scope).await.unwrap();
        assert_eq!(next.run_id, command.input.run_id);
        let resumed = claim_in_project(&store, &scope).await.unwrap();
        assert_eq!(resumed.run_id, capture.run_id);
        complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &resumed)
            .await
            .unwrap();
    })
    .await;
    assert_eq!(model.exchanges.load(Ordering::SeqCst), 2);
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
