use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    ClaimedAgentRun, ModelDispatchStore, NoContractFaults, StreamStop, complete_agent_run,
};
use storyos_core::{DeploymentDestination, NativeStreamItem, StreamItemRole, StreamItemState};
use tokio_postgres::NoTls;

use crate::statement_cache::Client;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run, queued_run};
use crate::shared_tests::stream_commit_contention::dispatched;

/// Cancels the claimed AgentRun, so that the Worker of its next claim does cancellation duties.
async fn cancelled(admin: &Client, claim: ClaimedAgentRun) -> ClaimedAgentRun {
    let fence_token = admin
        .query_one(
            "UPDATE storyos.agent_runs
                SET status = 'cancelled', claim_generation = claim_generation + 1,
                    fence_token = claim_generation + 1, wakeup_pending = true,
                    lease_expires_at = clock_timestamp()
              WHERE run_id = $1::text::uuid
          RETURNING fence_token",
            &[&claim.run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    ClaimedAgentRun {
        fence_token,
        ..claim
    }
}

/// Waits until a backend waits for a row lock that `holder` keeps.
async fn wait_for_lock_wait(admin: &Client, holder: i32) {
    loop {
        let waiting: bool = admin
            .query_one(
                "SELECT EXISTS (
                   SELECT 1 FROM pg_stat_activity
                    WHERE $1 = ANY(pg_blocking_pids(pid)))",
                &[&holder],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        if waiting {
            return;
        }
    }
}

/// A quiet commit checks cancellation and the fence. With or without events it locks the
/// Run before the Attempt. Real progress can overlap the cancellation duties of another Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stream_commit_beside_the_work_of_another_run_commits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, streaming) =
        queued_run(&store, "5c1", DeploymentDestination::HostFakeToolLoop).await;
    let other = Admission {
        message: "Cancel this run.",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "5c2")
    .await;
    let streaming = claim_run(&admin, scope.clone(), streaming).await;
    let other = claim_run(&admin, scope, other).await;
    let dispatch = dispatched(&store, &streaming).await;
    let other_dispatch = dispatched(&store, &other).await;
    let current = cancelled(&admin, other.clone()).await;
    let quiet = async |claim: &ClaimedAgentRun| {
        store
            .append_model_stream_events(claim, &other_dispatch, &[], /*reference*/ None)
            .await
            .unwrap()
    };
    assert_eq!(quiet(&other).await, Some(StreamStop::StaleFence));
    assert!(matches!(
        quiet(&current).await,
        Some(StreamStop::Cancelled(_))
    ));

    // The stream commit reads its Run, then waits for the Attempt row that `holder` locks.
    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL").unwrap();
    let (holder, connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    let holder = crate::statement_cache::Client::new(holder);
    tokio::spawn(connection);
    let holder_pid: i32 = holder
        .query_one("SELECT pg_backend_pid()", &[])
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let events = [NativeStreamItem {
        item_id: "1".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Provisional,
        text: Some("Guard".to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    }];
    for batch in [&events[..], &[]] {
        holder.batch_execute("BEGIN").await.unwrap();
        holder
            .execute(
                "SELECT 1 FROM storyos.model_attempts
                  WHERE model_attempt_id = $1::text::uuid FOR UPDATE",
                &[&dispatch.model_attempt_id],
            )
            .await
            .unwrap();
        let (appended, ()) = tokio::join!(
            store.append_model_stream_events(&streaming, &dispatch, batch, /*reference*/ None),
            async {
                tokio::time::timeout(
                    std::time::Duration::from_secs(10),
                    wait_for_lock_wait(&admin, holder_pid),
                )
                .await
                .expect("the stream commit must wait for its Attempt");
                // The Run must already be locked when the commit waits for the Attempt.
                let unlocked = admin.query_opt(
                    "SELECT 1 FROM storyos.agent_runs WHERE run_id = $1::text::uuid FOR UPDATE SKIP LOCKED",
                    &[&streaming.run_id],
                ).await.unwrap();
                assert!(unlocked.is_none());
                if !batch.is_empty() {
                    complete_agent_run(
                        &store,
                        &FakeDestination,
                        &NoContractFaults,
                        &RuntimeClock,
                        &current,
                    )
                    .await
                    .unwrap();
                }
                holder.batch_execute("COMMIT").await.unwrap();
            }
        );
        assert_eq!(appended.unwrap(), None);
    }
    let items = json_of(
        &admin,
        "SELECT payload->>'items' FROM storyos.model_attempts
              WHERE model_attempt_id = $1::text::uuid",
        &[&dispatch.model_attempt_id],
    )
    .await;
    assert_eq!(items[0]["text"], "Guard");
}
