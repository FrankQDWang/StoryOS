//! The waits of one Run read on a connection that has each statement prepared, the error of a
//! group of reads that go together, and the record of a read that a group adds or drops (#2117).

use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, CreateAgentRunError, ProjectScope,
    WorkingTargetAvailability,
};
use storyos_contracts::{
    AgentRunResultInspect, ProseChangeLocationInspect, ProseChangeLocationOutcome,
};
use storyos_core::{
    AdmittedSelection, AgentRunStatus, DeploymentDestination, RunCallPosition, SelectionReference,
    TextPoint,
};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::agent_run_propose_edit_revise::Fixture;
use crate::shared_tests::agent_run_submit_research::research_project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::message_counting_proxy::SentMessages;
use crate::shared_tests::model_gateway::{Admission, assisted_chapter, queued_run_offering};
use crate::shared_tests::research_source::SEARCH_TEXT;
use crate::statement_cache::waits::counted;

/// Reads the Run `run_id` one time to prepare each statement on the connection of a new counting
/// store, then reads it again. Gives the client messages and the waits of the second read.
async fn counted_read(scope: &ProjectScope, run_id: &str) -> (SentMessages, usize) {
    let (store, messages) = super::wait_tests::counted_store();
    let current = AgentRunReadSelection::Current;
    let first = store.read_agent_run(scope, run_id, &current).await.unwrap();
    *messages.lock().unwrap() = SentMessages::default();
    let (second, waits) = counted(store.read_agent_run(scope, run_id, &current)).await;
    assert_eq!(second.unwrap(), first);
    (std::mem::take(&mut *messages.lock().unwrap()), waits)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_completed_run_with_an_answer_and_no_tool_call_waits_6_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "a05").await;
    // The model calls no function, so the Run ends at the limit of its RunSteps and its answer is
    // the text of the last RunStep.
    let run_id = Admission {
        message: "SCRIPT:always_blank",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "a05")
    .await;
    crate::shared_tests::agent_run_finish_rule::complete(&store, &admin, &scope, &run_id).await;
    let kinds = read_kinds(&store, &scope, &run_id).await;
    assert_eq!(kinds, (vec!["answer"], "advisory"));

    let sent = counted_read(&scope, &run_id).await;

    assert_eq!(
        sent,
        (
            SentMessages {
                round_trips: 21,
                simple_queries: 2,
                parsed: Vec::new(),
                executes: 19,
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
                round_trips: 23,
                simple_queries: 2,
                parsed: Vec::new(),
                executes: 21,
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
    let client = store.connect_for_command().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_project_scope(&client, &scope).await.unwrap();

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
            AgentRunResultInspect::Replacement { .. } => "replacement",
            AgentRunResultInspect::ResearchArtifact { .. } => "research_artifact",
            AgentRunResultInspect::MemoryWrite { .. } => "memory_write",
            AgentRunResultInspect::MemoryUse { .. } => "memory_use",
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

/// The availability of the working text and of each selection reference of the current read of
/// the Run `run_id`.
async fn availability(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
) -> (WorkingTargetAvailability, Vec<WorkingTargetAvailability>) {
    let current = AgentRunReadSelection::Current;
    let record = store.read_agent_run(scope, run_id, &current).await;
    let context = record.unwrap().unwrap().context;
    (
        context.working_target_availability,
        context.reference_availability,
    )
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_chapter_text_reference_is_unavailable_when_the_members_of_its_head_do_not_match() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let fixture = Fixture::new(&store, &admin, 0xa57, tool_loop).await;
    let mut references = vec![fixture.chapter_text(1, 2)];
    references.extend(fixture.candidates(&admin).await);
    // The first RunStep holds the references, so the read of the queued Run gives them.
    let message = "Help with this passage.";
    let run_id = fixture.admit(&store, 2, message, references).await;
    let matched = availability(&store, &fixture.scope, &run_id).await;
    // The payload of the Chapter head keeps each Block, but the head loses its last member, so
    // the members do not match the payload.
    admin
        .execute(
            "DELETE FROM storyos.manuscript_revision_members AS member
              USING storyos.authoritative_heads AS head
              WHERE (head.owner_user_id, head.project_id, head.manuscript_object_id,
                     head.current_revision_id) =
                    (member.owner_user_id, member.project_id, member.manuscript_object_id,
                     member.revision_id)
                AND member.manuscript_object_id = $1::text::uuid
                AND member.block_order = (
                    SELECT max(last.block_order) FROM storyos.manuscript_revision_members AS last
                     WHERE (last.owner_user_id, last.project_id, last.manuscript_object_id,
                            last.revision_id) =
                           (member.owner_user_id, member.project_id, member.manuscript_object_id,
                            member.revision_id))",
            &[&fixture.chapter_id],
        )
        .await
        .unwrap();
    let damaged = availability(&store, &fixture.scope, &run_id).await;
    // The head loses each member, and its payload keeps each Block. The comparison of `main`
    // gives zero Blocks for zero members, so the reference stays current. The ticket keeps that
    // result: its Out of scope list names "A more strict check of a Chapter head that has no
    // block member rows and a payload with blocks" (#2117).
    admin
        .execute(
            "DELETE FROM storyos.manuscript_revision_members AS member
              USING storyos.authoritative_heads AS head
              WHERE (head.owner_user_id, head.project_id, head.manuscript_object_id,
                     head.current_revision_id) =
                    (member.owner_user_id, member.project_id, member.manuscript_object_id,
                     member.revision_id)
                AND member.manuscript_object_id = $1::text::uuid",
            &[&fixture.chapter_id],
        )
        .await
        .unwrap();
    let no_member = availability(&store, &fixture.scope, &run_id).await;

    let current = WorkingTargetAvailability::Current;
    let unavailable = WorkingTargetAvailability::Unavailable;
    assert_eq!(
        (matched, damaged, no_member),
        (
            (current.clone(), vec![current.clone(); 2]),
            (current.clone(), vec![unavailable, current.clone()]),
            (current.clone(), vec![current; 2]),
        )
    );
}

/// The SQLSTATE of the error of the availability read of `references` of the Run read of
/// `scope`, in one transaction.
async fn availability_sqlstate(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    references: &[AdmittedSelection],
) -> Option<SqlState> {
    let client = store.connect_for_command().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_project_scope(&client, scope).await.unwrap();
    let read = crate::selection_references::availability(&client, scope, references).await;
    client.batch_execute("ROLLBACK").await.unwrap();
    sqlstate(read)
}

/// The SQLSTATE of the database error of the failed `read`.
fn sqlstate<T: std::fmt::Debug>(read: Result<T, CreateAgentRunError>) -> Option<SqlState> {
    match read {
        Err(CreateAgentRunError::Unavailable(source)) => source
            .downcast_ref::<tokio_postgres::Error>()
            .and_then(tokio_postgres::Error::code)
            .cloned(),
        other => panic!("the read must fail, got {other:?}"),
    }
}

/// An admitted reference to the text of `chapter_id`.
fn chapter_reference(chapter_id: &str) -> AdmittedSelection {
    let point = TextPoint {
        manuscript_block_id: "block".to_owned(),
        offset: 0,
    };
    AdmittedSelection {
        reference: SelectionReference::ChapterText {
            chapter_id: chapter_id.to_owned(),
            base_authoritative_revision_id: "revision".to_owned(),
            start: point.clone(),
            end: point,
        },
        selected_text: Some("Text.".to_owned()),
        manuscript_block_ids: Vec::new(),
        candidate_text: None,
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_read_of_a_later_reference_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "a0e").await;
    let candidate = AdmittedSelection {
        reference: SelectionReference::ProposalCandidateText {
            chapter_id: chapter_id.clone(),
            proposal_id: "not-a-proposal-id".to_owned(),
            operation_id: uuid::Uuid::now_v7().to_string(),
            revision_id: uuid::Uuid::now_v7().to_string(),
            start_offset: 0,
            end_offset: 1,
        },
        ..chapter_reference(&chapter_id)
    };
    // The members read of the first reference goes after its head read, so it goes after the
    // failed read of the second reference and gets 25P02.
    let with_candidate = [chapter_reference(&chapter_id), candidate];
    let with_chapter = [
        chapter_reference(&chapter_id),
        chapter_reference("not-a-chapter-id"),
    ];

    assert_eq!(
        (
            availability_sqlstate(&store, &scope, &with_candidate).await,
            availability_sqlstate(&store, &scope, &with_chapter).await,
        ),
        (
            Some(SqlState::INVALID_TEXT_REPRESENTATION),
            Some(SqlState::INVALID_TEXT_REPRESENTATION),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_read_of_the_second_group_beside_a_chapter_reference_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let fixture = Fixture::new(&store, &admin, 0xa62, tool_loop).await;
    let message = "Help with this passage.";
    let run_id = (fixture.admit(&store, 2, message, vec![fixture.chapter_text(1, 2)])).await;
    let run = admin
        .query_one(
            "SELECT active_decision_position::text, status FROM storyos.agent_runs
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let status = AgentRunStatus::parse(run.get(/*idx*/ 1)).unwrap();
    let new_id = || uuid::Uuid::now_v7().to_string();
    let location = ProseChangeLocationInspect {
        chapter_id: fixture.chapter_id.clone(),
        manuscript_block_id: new_id(),
        base_authoritative_revision_id: new_id(),
        candidate_text: String::new(),
        explanation: String::new(),
        outcome: ProseChangeLocationOutcome::Opened {
            proposal_id: "not-a-proposal-id".to_owned(),
            operation_id: new_id(),
            revision_id: new_id(),
            validation_receipt_id: new_id(),
        },
        current: None,
    };
    let mut call_results = vec![(
        RunCallPosition {
            decision_position: 1,
            call_position: 0,
        },
        AgentRunResultInspect::Proposal {
            decision_id: new_id(),
            tool_call_id: new_id(),
            proposal_id: new_id(),
            locations: vec![location],
        },
    )];
    let client = store.connect_for_command().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_project_scope(&client, &fixture.scope)
        .await
        .unwrap();
    let current = AgentRunReadSelection::Current;
    let first = super::read_groups::run_reads(
        &client,
        &fixture.scope,
        &run_id,
        run.get(/*idx*/ 0),
        status,
        &current,
    )
    .await
    .unwrap();
    let mut context = first.context;
    let references = context
        .record
        .operation_requirement
        .selection_references
        .clone();
    // The second group sends the head read of the Chapter reference, then the location read of
    // the Proposal result, which fails on the cast of its Proposal ID. The members read of the
    // Chapter reference goes after it and gets 25P02.
    let read = super::read_groups::answer_reads(
        &client,
        &fixture.scope,
        &mut context,
        &mut call_results,
        &mut AgentRunDecisionInspect::Absent,
    )
    .await;
    client.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(
        (
            references.map(|references| references.len()),
            sqlstate(read)
        ),
        (Some(1), Some(SqlState::INVALID_TEXT_REPRESENTATION))
    );
}
