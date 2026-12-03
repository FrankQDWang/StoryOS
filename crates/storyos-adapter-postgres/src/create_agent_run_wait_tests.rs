//! The waits of one Run start on a connection that has each statement prepared, the reads that a
//! Run start does not send because its transaction has the value, and the errors of the statements
//! that go together (#2061).

use std::sync::{Arc, Mutex};

use storyos_application::{AgentRunReadSelection, AgentRunReadStore};
use storyos_application::{
    ConversationSelection, CreateAgentRunApplied, CreateAgentRunError, CreateAgentRunInput,
};
use storyos_core::{CreateAgentRunRefusal, EarlierMessageKind, RESEARCH_TOOL_OFFER};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{CommandCall, stores};
use crate::shared_tests::create_agent_run::refused;
use crate::shared_tests::create_agent_run_skill::{fixture, set};
use crate::shared_tests::message_counting_proxy::{SentMessages, message_counting_proxy};
use crate::shared_tests::model_gateway::{Admission, assisted_chapter};
use crate::statement_cache::waits::counted;

/// A Run start in `conversation` with the research offer of the personal instance.
fn offered(conversation: ConversationSelection) -> Admission<'static> {
    Admission {
        research: Some(&RESEARCH_TOOL_OFFER),
        conversation,
        ..Default::default()
    }
}

/// A store whose connections go through a new counting proxy.
fn counted_store() -> (PostgresProjectReader, Arc<Mutex<SentMessages>>) {
    let (proxy_url, messages) = message_counting_proxy(
        &std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
    );
    (PostgresProjectReader::new(proxy_url), messages)
}

/// Sends the createAgentRun `call` and gives the client messages of the command alone, with the
/// waits of the client.
async fn counted_start(
    store: &PostgresProjectReader,
    messages: &Mutex<SentMessages>,
    call: &CommandCall<CreateAgentRunInput>,
) -> (SentMessages, usize) {
    *messages.lock().unwrap() = SentMessages::default();
    let (started, waits) = counted(store.create_agent_run(&call.envelope, &call.input)).await;
    started.unwrap();
    (std::mem::take(&mut *messages.lock().unwrap()), waits)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn requests_that_go_together_are_one_wait_and_requests_in_sequence_are_two() {
    let (_store, admin) = stores().await;
    // The first use prepares each statement, so the counts have no prepare step.
    let (one, two) = ("SELECT 1", "SELECT 2");
    let (_one, _two) = (
        admin.query_one(one, &[]).await,
        admin.query_one(two, &[]).await,
    );

    let (_together, together) = counted(async {
        tokio::join!(biased; admin.query_one(one, &[]), admin.query_one(two, &[]))
    })
    .await;
    let (_sequence, sequence) = counted(async {
        (
            admin.query_one(one, &[]).await,
            admin.query_one(two, &[]).await,
        )
    })
    .await;

    assert_eq!((together, sequence), (1, 2));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_of_a_new_conversation_on_a_warm_connection_waits_22_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, messages) = counted_store();
    let (scope, chapter_id) = assisted_chapter(&store, "206").await;
    // The first Run start prepares each statement on the connection.
    offered(ConversationSelection::New)
        .admit(&store, &scope, &chapter_id, "207")
        .await;

    let call = offered(ConversationSelection::New)
        .issued(&store, &scope, &chapter_id, "208")
        .await;

    let sent = counted_start(&store, &messages, &call).await;

    assert_eq!(
        sent,
        (
            SentMessages {
                round_trips: 29,
                simple_queries: 2,
                parsed: Vec::new(),
                executes: 27,
            },
            22
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_of_a_conversation_with_one_settled_run_waits_23_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (setup, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&setup, "209").await;
    let settled = offered(ConversationSelection::New)
        .admit(&setup, &scope, &chapter_id, "20a")
        .await;
    complete(&setup, &admin, &scope, &settled).await;
    let warm = offered(ConversationSelection::New)
        .admit(&setup, &scope, &chapter_id, "20b")
        .await;
    complete(&setup, &admin, &scope, &warm).await;
    let (store, messages) = counted_store();
    // A start in the Conversation of `warm` prepares each statement on the connection.
    offered(conversation_of("20b"))
        .admit(&store, &scope, &chapter_id, "20c")
        .await;

    let call = offered(conversation_of("20a"))
        .issued(&store, &scope, &chapter_id, "20d")
        .await;

    let sent = counted_start(&store, &messages, &call).await;

    assert_eq!(
        sent,
        (
            SentMessages {
                round_trips: 30,
                simple_queries: 2,
                parsed: Vec::new(),
                executes: 28,
            },
            23
        )
    );
}

/// For each read that repeats a value of the transaction of a Run start: whether one statement of
/// `parsed` is that read.
fn repeat_reads(parsed: &[String]) -> [(&'static str, bool); 4] {
    let sent = |found: fn(&str) -> bool| parsed.iter().any(|text| found(text));
    [
        (
            "the Project Agent row after its insert",
            sent(|text| {
                text.trim_start().starts_with("SELECT")
                    && text.contains("FROM storyos.project_agents")
            }),
        ),
        (
            "the Project Instruction through the Run row",
            sent(|text| text.contains("run.project_instruction_revision_id)")),
        ),
        (
            "the Skill catalog of the Run",
            sent(|text| text.contains("FROM storyos.agent_run_skill_catalog_entries")),
        ),
        (
            "the earlier turns of the Conversation",
            sent(|text| text.contains("earlier.run_id < run.run_id")),
        ),
    ]
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_reads_the_earlier_turns_only_of_an_existing_conversation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (setup, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&setup, "20e").await;
    let settled = offered(ConversationSelection::New)
        .admit(&setup, &scope, &chapter_id, "20f")
        .await;
    complete(&setup, &admin, &scope, &settled).await;
    // Each store has a new connection, so each statement of its Run start is a Parse.
    let (new_store, new_messages) = counted_store();
    let new_call = offered(ConversationSelection::New)
        .issued(&new_store, &scope, &chapter_id, "2c6")
        .await;
    let (new_conversation, _) = counted_start(&new_store, &new_messages, &new_call).await;
    let (existing_store, existing_messages) = counted_store();
    let existing_call = offered(conversation_of("20f"))
        .issued(&existing_store, &scope, &chapter_id, "2c7")
        .await;
    let (existing_conversation, _) =
        counted_start(&existing_store, &existing_messages, &existing_call).await;
    let earlier = existing_store
        .read_agent_run(
            &scope,
            &existing_call.input.run_id,
            &AgentRunReadSelection::Current,
        )
        .await
        .unwrap()
        .unwrap()
        .context
        .record
        .operation_requirement
        .earlier_turns
        .map(|turns| {
            (turns.sources.into_iter())
                .map(|source| (source.run_id, source.message_kind))
                .collect::<Vec<_>>()
        });

    assert_eq!(
        (
            repeat_reads(&new_conversation.parsed),
            repeat_reads(&existing_conversation.parsed),
            earlier,
        ),
        (
            [
                ("the Project Agent row after its insert", false),
                ("the Project Instruction through the Run row", false),
                ("the Skill catalog of the Run", false),
                ("the earlier turns of the Conversation", false),
            ],
            [
                ("the Project Agent row after its insert", false),
                ("the Project Instruction through the Run row", false),
                ("the Skill catalog of the Run", false),
                ("the earlier turns of the Conversation", true),
            ],
            Some(vec![
                (settled.clone(), EarlierMessageKind::Author),
                (settled, EarlierMessageKind::Answer),
            ]),
        )
    );
}

/// The SQLSTATE of the database error of a failed write.
fn sqlstate<T: std::fmt::Debug>(written: &Result<T, CreateAgentRunError>) -> Option<SqlState> {
    match written {
        Err(CreateAgentRunError::Unavailable(source)) => source
            .downcast_ref::<tokio_postgres::Error>()
            .and_then(tokio_postgres::Error::code)
            .cloned(),
        other => panic!("the write must fail, got {other:?}"),
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_first_statement_of_a_group_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "2c9").await;
    offered(ConversationSelection::New)
        .admit(&store, &scope, &chapter_id, "2cb")
        .await;
    // A new Conversation with the identity of the Conversation of "2cb": its insert, the first
    // statement of the group, fails, and the later inserts of the group fail with 25P02.
    let mut call = offered(ConversationSelection::New)
        .issued(&store, &scope, &chapter_id, "2cc")
        .await;
    call.input.conversation_id = "018f0000-0000-7001-8000-000000062cb6".to_owned();
    let run = CreateAgentRunApplied {
        project_agent_id: "018f0000-0000-7001-8000-000000052cb6".to_owned(),
        conversation_id: call.input.conversation_id.clone(),
        memory_settings_revision: uuid::Uuid::now_v7().to_string(),
        run_id: call.input.run_id.clone(),
    };
    let client = store.connect_challenge().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_challenge_scope_on_client(&client, &scope)
        .await
        .unwrap();

    let written = super::write::persist_conversation_and_run(
        &client,
        &call.envelope,
        &call.input,
        &run,
        &uuid::Uuid::now_v7().to_string(),
        &uuid::Uuid::now_v7().to_string(),
        None,
    )
    .await;
    client.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(sqlstate(&written), Some(SqlState::UNIQUE_VIOLATION));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_first_insert_of_an_assembly_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "3c8").await;
    let run_id = offered(ConversationSelection::New)
        .admit(&store, &scope, &chapter_id, "3c9")
        .await;
    let selection = AgentRunReadSelection::Current;
    let read = store.read_agent_run(&scope, &run_id, &selection).await;
    let record = read.unwrap().unwrap().context.record;
    let client = store.connect_challenge().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_challenge_scope_on_client(&client, &scope)
        .await
        .unwrap();

    // The Operation Requirement of the record exists, so its insert, the first statement of the
    // group, fails, and the manifest insert fails with 25P02.
    let inserted =
        super::context::insert_assembly(&client, &scope, &run_id, None, "1", &record).await;
    client.batch_execute("ROLLBACK").await.unwrap();
    complete(&store, &admin, &scope, &run_id).await;

    assert_eq!(sqlstate(&inserted), Some(SqlState::UNIQUE_VIOLATION));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_busy_conversation_with_a_damaged_earlier_skill_requirement_refuses_as_busy() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "3c1").await;
    let queued = offered(ConversationSelection::New)
        .admit(&store, &scope, &chapter_id, "3c2")
        .await;
    // The queued Run records no Skill requirement. A value that the start cannot decode takes
    // that place, and the cleanup removes it.
    let set_payload = |payload: &str| {
        format!(
            "UPDATE storyos.context_assembly_manifests SET payload = {payload}
              WHERE run_id = '{queued}'::uuid AND manifest_role = 'decision'"
        )
    };
    let path = "'{operation_requirement,skill_requirements}'";
    let damage = set_payload(&format!("jsonb_set(payload, {path}, '\"damaged\"')"));
    admin.batch_execute(&damage).await.unwrap();
    let call = offered(conversation_of("3c2"))
        .issued(&store, &scope, &chapter_id, "3c3")
        .await;

    let started = store.create_agent_run(&call.envelope, &call.input).await;
    let cleanup = set_payload(&format!("payload #- {path}"));
    admin.batch_execute(&cleanup).await.unwrap();
    complete(&store, &admin, &scope, &queued).await;

    assert_eq!(refused(started), CreateAgentRunRefusal::ConversationBusy);
}

/// The statements of the Run start whose order the Skill catalog changes, in the order of their
/// first Parse.
fn pin_order(parsed: &[String]) -> Vec<&'static str> {
    let mut found: Vec<(usize, &'static str)> = [
        ("Run insert", "INSERT INTO storyos.agent_runs"),
        (
            "Skill catalog pin",
            "INSERT INTO storyos.agent_run_skill_catalog_entries",
        ),
        ("Memory pin", "SELECT COALESCE(settings.use_enabled, FALSE)"),
    ]
    .into_iter()
    .filter_map(|(name, text)| {
        let position = parsed
            .iter()
            .position(|statement| statement.contains(text))?;
        Some((position, name))
    })
    .collect();
    found.sort_unstable();
    found.into_iter().map(|(_, name)| name).collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_with_a_skill_pins_its_catalog_before_its_memory_revision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (setup, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&setup, "3c4").await;
    // Each store has a new connection, so each statement of its Run start is a Parse, in the
    // order in which the statements go.
    let (skilled_store, skilled_messages) = counted_store();
    let skilled_call = Admission {
        skills: (set(vec![fixture("dialogue-style-guide")]), Vec::new()),
        ..offered(ConversationSelection::New)
    }
    .issued(&skilled_store, &scope, &chapter_id, "3c5")
    .await;
    let (skilled, _) = counted_start(&skilled_store, &skilled_messages, &skilled_call).await;
    complete(&setup, &admin, &scope, &skilled_call.input.run_id).await;
    let (plain_store, plain_messages) = counted_store();
    let plain_call = offered(ConversationSelection::New)
        .issued(&plain_store, &scope, &chapter_id, "3c7")
        .await;
    let (plain, _) = counted_start(&plain_store, &plain_messages, &plain_call).await;
    complete(&setup, &admin, &scope, &plain_call.input.run_id).await;

    assert_eq!(
        (pin_order(&skilled.parsed), pin_order(&plain.parsed)),
        (
            vec!["Run insert", "Skill catalog pin", "Memory pin"],
            vec!["Run insert", "Memory pin"],
        )
    );
}
