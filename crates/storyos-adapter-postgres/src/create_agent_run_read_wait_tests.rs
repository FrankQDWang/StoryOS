//! The waits of one Run read on a connection that has each statement prepared, and the error of
//! a group of reads that go together (#2117).

use std::sync::{Arc, Mutex};

use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, CreateAgentRunError, ProjectScope,
};
use storyos_core::{AgentRunStatus, DeploymentDestination};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::message_counting_proxy::{SentMessages, message_counting_proxy};
use crate::shared_tests::model_gateway::{Admission, assisted_chapter, queued_run_offering};
use crate::statement_cache::waits::counted;

/// A store whose connections go through a new counting proxy.
fn counted_store() -> (PostgresProjectReader, Arc<Mutex<SentMessages>>) {
    let (proxy_url, messages) = message_counting_proxy(
        &std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
    );
    (PostgresProjectReader::new(proxy_url), messages)
}

/// Reads the Run `run_id` one time to prepare each statement on the connection of a new counting
/// store, then reads it again. Gives the client messages and the waits of the second read.
async fn counted_read(scope: &ProjectScope, run_id: &str) -> (SentMessages, usize) {
    let (store, messages) = counted_store();
    let current = AgentRunReadSelection::Current;
    let first = store.read_agent_run(scope, run_id, &current).await.unwrap();
    *messages.lock().unwrap() = SentMessages::default();
    let (second, waits) = counted(store.read_agent_run(scope, run_id, &current)).await;
    assert_eq!(second.unwrap(), first);
    (std::mem::take(&mut *messages.lock().unwrap()), waits)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_completed_run_with_an_answer_waits_6_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let (scope, _chapter_id, run_id) = queued_run_offering(&store, "a05", tool_loop, None).await;
    crate::shared_tests::agent_run_finish_rule::complete(&store, &admin, &scope, &run_id).await;

    let sent = counted_read(&scope, &run_id).await;

    assert_eq!(
        sent,
        (
            SentMessages {
                round_trips: 22,
                simple_queries: 2,
                parsed: Vec::new(),
                executes: 20,
            },
            6
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_run_with_a_suggestion_and_tool_calls_waits_6_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let (scope, chapter_id, first) =
        queued_run_offering(&store, "a06", tool_loop.clone(), None).await;
    crate::shared_tests::agent_run_propose_edit::complete(&store, &admin, &scope, &first).await;
    let run_id = Admission {
        destination: tool_loop,
        message: REVISE,
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "a08")
    .await;
    crate::shared_tests::agent_run_propose_edit::complete(&store, &admin, &scope, &run_id).await;

    let sent = counted_read(&scope, &run_id).await;

    assert_eq!(
        sent,
        (
            SentMessages {
                round_trips: 24,
                simple_queries: 2,
                parsed: Vec::new(),
                executes: 22,
            },
            6
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_first_read_of_the_first_group_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let (scope, _chapter_id) = assisted_chapter(&store, "a19").await;
    let client = store.connect_challenge().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_challenge_scope_on_client(&client, &scope)
        .await
        .unwrap();

    // Each read of the group casts the Run ID to a UUID. The first read, the steering inputs,
    // fails on that cast, and each later read of the group fails with 25P02.
    let read = super::read_groups::run_reads(
        &client,
        &scope,
        "not-a-run-id",
        "0",
        AgentRunStatus::Completed,
        &AgentRunReadSelection::Current,
    )
    .await
    .map(|_| ());
    client.batch_execute("ROLLBACK").await.unwrap();

    let sqlstate = match read {
        Err(CreateAgentRunError::Unavailable(source)) => source
            .downcast_ref::<tokio_postgres::Error>()
            .and_then(tokio_postgres::Error::code)
            .cloned(),
        other => panic!("the read must fail, got {other:?}"),
    };
    assert_eq!(sqlstate, Some(SqlState::INVALID_TEXT_REPRESENTATION));
}
