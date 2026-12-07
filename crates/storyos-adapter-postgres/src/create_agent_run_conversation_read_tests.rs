//! The waits of the Conversation read, its shown data, and the error of a failed read of the data
//! of one Run (ADR 0115).

use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, AgentRunShown, ConversationSelection,
    ProjectConversationReader, ProjectScope, StoredConversationRuns,
};
use storyos_core::DeploymentDestination::HostFakeToolLoop;
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{conversation, queued_run_offering};
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted;

/// A Conversation of a new Project with one completed Run for each of `prefixes`, the oldest
/// first. Gives the Scope, the Conversation, and the Runs.
async fn completed_conversation(
    store: &PostgresProjectReader,
    admin: &Client,
    prefixes: &[&str],
) -> (ProjectScope, String, Vec<String>) {
    let (scope, chapter_id, first) =
        queued_run_offering(store, prefixes[0], HostFakeToolLoop, None).await;
    complete(store, admin, &scope, &first).await;
    let conversation_id = conversation(admin, &first).await;
    let mut runs = vec![first];
    for prefix in &prefixes[1..] {
        // The setup issues more Shared Challenges than one window of the Project permits.
        let window = "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
                       WHERE project_id = $1::text::uuid";
        admin
            .execute(window, &[&scope.project_id.as_ref()])
            .await
            .unwrap();
        let selection = ConversationSelection::Existing {
            conversation_id: conversation_id.clone(),
        };
        let run = admitted(store, &scope, &chapter_id, prefix, "Help again.", selection).await;
        complete(store, admin, &scope, &run).await;
        runs.push(run);
    }
    (scope, conversation_id, runs)
}

/// The shown data of the current Run read of each of `runs`, the newest first.
async fn run_reads(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    runs: &[String],
) -> Vec<(String, AgentRunShown)> {
    let mut shown = Vec::new();
    for run_id in runs.iter().rev() {
        let current = AgentRunReadSelection::Current;
        let record = store.read_agent_run(scope, run_id, &current).await;
        let record = record.unwrap().unwrap();
        shown.push((
            record.run_id,
            AgentRunShown {
                steering_inputs: record.steering_inputs,
                decision: record.decision,
                results: record.results.unwrap(),
                skill_uses: record.skill_uses.unwrap(),
                manuscript_uses: record.manuscript_uses.unwrap(),
                plan: record.plan,
                subruns: record.subruns,
                unknown_create_successor: record.unknown_create_successor,
            },
        ));
    }
    shown
}

/// Reads the Conversation one time to prepare each statement on the connection of a new counting
/// store, then reads it again. Gives the second read and its waits.
async fn counted_read(
    scope: &ProjectScope,
    conversation_id: &str,
) -> (StoredConversationRuns, usize) {
    let (store, _messages) = super::super::wait_tests::counted_store();
    let first = store
        .read_project_conversation(scope, conversation_id, 64)
        .await;
    let (second, waits) =
        counted(store.read_project_conversation(scope, conversation_id, 64)).await;
    let second = second.unwrap().unwrap();
    assert_eq!(Some(&second), first.unwrap().as_ref());
    (second, waits)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_conversation_with_2_runs_and_with_8_runs_waits_5_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let two = completed_conversation(&store, &admin, &["e20", "e21"]).await;
    let eight = ["e22", "e23", "e24", "e25", "e26", "e27", "e28", "e29"];
    let eight = completed_conversation(&store, &admin, &eight).await;

    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (scope, conversation_id, runs) in [&two, &eight] {
        let (read, waits) = counted_read(scope, conversation_id).await;
        let shown = (read.newest_first.into_iter())
            .map(|run| (run.run_id, run.shown))
            .collect::<Vec<_>>();
        observed.push((shown, read.older, waits));
        // BEGIN, the Project Scope, the Run rows, the first group, and COMMIT. The answers of these
        // Runs need no data of the second group, so it sends no statement.
        expected.push((run_reads(&store, scope, runs).await, false, 5));
    }

    // Each Run has the shown data of its Run read.
    assert_eq!(observed, expected);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_read_of_the_data_of_one_run_gives_its_sqlstate_and_no_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, conversation_id, runs) =
        completed_conversation(&store, &admin, &["e2a", "e2b"]).await;
    // Each read of a ToolCall row of the older Run divides by zero.
    let fault = format!(
        "CREATE POLICY conversation_read_fault ON storyos.tool_calls AS RESTRICTIVE FOR SELECT
           USING (CASE WHEN run_id = '{}'::uuid THEN 1 / (length(run_id::text) - 36) = 1
                       ELSE true END)",
        runs[0]
    );
    admin.batch_execute(&fault).await.unwrap();
    let read = store
        .read_project_conversation(&scope, &conversation_id, 64)
        .await;
    admin
        .batch_execute("DROP POLICY conversation_read_fault ON storyos.tool_calls")
        .await
        .unwrap();

    let error = read.expect_err("the read must fail");
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(&error);
    let mut sqlstate = None;
    while let Some(current) = source {
        if let Some(database) = current.downcast_ref::<tokio_postgres::Error>() {
            sqlstate = database.code().cloned();
        }
        source = current.source();
    }
    assert_eq!(sqlstate, Some(SqlState::DIVISION_BY_ZERO));
}
