//! The waits of the Conversation read, its shown data, and the error of a failed read of the data
//! of one Run (ADR 0115).

use storyos_adapter_fake_destination::{LOAD_REASON, START_SUBRUN_SCRIPT, UPDATE_PLAN_SCRIPT};
use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, AgentRunShown, ConversationSelection,
    EditorSessionStore, ProjectConversationReader, ProjectScope, StoredConversationRuns,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::DeploymentDestination::HostFakeToolLoop;
use storyos_core::{SkillUse, ToolUse, ToolUseState};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete as complete_run;
use crate::shared_tests::agent_run_propose_edit::{REVISE, complete};
use crate::shared_tests::agent_run_propose_edit_revise::blocks;
use crate::shared_tests::agent_run_read_chapter::write_blocks;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{admitted, head};
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::create_agent_run_skill::{fixture, set};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, conversation, queued_run_offering};
use crate::shared_tests::run_timeline_items::{subruns, tool_uses};
use crate::shared_tests::set_current_chapter_authority::open_session_request;
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted;

/// A Conversation of a new Project with one completed Run for each of `prefixes`, the oldest
/// first. After the first Run, an Author Edit gives the Chapter one Block for each Run, and each
/// later Run makes a Proposal on its own Block, so its read needs the second group. `edit` names
/// the Editor Session (`edit` + 0) and the Author Edit (`edit` + 1). Gives the Scope, the
/// Conversation, and the Runs.
async fn completed_conversation(
    store: &PostgresProjectReader,
    admin: &Client,
    prefixes: &[&str],
    edit: &str,
) -> (ProjectScope, String, Vec<String>) {
    let (scope, chapter_id, first) =
        queued_run_offering(store, prefixes[0], HostFakeToolLoop, None).await;
    complete(store, admin, &scope, &first).await;
    let conversation_id = conversation(admin, &first).await;
    let mut runs = vec![first];
    let request = open_session_request(store, &scope, &format!("{edit}0")).await;
    store.create_editor_session(&request).await.unwrap();
    let session = (request.editor_session_id.as_ref(), 1, &*format!("{edit}1"));
    let sentences = vec!["Rain fell."; prefixes.len()];
    let write = write_blocks(store, admin, &scope, session, &chapter_id, &sentences).await;
    store.apply_author_edit(&write).await.unwrap();
    let (revision, _) = head(admin, &chapter_id).await;
    let blocks = blocks(admin, &revision).await;
    for (prefix, block) in prefixes[1..].iter().zip(&blocks) {
        let message = format!("{REVISE} SCRIPT:propose_block {block}");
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
        let run = admitted(store, &scope, &chapter_id, prefix, &message, selection).await;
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
                decision: record.decision,
                results: record.results.unwrap(),
                skill_uses: record.skill_uses.unwrap(),
                plan: record.plan,
                unknown_create_successor: record.unknown_create_successor,
                ended_at: record.ended_at,
                timeline: record.timeline.unwrap(),
                unknown_calls: record.unknown_calls,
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
        .read_project_conversation(scope, conversation_id, None, 64)
        .await;
    let (second, waits) =
        counted(store.read_project_conversation(scope, conversation_id, None, 64)).await;
    let second = second.unwrap().unwrap();
    assert_eq!(Some(&second), first.unwrap().as_ref());
    (second, waits)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_conversation_with_2_runs_and_with_8_runs_waits_6_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let two = completed_conversation(&store, &admin, &["e20", "e21"], "e2c").await;
    let eight = ["e22", "e23", "e24", "e25", "e26", "e27", "e28", "e29"];
    let eight = completed_conversation(&store, &admin, &eight, "e2d").await;

    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (scope, conversation_id, runs) in [&two, &eight] {
        let (read, waits) = counted_read(scope, conversation_id).await;
        let shown = (read.newest_first.into_iter())
            .map(|run| (run.run_id, run.shown))
            .collect::<Vec<_>>();
        let proposals = (shown.iter())
            .filter(|(_, run)| {
                matches!(
                    run.results.first(),
                    Some(AgentRunResultInspect::Proposal { .. })
                )
            })
            .count();
        observed.push((shown, proposals, read.older, waits));
        // BEGIN, the Project Scope, the Run rows, the first group, the second group (the
        // Proposal locations of each Run after the first one), and COMMIT.
        let reads = run_reads(&store, scope, runs).await;
        expected.push((reads, runs.len() - 1, false, 6));
    }
    // A read of fewer Runs than the Conversation has gives the newest Runs and an older Run.
    let (scope, conversation_id, runs) = &two;
    let newest = store
        .read_conversation_runs(scope, conversation_id, None, 1)
        .await;
    let newest = newest.unwrap().unwrap();
    let ids = (newest.newest_first.iter())
        .map(|run| run.run_id.clone())
        .collect::<Vec<_>>();

    // Each Run has the shown data of its Run read.
    assert_eq!(observed, expected);
    assert_eq!((ids, newest.older), (vec![runs[1].clone()], true));
}

/// A Conversation with a Run of each kind of shown data: a Proposal with its ToolCalls, a Skill
/// that the author selected, a Skill load and a refusal, manuscript calls, a plan and a Subrun.
/// Each Run of the Conversation read has the shown data of its Run read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_conversation_gives_each_kind_of_shown_data_as_the_run_read() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) =
        queued_run_offering(&store, "f10", HostFakeToolLoop, None).await;
    complete_run(&store, &admin, &scope, &first).await;
    let conversation_id = conversation(&admin, &first).await;
    let (_, block) = head(&admin, &chapter_id).await;
    let skill = fixture("dialogue-style-guide");
    let selected = (
        set(vec![skill.clone(), fixture("internal-comms")]),
        vec![skill.reference()],
    );
    let proposal = format!("{REVISE} SCRIPT:propose_block {block}");
    let admissions = [
        ("f11", proposal.as_str(), Default::default()),
        (
            "f12",
            "SCRIPT:load_skill internal-comms,no-such-skill",
            selected,
        ),
        (
            "f13",
            "SCRIPT:search_manuscript Lin\nSCRIPT:read_chapter 1\nSCRIPT:search_manuscript Fog",
            Default::default(),
        ),
        ("f14", UPDATE_PLAN_SCRIPT, Default::default()),
        ("f15", START_SUBRUN_SCRIPT, Default::default()),
    ];
    let mut runs = vec![first];
    for (prefix, message, skills) in admissions {
        // The setup issues more Shared Challenges than one window of the Project permits.
        let window = "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
                       WHERE project_id = $1::text::uuid";
        admin
            .execute(window, &[&scope.project_id.as_ref()])
            .await
            .unwrap();
        let run = Admission {
            message,
            conversation: ConversationSelection::Existing {
                conversation_id: conversation_id.clone(),
            },
            skills,
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, prefix)
        .await;
        complete_run(&store, &admin, &scope, &run).await;
        runs.push(run);
    }

    let read = store
        .read_project_conversation(&scope, &conversation_id, None, 64)
        .await
        .unwrap()
        .unwrap();
    let shown = (read.newest_first.into_iter())
        .map(|run| (run.run_id, run.shown))
        .collect::<Vec<_>>();
    // Both reads use the same ToolCalls. Check the names and order independently.
    let loads = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_build_array(arguments ->> 'skill', state)
                           ORDER BY decision_position, call_position)::text
           FROM storyos.tool_calls
          WHERE run_id = $1::text::uuid AND function_name = 'load_skill'",
        &[&runs[2]],
    )
    .await;
    assert_eq!(
        loads,
        serde_json::json!([["internal-comms", "settled"], ["no-such-skill", "refused"]])
    );
    let shown_for = |at: usize| &shown.iter().find(|(id, _)| id == &runs[at]).unwrap().1;
    assert_eq!(
        shown_for(2).skill_uses,
        [
            SkillUse::AuthorSelected {
                name: "dialogue-style-guide".to_owned()
            },
            SkillUse::AgentSelected {
                name: "internal-comms".to_owned(),
                reason: LOAD_REASON.to_owned()
            },
        ]
    );
    let done = ToolUseState::Done;
    assert_eq!(
        tool_uses(&shown_for(2).timeline),
        [ToolUse::SkillLoad {
            state: done,
            skill: "internal-comms".to_owned()
        }]
    );
    assert_eq!(
        tool_uses(&shown_for(1).timeline),
        [ToolUse::ChangeProposal { state: done }]
    );
    let search = |query: &str| ToolUse::KeywordSearch {
        state: done,
        query: query.to_owned(),
        matches: Some(0),
    };
    assert_eq!(
        tool_uses(&shown_for(3).timeline),
        [
            search("Lin"),
            ToolUse::ChapterRead {
                state: done,
                number: 1,
                read: Some((chapter_id, "Chapter A".to_owned()))
            },
            search("Fog"),
        ]
    );
    // The Runs with a Proposal, a Skill, a Tool Use, a plan, and a Subrun.
    let with = |has: fn(&AgentRunShown) -> bool| {
        (shown.iter())
            .filter(|(_, run)| has(run))
            .map(|(run_id, _)| run_id.clone())
            .collect::<Vec<_>>()
    };
    let kinds = [
        with(|run| {
            matches!(
                run.results.first(),
                Some(AgentRunResultInspect::Proposal { .. })
            )
        }),
        with(|run| !run.skill_uses.is_empty()),
        with(|run| !tool_uses(&run.timeline).is_empty()),
        with(|run| run.plan.is_some()),
        with(|run| !subruns(&run.timeline).is_empty()),
    ];

    assert_eq!(
        (shown, kinds),
        (
            run_reads(&store, &scope, &runs).await,
            [
                vec![runs[1].clone()],
                vec![runs[2].clone()],
                vec![runs[3].clone(), runs[2].clone(), runs[1].clone()],
                vec![runs[4].clone()],
                vec![runs[5].clone()],
            ],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_read_of_the_data_of_one_run_gives_its_sqlstate_and_no_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, conversation_id, runs) =
        completed_conversation(&store, &admin, &["e2a", "e2b"], "e2e").await;
    // Each read of a ToolCall row of the older Run divides by zero.
    let fault = format!(
        "CREATE POLICY conversation_read_fault ON storyos.tool_calls AS RESTRICTIVE FOR SELECT
           USING (CASE WHEN run_id = '{}'::uuid THEN 1 / (length(run_id::text) - 36) = 1
                       ELSE true END)",
        runs[0]
    );
    admin.batch_execute(&fault).await.unwrap();
    let read = store
        .read_project_conversation(&scope, &conversation_id, None, 64)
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
