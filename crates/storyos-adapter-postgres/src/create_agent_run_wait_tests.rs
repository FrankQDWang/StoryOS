//! The waits of one Run start on a connection that has each statement prepared, the text that it
//! gets, the reads that a
//! Run start does not send because its transaction has the value, and the errors of the statements
//! that go together (#2061).

use std::sync::{Arc, Mutex};

use storyos_application::{AgentRunReadSelection, AgentRunReadStore};
use storyos_application::{
    ConversationSelection, CreateAgentRunApplied, CreateAgentRunError, CreateAgentRunInput,
    EditorSessionId, ProjectScope, RunPlace,
};
use storyos_core::{
    CreateAgentRunRefusal, EarlierMessageKind, HOST_FAKE_EMBEDDING_REGISTRATION,
    RESEARCH_TOOL_OFFER, SelectionReference, TextPoint,
};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{head, replace_text, select};
use crate::shared_tests::command_sequence_memory_entry::seed_memory_entry;
use crate::shared_tests::command_sequence_structure::titled_chapter;
use crate::shared_tests::command_sequence_support::{CommandCall, stores};
use crate::shared_tests::create_agent_run::refused;
use crate::shared_tests::create_agent_run_skill::{package, set, skill_md};
use crate::shared_tests::message_counting_proxy::{
    SentMessages, message_counting_proxy, recording_proxy,
};
use crate::shared_tests::model_gateway::{Admission, assisted_chapter};
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::statement_cache::waits::{counted, counted_round_trips};

/// A Run start in `conversation` with the research offer of the personal instance.
fn offered(conversation: ConversationSelection) -> Admission<'static> {
    Admission {
        research: Some(&RESEARCH_TOOL_OFFER),
        conversation,
        ..Default::default()
    }
}

/// A store whose connections go through a new counting proxy.
pub(super) fn counted_store() -> (PostgresProjectReader, Arc<Mutex<SentMessages>>) {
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
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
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

/// One selected text of the only Block of the Current Chapter.
async fn selected_text(
    store: &PostgresProjectReader,
    admin: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
) -> SelectionReference {
    let session = open_session(store, scope, "205a").await;
    let edit = (session.as_str(), 1, "205b");
    let edit = replace_text(store, admin, scope, edit, chapter_id, (0, "渡口的雨")).await;
    store.apply_author_edit(&edit).await.unwrap();
    let (revision_id, block_id) = head(admin, chapter_id).await;
    let point = |offset| TextPoint {
        manuscript_block_id: block_id.clone(),
        offset,
    };
    SelectionReference::ChapterText {
        chapter_id: chapter_id.to_owned(),
        base_authoritative_revision_id: revision_id,
        start: point(0),
        end: point(2),
    }
}

/// A start has three round trips: the claim with each read, each row with the Receipt, and the
/// `COMMIT` alone. Before issue 2674 the first three rows had 18, 19, and 24 waits.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_on_a_warm_connection_has_a_fixed_number_of_round_trips() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (setup, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&setup, "205").await;
    seed_memory_entry(&admin, &scope).await;
    let selected = Some(vec![
        selected_text(&setup, &admin, &scope, &chapter_id).await,
    ]);
    let (store, messages) = counted_store();
    let packages = ["a", "b"].map(|name| package(name, vec![skill_md(name)]));
    let skill = packages[0].reference();
    let skills = set(packages.to_vec());
    let mut observed = Vec::new();
    // The first pass prepares each statement on the connection.
    for [first, next, selection, version, used] in [
        ["206", "207", "208", "209", "20a"],
        ["20b", "20c", "20d", "26a", "26b"],
    ] {
        observed.clear();
        let mut run_id = String::new();
        for (case, prefix, conversation, used_skills) in [
            (
                "a new Conversation",
                first,
                ConversationSelection::New,
                vec![],
            ),
            (
                "a message that continues",
                next,
                conversation_of(first),
                vec![],
            ),
            ("a selected text", selection, conversation_of(first), vec![]),
            (
                "a version of that turn",
                version,
                conversation_of(first),
                vec![],
            ),
            (
                "a used Skill",
                used,
                ConversationSelection::New,
                vec![skill.clone()],
            ),
        ] {
            let admission = Admission {
                research: Some(&RESEARCH_TOOL_OFFER),
                embedding: Some(&HOST_FAKE_EMBEDDING_REGISTRATION),
                skills: (Arc::clone(&skills), used_skills),
                conversation,
                references: selected
                    .clone()
                    .filter(|_| [selection, version].contains(&prefix)),
                place: match prefix == version {
                    true => RunPlace::VersionOf { run_id },
                    false => RunPlace::AfterNewest,
                },
                ..Default::default()
            };
            let call = admission.issued(&store, &scope, &chapter_id, prefix).await;
            *messages.lock().unwrap() = SentMessages::default();
            let started = store.create_agent_run(&call.envelope, &call.input);
            let (started, round_trips) = counted_round_trips(started).await;
            started.unwrap();
            let parsed = std::mem::take(&mut *messages.lock().unwrap()).parsed;
            observed.push((case, round_trips, parsed.len()));
            run_id = call.input.run_id;
            complete(&setup, &admin, &scope, &run_id).await;
        }
    }

    assert_eq!(
        observed,
        [
            ("a new Conversation", 3, 0),
            ("a message that continues", 3, 0),
            ("a selected text", 3, 0),
            ("a version of that turn", 3, 0),
            ("a used Skill", 3, 0),
        ]
    );
}

/// A start gets the text of another Chapter only when its message names that Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_gets_the_text_of_only_the_named_chapter() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (setup, admin) = stores().await;
    let (scope, first) = assisted_chapter(&setup, "26c").await;
    let session = open_session(&setup, &scope, "26ca").await;
    let edit = (session.as_str(), 1, "26cb");
    let edit = replace_text(&setup, &admin, &scope, edit, &first, (0, "the first text")).await;
    setup.apply_author_edit(&edit).await.unwrap();
    let volume_id: String = admin
        .query_one(
            "SELECT parent_volume_id::text FROM storyos.manuscript_objects
              WHERE manuscript_object_id = $1::text::uuid",
            &[&first],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let second = titled_chapter(&setup, &scope, "26cc", &volume_id, "Chapter B", 3).await;
    let call = select(
        &setup,
        &admin,
        &scope,
        (&EditorSessionId::new(&session), 0x26cd),
        &second,
        &first,
    )
    .await;
    setup
        .set_current_chapter(&call.envelope, &call.input)
        .await
        .unwrap();
    let session = open_session(&setup, &scope, "26ce").await;
    let edit = (session.as_str(), 1, "26cf");
    let edit = replace_text(
        &setup,
        &admin,
        &scope,
        edit,
        &second,
        (0, "the second text"),
    )
    .await;
    setup.apply_author_edit(&edit).await.unwrap();
    let url = std::env::var("STORYOS_TEST_DATABASE_URL").unwrap();
    let (proxy_url, _messages, answers) = recording_proxy(&url);
    let store = PostgresProjectReader::new(proxy_url);

    let mut sent = Vec::new();
    for (prefix, message) in [
        ("26d", "Help with this passage."),
        ("284", "润色这一章"),
        ("285", "修改本章第1段"),
        ("286", "修改\"Chapter A\"第1段"),
    ] {
        answers.lock().unwrap().clear();
        let admission = Admission {
            message,
            ..offered(ConversationSelection::New)
        };
        admission.admit(&store, &scope, &second, prefix).await;
        let answers = answers.lock().unwrap();
        let has =
            |text: &str| (answers.windows(text.len())).any(|window| window == text.as_bytes());
        sent.push((message, has("the first text"), has("the second text")));
    }

    assert_eq!(
        sent,
        [
            ("Help with this passage.", false, true),
            ("润色这一章", false, true),
            ("修改本章第1段", false, true),
            ("修改\"Chapter A\"第1段", true, true),
        ]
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
            sent(|text| text.contains("message.message_id, message.author, message.text")),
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
        closed_proposal_ids: Vec::new(),
    };
    let client = store.connect_for_command().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_project_scope(&client, &scope).await.unwrap();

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
    let client = store.connect_for_command().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    crate::set_project_scope(&client, &scope).await.unwrap();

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
