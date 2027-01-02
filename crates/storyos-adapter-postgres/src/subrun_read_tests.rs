//! The reads of the Subruns of a Run: the Subrun entries of the Run Timeline of the Run read and
//! the record of one Subrun (ADR 0103). Test prefix leads `91` and `92`.

use crate::statement_cache::Client;
use serde_json::json;
use storyos_adapter_fake_destination::{FakeDestination, START_SUBRUN_SCRIPT, SUBRUN_SCRIPT_TITLE};
use storyos_application::{
    AgentRunReadSelection, ContractFaultObserver, ContractFaultPoint, NoContractFaults,
    PauseAgentRunInput, ProjectScope, SubrunEntry, SubrunRecord, complete_agent_run,
};
use storyos_core::{SUBRUN_MAX_RUN_STEPS, StopReason, SubrunState, SubrunStep};

use super::control_tests::{Command, commanded};
use super::tests::{parent, plan_parent, scripted, subruns};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_read_chapter::project;
use crate::shared_tests::agent_run_retrieval::adapter;
use crate::shared_tests::agent_run_steering::cancellation;
use crate::shared_tests::agent_run_tool_exposure::{
    ADVISORY, items_stream, sse, subrun_finish_stream,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::PAUSE_AGENT_RUN;
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::memory_work_schedule::claim_due;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::shared_tests::run_timeline_items::subruns as timeline_subruns;

/// The Blocks of Chapter A of the Project of the first test.
const SENTENCES: [&str; 2] = ["灯在渡口亮着。", "林舟没有上船。"];

/// The states of the Subrun entries of the Run Timeline of the Run read of `run_id`, or `None`
/// when it has none.
async fn states(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
) -> Option<Vec<SubrunState>> {
    let record = store.read_agent_run(scope, run_id, &AgentRunReadSelection::Current);
    let entries = timeline_subruns(&record.await.unwrap().unwrap().timeline.unwrap_or_default());
    (!entries.is_empty()).then(|| entries.into_iter().map(|entry| entry.state).collect())
}

/// The Contract Fault Point observer that keeps, at each dispatch claim, the states of the Subrun
/// entries of the Run read of the parent Run.
struct SubrunsAtDispatch<'a> {
    store: &'a PostgresProjectReader,
    scope: &'a ProjectScope,
    run_id: &'a str,
    seen: tokio::sync::Mutex<Vec<Option<Vec<SubrunState>>>>,
}

impl ContractFaultObserver for SubrunsAtDispatch<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        if point == ContractFaultPoint::DispatchClaimed {
            let seen = states(self.store, self.scope, self.run_id).await;
            self.seen.lock().await.push(seen);
        }
    }
}

/// The record of the Subrun `subrun_id` in `scope`.
async fn record(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    subrun_id: &str,
) -> Option<SubrunRecord> {
    store.read_subrun(scope, subrun_id).await.unwrap()
}

/// The Chapter of the Run `run_id`.
async fn chapter_of(admin: &Client, run_id: &str) -> String {
    (admin.query_one(
        "SELECT chapter_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
        &[&run_id],
    ))
    .await
    .unwrap()
    .get(/*idx*/ 0)
}

/// Items 1 and 2 of #1836 with the scripted message of S9-02: while the Subrun works, the Run
/// read has one entry `working`, and after its end the entry is `completed`. The record of the
/// Subrun has the title and the brief of the call, one `chapter_read` entry, the step count, and
/// the final answer. The stored result of the read has the text of Chapter A, and the record has
/// none of it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_gives_the_working_subrun_and_the_record_gives_its_end() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_a, _, _) = project(&store, &admin, "920", 0x91e0, &SENTENCES).await;
    let run_id = Admission {
        message: START_SUBRUN_SCRIPT,
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_a, "921")
    .await;
    let observer = SubrunsAtDispatch {
        store: &store,
        scope: &scope,
        run_id: &run_id,
        seen: tokio::sync::Mutex::default(),
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    complete_agent_run(&store, &FakeDestination, &observer, &RuntimeClock, &claim)
        .await
        .unwrap();
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let read = store.read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current);
    let entries = timeline_subruns(&read.await.unwrap().unwrap().timeline.unwrap_or_default());
    let record = record(&store, &scope, &subrun).await;
    let shown = format!("{record:?}");
    let stored_read: String = admin
        .query_one(
            "SELECT result_text FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND function_name = 'read_chapter'",
            &[&subrun],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let working = Some(vec![SubrunState::Working]);
    let completed = Some(vec![SubrunState::Completed]);

    assert_eq!(
        (
            observer.seen.into_inner(),
            entries,
            record,
            SENTENCES.map(|sentence| (stored_read.contains(sentence), shown.contains(sentence))),
        ),
        (
            // The first claim of the parent, the two claims of the Subrun, and the later claim of
            // the parent, whose `finish` call ends it (ADR 0111).
            vec![None, working.clone(), working, completed],
            vec![SubrunEntry {
                subrun_id: subrun.clone(),
                title: SUBRUN_SCRIPT_TITLE.to_owned(),
                state: SubrunState::Completed,
                stop_reason: None,
            }],
            Some(SubrunRecord {
                title: SUBRUN_SCRIPT_TITLE.to_owned(),
                // Chapter A is the first Chapter of the Chapter list.
                brief: "SCRIPT:read_chapter 1".to_owned(),
                state: SubrunState::Completed,
                stop_reason: None,
                // The script of the Subrun: the read, and `finish` with the final answer.
                step_count: 2,
                steps: vec![SubrunStep::ChapterRead {
                    chapter_id: chapter_a,
                    title: "第1章 Chapter A".to_owned(),
                }],
                // The fake destination answers the brief of the Subrun with its advice text.
                answer: Some(storyos_core::ADVISORY_TEXT.to_owned()),
            }),
            [(true, false); 2],
        )
    );
}

/// Items 1 and 2 of #1836: a Subrun that ends with no final answer is `no_result`, the Subrun of
/// a cancelled parent is `stopped`, and the Subrun of a paused parent is `working`. Only a
/// `completed` Subrun has an answer, and only a `no_result` Subrun has a cause: the blank answer
/// or the output limit of its cut response (#2825).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_reads_give_no_result_stopped_and_working_for_a_paused_parent() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let empty = r#"SCRIPT:refuse start_subrun {"title":"读","brief":"SCRIPT:empty_final_answer"}"#;
    let (ended, ended_run) = scripted(&store, &admin, "922", "923", empty).await;
    complete(&store, &admin, &ended, &ended_run).await;
    let limit = items_stream("resp_d39_subrun", &[], "incomplete", (40, 32_768));
    let (cut, cut_run, _served) = plan_parent(&store, &admin, "d39", vec![limit]).await;
    let claim = claim_run(&admin, cut.clone(), cut_run.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let (cancelled, cancelled_run) =
        scripted(&store, &admin, "924", "925", START_SUBRUN_SCRIPT).await;
    let cancel = Command::Cancel(cancellation(&store, &cancelled, 0x92f0, &cancelled_run).await);
    assert!(commanded(&store, &admin, (&cancelled, &cancelled_run), cancel).await);
    let (paused, paused_run) = scripted(&store, &admin, "926", "927", START_SUBRUN_SCRIPT).await;
    let input = PauseAgentRunInput {
        run_id: paused_run.clone(),
    };
    let pause = Command::Pause(issued(&store, &paused, 0x92f1, &PAUSE_AGENT_RUN, input).await);
    assert!(commanded(&store, &admin, (&paused, &paused_run), pause).await);
    let mut reads = Vec::new();
    for (scope, run_id) in [
        (&ended, &ended_run),
        (&cut, &cut_run),
        (&cancelled, &cancelled_run),
        (&paused, &paused_run),
    ] {
        let subrun = subruns(&admin, run_id).await.remove(0);
        let record = record(&store, scope, &subrun).await.unwrap();
        let run = store.read_agent_run(scope, run_id, &AgentRunReadSelection::Current);
        let entries = timeline_subruns(&run.await.unwrap().unwrap().timeline.unwrap());
        let [entry] = &entries[..] else {
            panic!("one Subrun entry: {entries:?}")
        };
        assert_eq!(
            (entry.state, entry.stop_reason),
            (record.state, record.stop_reason)
        );
        reads.push((record.state, record.stop_reason, record.answer));
    }

    assert_eq!(
        reads,
        [
            (SubrunState::NoResult, Some(StopReason::NoText), None),
            (SubrunState::NoResult, Some(StopReason::OutputLimit), None),
            (SubrunState::Stopped, None, None),
            (SubrunState::Working, None, None),
        ]
    );
}

/// Item 1 of #1836: a Run with no Subrun Request has no Subrun entry in its Run Timeline, and a
/// refused `start_subrun` call gives no entry.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_with_no_subrun_request_has_no_subrun_entry() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (reader, reader_run) = parent(&store, &admin, "928", "929").await;
    let title = r#"SCRIPT:refuse start_subrun {"title":" ","brief":"读第一章"}"#;
    let (refused, refused_run) = scripted(&store, &admin, "92a", "92b", title).await;
    complete(&store, &admin, &refused, &refused_run).await;

    assert_eq!(
        (
            states(&store, &reader, &reader_run).await,
            states(&store, &refused, &refused_run).await,
        ),
        (None, None)
    );
}

/// Item 2 of #1836: `getSubrun` answers only for a Subrun Request of a Run of the author of the
/// Project. The identity of a Run of the author, of a background Run, and of a Subrun of another
/// Project each answer as an AgentRun that does not exist.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_record_of_a_subrun_answers_only_for_a_subrun_of_the_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, run_id) = scripted(&store, &admin, "92c", "92d", START_SUBRUN_SCRIPT).await;
    complete(&store, &admin, &scope, &run_id).await;
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let conversation: String = admin
        .query_one(
            "SELECT conversation_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    claim_due(&store, &admin, &scope, &conversation).await;
    let background: String = admin
        .query_one(
            "SELECT run_id::text FROM storyos.agent_runs
              WHERE project_id = $1::text::uuid AND run_kind = 'memory_capture'",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let (other, _) = parent(&store, &admin, "92e", "130").await;

    assert_eq!(
        (
            record(&store, &scope, &subrun).await.is_some(),
            record(&store, &scope, &run_id).await,
            record(&store, &scope, &background).await,
            record(&store, &other, &subrun).await,
        ),
        (true, None, None, None)
    );

    assert!(
        store
            .agent_trace_calls(&other, &subrun, /*after*/ None)
            .await
            .unwrap()
            .is_none()
    );
    // A Host Tool Registration of a previous release can still own a Subrun.
    let earlier = uuid::Uuid::now_v7().to_string();
    admin
        .execute(
            "UPDATE storyos.tool_calls SET tool_registration_revision = $2::text::uuid
          WHERE run_id = $1::text::uuid AND function_name = 'start_subrun'",
            &[&run_id, &earlier],
        )
        .await
        .unwrap();
    let parent_calls = async || {
        store
            .agent_trace_calls(&scope, &run_id, /*after*/ None)
            .await
            .unwrap()
            .unwrap()
    };
    assert!(parent_calls().await.calls[0].subrun_id.is_none());
    admin.execute(
        "UPDATE storyos.model_attempts SET payload = jsonb_set(payload, '{step_snapshot,tool_exposure,tools}',
            replace((payload #> '{step_snapshot,tool_exposure,tools}')::text, $2, $3)::jsonb)
          WHERE run_id = $1::text::uuid AND decision_position = 0 AND attempt_role = 'decision'",
        &[&run_id, &storyos_core::HOST_TOOL_REGISTRATION.revision, &earlier],
    ).await.unwrap();
    let parent = parent_calls().await;
    assert_eq!(parent.calls[0].subrun_id.as_ref(), Some(&subrun));
    let child = store
        .agent_trace_calls(&scope, &subrun, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        child.parent_tool_call_id.as_ref(),
        Some(&parent.calls[0].tool_call_id)
    );
    // A Subrun Request must name the parent of its own ToolCall.
    admin.execute(
        "UPDATE storyos.subrun_requests SET parent_run_id = $2::text::uuid WHERE subrun_run_id = $1::text::uuid",
        &[&subrun, &background],
    ).await.unwrap();
    let page = store
        .agent_trace_calls(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    assert!(page.calls.iter().all(|call| call.subrun_id.is_none()));
    assert!(
        store
            .agent_trace_calls(&scope, &subrun, /*after*/ None)
            .await
            .unwrap()
            .is_none()
    );
}

/// Item 2 of #1836: on the Agent Plan Registration, a text that the Subrun writes among its
/// function calls is a `text` entry at its place among the entries of the calls. The final
/// answer is not an entry. The model serves the call of the parent, one response of the Subrun
/// with a text, a `read_chapter` call, and a second text, the `finish` call of the Subrun with its
/// answer, and the `finish` call of the parent (ADR 0111). No call of the Subrun has a Work Note
/// (ADR 0172).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_among_the_calls_of_a_subrun_is_an_entry_at_its_place() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let text = |id: &str, text: &str| {
        json!({"id": id, "type": "message", "role": "assistant", "status": "completed",
               "content": [{"type": "output_text", "text": text}]})
    };
    let output = [
        text("msg_01", "先读第一章。"),
        read_call("call_read"),
        text("msg_02", "再看结果。"),
    ];
    let mut subrun = vec![response("resp_910_read", Reference::Kept, &output)];
    subrun.push(subrun_finish_stream("resp_910_subrun"));
    let (scope, run_id, served) = plan_parent(&store, &admin, "910", subrun).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    (complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim))
        .await
        .unwrap();
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let text = |text: &str| SubrunStep::Text {
        text: text.to_owned(),
    };
    let notes: i64 = admin
        .query_one(
            "SELECT count(work_note) FROM storyos.tool_calls WHERE run_id = $1::text::uuid",
            &[&subrun],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);

    assert_eq!(
        (
            record(&store, &scope, &subrun).await,
            served.await.unwrap().len(),
            notes,
        ),
        (
            Some(SubrunRecord {
                title: "读".to_owned(),
                brief: "读第一章。".to_owned(),
                state: SubrunState::Completed,
                stop_reason: None,
                step_count: 2,
                steps: vec![
                    text("先读第一章。"),
                    SubrunStep::ChapterRead {
                        chapter_id: chapter_of(&admin, &run_id).await,
                        title: "第1章 Chapter A".to_owned(),
                    },
                    text("再看结果。"),
                ],
                answer: Some(ADVISORY.to_owned()),
            }),
            4,
            0,
        )
    );
}

/// #2174: a text entry of a Subrun is the text of the model, also when the record keeps it in
/// its escaped form. The response of the Subrun has a text with a backslash and U+0000, and a
/// `read_chapter` call. A Retrieve supplies the response of this Subrun without a Conversation.
/// A private read gives only the text on the original Attempt while the parent call is valid.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_entry_of_a_subrun_is_the_text_of_the_model() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let model_text = "先读\\第一章\0。";
    let text = json!({"id": "msg_01", "type": "message", "role": "assistant",
        "status": "completed", "content": [{"type": "output_text", "text": model_text}]});
    let body = json!({"id": "resp_913_read", "status": "completed",
        "output": [text, read_call("call_read")], "usage": {"input_tokens": 40, "output_tokens": 12}});
    let mut subrun = vec![
        crate::shared_tests::agent_run_retrieval::broken_stream("resp_913_read"),
        crate::shared_tests::agent_run_retrieval::http_reply(&body.to_string()),
    ];
    subrun.push(subrun_finish_stream("resp_913_subrun"));
    let (scope, run_id, served) = plan_parent(&store, &admin, "913", subrun).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    (complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim))
        .await
        .unwrap();
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let record = record(&store, &scope, &subrun).await.unwrap();

    let page = store
        .agent_trace_steps(&scope, &subrun, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let [original, retrieval, ..] = page.attempts.as_slice() else {
        panic!("expected a Create and its Retrieve")
    };
    assert_eq!(original.retrieval.as_deref(), Some("settled"));
    let private = async |attempt: &crate::AgentTraceAttempt, item| {
        store
            .agent_trace_item(&scope, &subrun, &attempt.attempt_id, item)
            .await
            .unwrap()
    };
    assert!(
        private(retrieval, crate::AgentTraceItem::OutputText(0))
            .await
            .is_none()
    );
    assert_eq!(
        private(original, crate::AgentTraceItem::OutputText(0))
            .await
            .unwrap()
            .content
            .as_deref(),
        Some(model_text)
    );
    assert!(
        private(original, crate::AgentTraceItem::OutputText(1))
            .await
            .is_none()
    );
    assert!(
        private(original, crate::AgentTraceItem::OutputSummary(0))
            .await
            .is_none()
    );
    admin
        .execute(
            "UPDATE storyos.tool_calls SET tool_registration_revision = gen_random_uuid()
          WHERE run_id = $1::text::uuid AND function_name = 'start_subrun'",
            &[&run_id],
        )
        .await
        .unwrap();
    assert!(
        private(original, crate::AgentTraceItem::OutputText(0))
            .await
            .is_none()
    );

    assert_eq!(
        (record.steps[0].clone(), served.await.unwrap().len()),
        (
            SubrunStep::Text {
                text: model_text.to_owned(),
            },
            5,
        )
    );
}

/// Item 2 of #1836: the text of a response of the last RunStep is the final answer, also beside a
/// function call that StoryOS does not execute, so it is not an entry. The Subrun reads Chapter A
/// in each of its first 11 RunSteps, and its response of RunStep 12 has a text and a
/// `read_chapter` call. The terminal response of RunStep 1 has no identity, so it has no response
/// reference, and its RunStep still counts.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_answer_beside_a_call_of_the_last_run_step_is_not_an_entry() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let reads = SUBRUN_MAX_RUN_STEPS - 1;
    let mut subrun: Vec<String> = (0..reads)
        .map(|step| {
            response(
                &format!("resp_911_{step}"),
                if step > 0 {
                    Reference::Kept
                } else {
                    Reference::Absent
                },
                &[read_call(&format!("call_{step}"))],
            )
        })
        .collect();
    let answer = json!({"id": "msg_01", "type": "message", "role": "assistant",
        "status": "completed", "content": [{"type": "output_text", "text": "灯在渡口。"}]});
    subrun.push(response(
        "resp_911_last",
        Reference::Kept,
        &[answer, read_call("call_last")],
    ));
    let (scope, run_id, served) = plan_parent(&store, &admin, "911", subrun).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    (complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim))
        .await
        .unwrap();
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let record = record(&store, &scope, &subrun).await.unwrap();
    let read = SubrunStep::ChapterRead {
        chapter_id: chapter_of(&admin, &run_id).await,
        title: "第1章 Chapter A".to_owned(),
    };

    assert_eq!(
        (
            record.state,
            record.step_count,
            record.steps,
            record.answer,
            served.await.unwrap().len(),
        ),
        (
            SubrunState::Completed,
            12,
            vec![read; 11],
            Some("灯在渡口。".to_owned()),
            14,
        )
    );
}

/// Item 2 of #1836: a text beside a function call batch that makes no Decision is not a final
/// answer, so it is an entry. The first response of the Subrun has a text and a call with no name,
/// so its batch is not valid.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_beside_an_invalid_batch_is_an_entry() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let text = json!({"id": "msg_01", "type": "message", "role": "assistant",
        "status": "completed", "content": [{"type": "output_text", "text": "先读第一章。"}]});
    let mut call = read_call("call_read");
    call["name"] = json!("");
    let subrun = vec![response("resp_912_read", Reference::Kept, &[text, call])];
    let (scope, run_id, served) = plan_parent(&store, &admin, "912", subrun).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    (complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim))
        .await
        .unwrap();
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let record = record(&store, &scope, &subrun).await.unwrap();
    let text = SubrunStep::Text {
        text: "先读第一章。".to_owned(),
    };

    assert_eq!(
        (record.state, record.steps, served.await.unwrap().len()),
        (SubrunState::NoResult, vec![text], 3)
    );
}

/// A `read_chapter` call of Chapter 1 with the call identifier `call_id`.
fn read_call(call_id: &str) -> serde_json::Value {
    json!({"id": format!("fc_{call_id}"), "type": "function_call", "status": "completed",
           "call_id": call_id, "name": "read_chapter",
           "arguments": r#"{"chapter":1,"first_block":null,"last_block":null}"#})
}

/// Whether a scripted response has its identity, and thus a response reference.
#[derive(Clone, Copy, PartialEq)]
enum Reference {
    Kept,
    Absent,
}

/// One completed response `id` with the output items `output`.
fn response(id: &str, reference: Reference, output: &[serde_json::Value]) -> String {
    let id = (reference == Reference::Kept).then_some(id);
    let mut events = vec![json!({"type": "response.created",
        "response": {"id": id, "status": "in_progress", "output": []}})];
    events.extend((output.iter().enumerate()).map(|(index, item)| {
        json!({"type": "response.output_item.done", "output_index": index, "item": item})
    }));
    events.push(json!({"type": "response.completed", "response": {"id": id,
        "status": "completed", "output": output,
        "usage": {"input_tokens": 40, "output_tokens": 12}}}));
    sse(&events)
}
