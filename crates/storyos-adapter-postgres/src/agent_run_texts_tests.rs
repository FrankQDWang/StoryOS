//! Each Kept Text and each Work Note of a Run after its work (ADR 0177, issue 2770), in the Run read
//! and in the Conversation read, and the turn of that Run in the next request. Test prefixes `825` to
//! `827`, `857` to `859`, `8e2` to `8e4`, `97e`, `97f`, `a6c` to `a6f`, and `d3b`.

use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunReadSelection, CacheUse, ModelDispatchStore as _, ModelProviderAdapter, ModelResponse,
    ModelUsage, NextDispatchWork, Observation, ProjectConversationReader as _, ProjectScope,
    RunTimelineItem, ToolDispatchStore as _,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{AgentRunStatus, NativeStreamItem, StreamItemState};

use crate::PostgresProjectReader;
use crate::agent_run_preview::change_tests::{projection, provisional, record};
use crate::create_agent_run::earlier_turns::tests::{next_run, sent, turns};
use crate::shared_tests::agent_run_finish_rule::{finish_item, text_item};
use crate::shared_tests::agent_run_steering::{cancellation, queued, steering};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::claim_run;

const MESSAGE: &str = "Help with this passage.";
const TEXT: &str = "雾港在海湾最北端。";

/// The status, the texts and the inputs of the Run Timeline, and the results of the Run `run_id`,
/// which the Conversation read of the Run with the prefix `first` also gives.
async fn shown(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    first: &str,
    run_id: &str,
) -> Value {
    let of = |status: AgentRunStatus,
              timeline: &[RunTimelineItem],
              results: &[AgentRunResultInspect]| {
        let timeline: Vec<Value> = (timeline.iter())
            .filter_map(|item| match item {
                RunTimelineItem::WorkNote { text, .. } => Some(json!(["work_note", text])),
                RunTimelineItem::KeptText { text, .. } => Some(json!(["kept_text", text])),
                RunTimelineItem::SteeringInput(input) => {
                    Some(json!(["input", input.author_message]))
                }
                RunTimelineItem::ToolUse { .. } | RunTimelineItem::Subrun(_) => None,
            })
            .collect();
        let results: Vec<Value> = (results.iter())
            .map(|result| match result {
                AgentRunResultInspect::Answer { text, .. } => json!(["answer", text]),
                other => json!(format!("{other:?}")),
            })
            .collect();
        json!([format!("{status:?}"), timeline, results])
    };
    let run = (store.read_agent_run(scope, run_id, &AgentRunReadSelection::Current))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(run.run_preview, None);
    let conversation = format!("018f0000-0000-7001-8000-00000006{first}6");
    let listed = (store.read_project_conversation(scope, &conversation, None, 5))
        .await
        .unwrap()
        .unwrap();
    let listed = (listed.newest_first.iter())
        .find(|run| run.run_id == run_id)
        .unwrap();
    let shown = of(run.status, &run.timeline.unwrap(), &run.results.unwrap());
    assert_eq!(
        of(listed.status, &listed.shown.timeline, &listed.shown.results),
        shown
    );
    shown
}

/// How far the response of a Run came before its end.
enum Came {
    /// The model still writes it.
    Started,
    /// Its Decision and its calls are stored.
    Stored,
    /// The route cut it: the terminal response has the items.
    Cut,
    /// The provider ended it with a failure: the terminal response has no item.
    Failed,
}

fn read_chapter() -> NativeStreamItem {
    NativeStreamItem {
        name: Some("read_chapter".to_owned()),
        arguments: Some(r#"{"chapter":1,"first_block":null,"last_block":null}"#.to_owned()),
        ..finish_item("call_read")
    }
}

/// The response with `items` comes to the Run `run_id` as far as `came`, and then the author stops the
/// Run, except after a cut.
async fn end_after(
    store: &PostgresProjectReader,
    admin: &crate::statement_cache::Client,
    (scope, run_id, suffix): (&ProjectScope, &str, u16),
    items: Vec<NativeStreamItem>,
    came: Came,
) {
    let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
    let adapters = <FakeDestination as ModelProviderAdapter>::ADAPTERS;
    let request = match store.next_dispatch_work(&claim, adapters).await.unwrap() {
        NextDispatchWork::Request(request) => request,
        other => panic!("the Run has no request: {other:?}"),
    };
    let dispatch = (store.commit_dispatch_claim(&claim, &request, &projection()))
        .await
        .unwrap()
        .unwrap();
    (store.append_model_stream_events(&claim, &dispatch, &provisional(&items), None))
        .await
        .unwrap();
    let response = |state| {
        Observation::Terminal(ModelResponse {
            state,
            items: items.clone(),
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: None,
        })
    };
    let exchange = (&dispatch, &*request);
    match came {
        Came::Started => {}
        Came::Stored => {
            record(store, &claim, exchange, response(StreamItemState::Complete)).await;
        }
        Came::Cut | Came::Failed => {
            let mut end = response(StreamItemState::Incomplete);
            if let (Came::Failed, Observation::Terminal(response)) = (came, &mut end) {
                response.state = StreamItemState::Failed;
                response.items.clear();
            }
            record(store, &claim, exchange, end).await;
            assert!(store.next_tool_call(&claim).await.unwrap().is_none());
            store.next_dispatch_work(&claim, adapters).await.unwrap();
            return;
        }
    }
    let stop = cancellation(store, scope, suffix, run_id).await;
    store
        .cancel_agent_run(&stop.envelope, &stop.input)
        .await
        .unwrap();
}

/// A text with no Tool call after it stays as a Kept Text after a stop and after a cut response, and
/// the next request has it as the cut answer. A text beside another stored call stays a Work Note, and
/// the next request does not have it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_that_the_end_of_the_run_cut_is_a_kept_text_and_goes_to_the_next_request() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let text = || text_item(TEXT);
    let cases = [
        (
            "a stop while the text grows",
            (["825", "826"], 0x8258),
            (vec![text()], Came::Started),
            ("Cancelled", "kept_text", "stopped"),
        ),
        (
            "a stop while a call is not stored",
            (["827", "8e2"], 0x8278),
            (vec![text(), read_chapter()], Came::Started),
            ("Cancelled", "kept_text", "stopped"),
        ),
        (
            "a stop after a text with no call",
            (["8e3", "8e4"], 0x8e38),
            (vec![text()], Came::Stored),
            ("Cancelled", "kept_text", "stopped"),
        ),
        (
            "a stop after a text with finish",
            (["97e", "97f"], 0x97e8),
            (vec![text(), finish_item("call_finish")], Came::Stored),
            ("Cancelled", "kept_text", "stopped"),
        ),
        (
            "a stop after a text with another call",
            (["a6c", "a6d"], 0xa6c8),
            (vec![text(), read_chapter()], Came::Stored),
            ("Cancelled", "work_note", "stopped"),
        ),
        (
            "a cut response",
            (["a6e", "a6f"], 0xa6e8),
            (vec![text()], Came::Cut),
            ("Completed", "kept_text", "not_received"),
        ),
        (
            "a failed response with no item",
            (["857", "858"], 0x8578),
            (vec![text()], Came::Failed),
            ("Completed", "kept_text", "not_received"),
        ),
    ];
    for (case, ([lead, next], suffix), (items, came), (status, kind, reason)) in cases {
        let (scope, chapter_id, run_id) = queued(&store, lead).await;
        end_after(&store, &admin, (&scope, &run_id, suffix), items, came).await;
        let ended = shown(&store, &scope, lead, &run_id).await;
        let project = (&scope, chapter_id.as_str());
        let next = next_run(&store, &admin, project, lead, "Why?", next).await;
        let turn: &[(&str, &str)] = match kind {
            "kept_text" => &[("author", MESSAGE), ("answer", TEXT), ("no_answer", reason)],
            _ => &[("author", MESSAGE), ("no_answer", reason)],
        };

        assert_eq!(
            (ended, sent(&admin, &next).await),
            (
                json!([status, [[kind, TEXT]], []]),
                json!([["decision", 0, false, turns(&[turn])]]),
            ),
            "{case}"
        );
    }
}

/// A Run waits after an error, and the author sends a steering input: the text from before stays above
/// the input.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_text_of_a_run_that_waits_stays_before_a_later_steering_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued(&store, "d3b").await;
    let run = (&scope, run_id.as_str(), 0xd3b8);
    end_after(&store, &admin, run, vec![text_item(TEXT)], Came::Started).await;
    admin
        .execute(
            "UPDATE storyos.agent_runs
                SET status = 'waiting', settlement = '{\"kind\": \"outcome_unknown\"}'
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let waiting = shown(&store, &scope, "d3b", &run_id).await;
    let input = steering(&store, &scope, 0xd3b9, &run_id, "Go on.", None).await;
    store
        .steer_agent_run(&input.envelope, &input.input)
        .await
        .unwrap();
    let steered = shown(&store, &scope, "d3b", &run_id).await;

    assert_eq!(
        [waiting, steered],
        [
            json!(["Waiting", [["kept_text", TEXT]], []]),
            json!(["Waiting", [["kept_text", TEXT], ["input", "Go on."]], []]),
        ]
    );
}

/// A Run from before 2027-01-01 has a Work Note at each call of one response (ADR 0172): each of them
/// stays at its call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_call_of_an_earlier_run_keeps_its_own_work_note() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued(&store, "859").await;
    let calls = ["call_a", "call_b", "call_c"].map(|call_id| NativeStreamItem {
        item_id: format!("fc_{call_id}"),
        call_id: Some(call_id.to_owned()),
        ..read_chapter()
    });
    let run = (&scope, run_id.as_str(), 0x8598);
    end_after(&store, &admin, run, calls.into(), Came::Stored).await;
    admin
        .execute(
            "UPDATE storyos.tool_calls SET work_note = 'Note ' || call_position
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();

    let notes = ["Note 0", "Note 1", "Note 2"].map(|note| json!(["work_note", note]));
    assert_eq!(
        shown(&store, &scope, "859", &run_id).await,
        json!(["Cancelled", notes, []])
    );
}
