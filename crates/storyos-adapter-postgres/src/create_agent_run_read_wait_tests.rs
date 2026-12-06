//! The waits of one Run read on a connection that has each statement prepared, the error of a
//! group of reads that go together, and the record of a read that a group adds or drops (#2117).

use std::sync::{Arc, Mutex};

use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, CreateAgentRunError,
    ProjectScope, WorkingTargetAvailability,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{AgentRunStatus, DeploymentDestination};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::agent_run_propose_edit_revise::Fixture;
use crate::shared_tests::agent_run_submit_research::research_project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::message_counting_proxy::{SentMessages, message_counting_proxy};
use crate::shared_tests::model_gateway::{Admission, assisted_chapter, queued_run_offering};
use crate::shared_tests::research_source::SEARCH_TEXT;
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

/// The kind of `decision`.
fn decision_kind(decision: &AgentRunDecisionInspect) -> &'static str {
    match decision {
        AgentRunDecisionInspect::Absent => "absent",
        AgentRunDecisionInspect::ExecutionRefused { .. } => "execution_refused",
        AgentRunDecisionInspect::Advisory { .. } => "advisory",
        AgentRunDecisionInspect::ProseChange { .. } => "prose_change",
        AgentRunDecisionInspect::ToolRequest { .. } => "tool_request",
        AgentRunDecisionInspect::ResearchSynthesis { .. } => "research_synthesis",
    }
}

/// The kind of each result of the current read of the Run `run_id`, and the kind of its decision.
async fn read_kinds(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
) -> (Vec<&'static str>, &'static str) {
    let current = AgentRunReadSelection::Current;
    let record = store.read_agent_run(scope, run_id, &current).await;
    let record = record.unwrap().unwrap();
    let results = (record.results.unwrap().iter())
        .map(|result| match result {
            AgentRunResultInspect::Proposal { .. } => "proposal",
            AgentRunResultInspect::ResearchArtifact { .. } => "research_artifact",
            AgentRunResultInspect::MemoryWrite { .. } => "memory_write",
            AgentRunResultInspect::Answer { .. } => "answer",
        })
        .collect();
    (results, decision_kind(&record.decision))
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_first_group_reads_a_research_artifact_and_a_proposal_that_the_decision_does_not_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("a1a").await;
    let synthesis = serde_json::json!({"summary": "The tides of 1890.",
        "claims": [{"text": "High water came at 10.42.", "citations": ["$SOURCE"]}]});
    let script = format!("SCRIPT:submit_research propose web_search {synthesis}");
    let run_id = project.settle("a1b", &script, SEARCH_TEXT).await;
    let researched = read_kinds(&project.store, &project.scope, &run_id).await;
    // The Run stops after its last RunStep asked for its calls, so its decision stays the tool
    // request, and the read does not use the `proposed_edit` row either.
    project
        .admin
        .execute(
            "UPDATE storyos.agent_runs SET status = 'cancelled' WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let stopped = read_kinds(&project.store, &project.scope, &run_id).await;

    // The prose change of the `propose_edit` call comes before the research synthesis, so the
    // decision does not use the Research Artifact row.
    assert_eq!(
        (researched, stopped),
        (
            (
                vec!["research_artifact", "proposal", "answer"],
                "prose_change"
            ),
            (vec!["research_artifact", "proposal"], "tool_request"),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_chapter_text_reference_and_a_candidate_reference_of_a_queued_run_are_current() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let fixture = Fixture::new(&store, &admin, 0xa57, tool_loop).await;
    let mut references = vec![fixture.chapter_text(1, 2)];
    references.extend(fixture.candidates(&admin).await);
    // The first RunStep holds the references, so the read of the queued Run gives them.
    let message = "Help with this passage.";
    let run_id = fixture.admit(&store, 2, message, references).await;

    let current = AgentRunReadSelection::Current;
    let record = store
        .read_agent_run(&fixture.scope, &run_id, &current)
        .await;
    let context = record.unwrap().unwrap().context;

    assert_eq!(
        (
            context.working_target_availability,
            context.reference_availability
        ),
        (
            WorkingTargetAvailability::Current,
            vec![WorkingTargetAvailability::Current; 2]
        )
    );
}
