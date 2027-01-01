//! The Work Note of the Run read: the text that the model writes beside its calls (ADR 0172). Test
//! prefixes `35b` to `35f`, and `e8f`.

use storyos_application::{
    AgentRunReadSelection, AgentRunRecord, NoContractFaults, RunTimelineItem, complete_agent_run,
};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{AgentRunStatus, NativeStreamItem};

use super::tests::{reads_between_the_store_and_the_settlement, texts};
use crate::shared_tests::agent_run_compaction_summary::{SPACE_TEXT, streamed};
use crate::shared_tests::agent_run_finish_rule::{finish_item, text_item};
use crate::shared_tests::agent_run_retrieval::{
    adapter, complete_plan, destination, plan_run, research_run,
};
use crate::shared_tests::agent_run_tool_call::text_and_call_stream;
use crate::shared_tests::agent_run_tool_exposure::{finish_stream, sse};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run};
use crate::shared_tests::run_timeline_items::tool_uses;

/// The Work Notes and the Kept Texts of the Run Timeline of `run`.
fn stored_texts(run: &AgentRunRecord) -> [Vec<String>; 2] {
    let texts = |of: fn(&RunTimelineItem) -> Option<&String>| {
        let items = run.timeline.iter().flatten();
        items.filter_map(of).cloned().collect()
    };
    [
        texts(|item| match item {
            RunTimelineItem::WorkNote { text, .. } => Some(text),
            _ => None,
        }),
        texts(|item| match item {
            RunTimelineItem::KeptText { text, .. } => Some(text),
            _ => None,
        }),
    ]
}

/// Issue 2752, rows 1 to 3 and 9: the text beside a call, also beside `finish`, is the started Work
/// Note of the Run Preview. The read after the store of the call gives the same text in the Run
/// Timeline, and not in the Run Preview: a Work Note, or beside `finish` a Kept Text (ADR 0177). When
/// the Run settles at the `finish` call, the same read has the text only as its answer (ADR 0174).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_started_work_note_goes_to_the_run_timeline_with_its_stored_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let note = "雾港在海湾最北端。";
    let read_chapter = NativeStreamItem {
        name: Some("read_chapter".to_owned()),
        arguments: Some(r#"{"chapter":1,"first_block":null,"last_block":null}"#.to_owned()),
        ..finish_item("call_read")
    };
    let mut reads = Vec::new();
    for (lead, call) in [("35b", read_chapter), ("e8f", finish_item("call_finish"))] {
        let items = vec![text_item(note), call];
        let (of_run, settled) =
            reads_between_the_store_and_the_settlement(lead, false, items).await;
        reads.push((of_run.map(|run| (texts(&run), stored_texts(&run))), settled));
    }
    let expected = |ends: bool| {
        let note = || vec![note.to_owned()];
        let none = || [Vec::new(), Vec::new()];
        let stored = || match ends {
            true => [Vec::new(), note()],
            false => [note(), Vec::new()],
        };
        let claimed = |decision, started, stored| {
            let shown = (AgentRunStatus::Claimed, decision, None, None, started);
            (shown, stored)
        };
        let answer = (
            AgentRunStatus::Completed,
            "advisory",
            Some(note().remove(0)),
            None,
            None,
        );
        let reads = [
            claimed("absent", Some(note()), none()),
            claimed("tool_request", None, stored()),
            match ends {
                true => (answer, none()),
                // The next RunStep has no Decision yet.
                false => claimed("absent", None, stored()),
            },
        ];
        (reads, ends)
    };

    assert_eq!(reads, [expected(false), expected(true)]);
}

/// Issue 2752, row 4: the text beside a call stays a Work Note of the Run read when StoryOS refuses
/// the call, for its arguments and for a name that is no Tool of the Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_text_beside_a_refused_call_stays_a_work_note() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut reads = Vec::new();
    for (prefix, name, arguments) in [
        ("35c", "web_fetch", r#"{"urls":[]}"#),
        ("35d", "read_poem", "{}"),
    ] {
        let reference = format!("resp_{prefix}");
        let (base, served) = destination(vec![
            text_and_call_stream(&reference, "call_01", name, arguments, "completed"),
            finish_stream(&format!("{reference}b")),
        ])
        .await;
        let (scope, run_id) = research_run(&store, &admin, prefix, &base).await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
            .await
            .unwrap();
        served.await.unwrap();
        let run = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        let state: String = (admin
            .query_one(
                "SELECT state FROM storyos.tool_calls
                  WHERE run_id = $1::text::uuid AND decision_position = 0",
                &[&run_id],
            )
            .await)
            .unwrap()
            .get(0);
        reads.push((state, stored_texts(&run), tool_uses(&run.timeline.unwrap())));
    }

    let expected = (
        "refused".to_owned(),
        [vec!["Looking it up.".to_owned()], Vec::new()],
        Vec::new(),
    );
    assert_eq!(reads, [expected.clone(), expected]);
}

/// Issue 2752, row 7, after a Proposal: the Run Preview gives the complete text with no call. It is the
/// answer from the commit of its Decision, and no Work Note.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_with_no_call_after_a_proposal_is_the_answer_from_its_decision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let answer = "我收短了结尾。";
    let items = vec![text_item(answer)];
    let (reads, settled) = reads_between_the_store_and_the_settlement("35f", true, items).await;
    let read = |status, shown: Option<&str>, notes| {
        (
            status,
            "prose_change",
            None,
            shown.map(str::to_owned),
            notes,
        )
    };

    assert_eq!(
        (reads.each_ref().map(texts), settled),
        (
            [
                read(AgentRunStatus::Claimed, None, Some(vec![answer.to_owned()])),
                read(AgentRunStatus::Claimed, Some(answer), None),
                read(AgentRunStatus::Completed, None, None),
            ],
            true,
        )
    );
}

/// Issue 2752, row 8: the request of the last RunStep permits no call, so its text is the answer of
/// the Run Preview from its first character, and no Work Note. The Run writes only a space in each
/// RunStep before it. The read has no Decision, as while the model writes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_text_of_the_last_run_step_is_the_answer_of_the_run_preview() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let answer = "雾港在海湾最北端。";
    let last = usize::try_from(storyos_core::MAX_RUN_STEPS).unwrap() - 1;
    let replies: Vec<_> = (0..=last)
        .map(|step| {
            let text = if step == last { answer } else { SPACE_TEXT };
            sse(&streamed(&format!("resp_35e_{step}"), text))
        })
        .collect();
    let (scope, _, run_id, served) = plan_run(&store, &admin, "35e", replies).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    let loaded = super::load(&admin, &scope, &run_id, &last.to_string())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(served.await.unwrap().len(), last + 1);
    assert_eq!(
        super::inspect(loaded),
        Some(RunPreviewInspect {
            answer_text: Some(answer.to_owned()),
            change_texts: None,
            work_notes: None,
        })
    );
}
