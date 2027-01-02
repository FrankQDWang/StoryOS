//! The Tool Uses of a Run, in the Run read (ADR 0119), and the Work Notes of its responses (ADR 0172).
//! Test prefix leads `ac`, `188`, `1a8`, `be8`, `e18`, `e90`, and `feb` to `fef`.

use storyos_adapter_fake_destination::EMBEDDING_REJECTION_MARKER;
use storyos_application::{
    AgentRunReadSelection, ConversationSelection, ProjectScope, RunTimelineItem,
};
use storyos_core::{
    AgentRunStatus, NO_SEARCH_BY_MEANING, PROPOSE_EDIT_TOOL_SPEC, READ_CHAPTER_TOOL_SPEC,
    SEARCH_MANUSCRIPT_TOOL_SPEC, ToolUse, ToolUseState,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_propose_edit_revise::blocks;
use crate::shared_tests::agent_run_read_chapter::project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{admitted, head};
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::project_embedding_binding::{FAKE, embedding_project};

fn chapter_read(number: u32, chapter_id: &str, title: &str) -> ToolUse {
    ToolUse::ChapterRead {
        state: ToolUseState::Done,
        number: Some(number),
        read: Some((chapter_id.to_owned(), title.to_owned())),
    }
}

fn keyword_search(query: &str, matches: u32) -> ToolUse {
    ToolUse::KeywordSearch {
        state: ToolUseState::Done,
        query: query.to_owned(),
        matches: Some(matches),
    }
}

fn hybrid_search(question: &str, passages: u32) -> ToolUse {
    ToolUse::HybridSearch {
        state: ToolUseState::Done,
        question: question.to_owned(),
        passages: Some(passages),
        exact_terms: None,
    }
}

/// A search by meaning that found only the passages with `terms`.
fn exact_terms(question: &str, terms: &[&str]) -> ToolUse {
    ToolUse::HybridSearch {
        state: ToolUseState::Done,
        question: question.to_owned(),
        passages: Some(0),
        exact_terms: Some(terms.iter().map(|term| (*term).to_owned()).collect()),
    }
}

/// The Tool Uses of the Run Timeline of the Run read of `run_id` in the Project Scope `scope`
/// (`Some(None)` when the read has no Run Timeline), or `None` when the read in that Scope has no
/// Run.
async fn uses(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
) -> Option<Option<Vec<ToolUse>>> {
    store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .map(|run| {
            (run.timeline.as_deref()).map(crate::shared_tests::run_timeline_items::tool_uses)
        })
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_names_each_settled_call_in_call_order() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let blocks = ["Lin ran.", "The bell."];
    let (scope, chapter_a, fog, _) = project(&store, &admin, "ac1", 0xbd10, &blocks).await;
    // One search, two reads of Chapter A, one read of Fog, and one read of a number that no
    // Chapter has, in one response.
    let message = "SCRIPT:search_manuscript Lin\nSCRIPT:read_chapter 1\n\
                   SCRIPT:read_chapter 1:2-null\nSCRIPT:read_chapter 2\nSCRIPT:read_chapter 3";
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_a, "ac2", message, new).await;
    complete(&store, &admin, &scope, &run_id).await;
    let run = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let attempt_id = run.model.as_ref().unwrap().model_attempt_id.clone();
    let attempt = store
        .read_agent_run(
            &scope,
            &run_id,
            &AgentRunReadSelection::ModelAttempt(attempt_id),
        )
        .await
        .unwrap()
        .unwrap();
    let states: Vec<String> = admin
        .query(
            "SELECT state FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND function_name <> 'finish'
              ORDER BY decision_position, call_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();

    // Each settled call is one entry, also the second read of Chapter A, and the refused read gives
    // none. A read of one Model Attempt has no Run Timeline.
    assert_eq!(
        (
            run.status,
            states,
            (run.timeline.as_deref()).map(crate::shared_tests::run_timeline_items::tool_uses),
            attempt.timeline,
        ),
        (
            AgentRunStatus::Completed,
            ["settled", "settled", "settled", "settled", "refused"]
                .map(str::to_owned)
                .to_vec(),
            Some(vec![
                keyword_search("Lin", 1),
                chapter_read(1, &chapter_a, "第1章 Chapter A"),
                chapter_read(1, &chapter_a, "第1章 Chapter A"),
                chapter_read(2, &fog, "第2章 Fog"),
            ]),
            None,
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_run_read_names_only_the_uses_of_its_own_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut runs = Vec::new();
    for (lead, suffix, prefix, query) in
        [("ac3", 0xbd20, "ac4", "Lin"), ("ac5", 0xbd30, "ac6", "Mei")]
    {
        let (scope, chapter_a, fog, _) =
            project(&store, &admin, lead, suffix, &["Lin met Mei."]).await;
        let message = format!("SCRIPT:search_manuscript {query}\nSCRIPT:read_chapter 2");
        let new = ConversationSelection::New;
        let run_id = admitted(&store, &scope, &chapter_a, prefix, &message, new).await;
        complete(&store, &admin, &scope, &run_id).await;
        runs.push((scope, run_id, fog, query));
    }
    let mut got = Vec::new();
    for (scope, run_id, _, _) in &runs {
        got.push(uses(&store, scope, run_id).await);
    }

    // Each Run read has only the entries of its own Run, and the read of a Run in the Scope of
    // the other Project has no Run.
    assert_eq!(
        got,
        runs.iter()
            .map(|(_, _, fog, query)| Some(Some(vec![
                keyword_search(query, 1),
                chapter_read(2, fog, "第2章 Fog")
            ])))
            .collect::<Vec<_>>()
    );
    assert_eq!(uses(&store, &runs[1].0, &runs[0].1).await, None);
}

/// Each settled `hybrid_search_manuscript` call is one entry, also a second call of the same
/// question.
/// A call that settled with the exact-term list only, because the embedding request of its
/// question gave no vector, gives the entry. A refused call gives no entry. A Run of another Project has only its own entries: its
/// call is refused because the Project has no embedding use binding.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_names_each_question_of_a_hybrid_search_only_in_its_own_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (plain, admin) = stores().await;
    let store = plain.clone().with_embedding_registration(FAKE);
    let (bound, chapter_id, first) = embedding_project(&store, &admin, ["feb", "fec"], FAKE).await;
    complete(&store, &admin, &bound, &first).await;
    // A hybrid search, a keyword search, the same question again with no term, an empty
    // question, and two questions whose embedding request is rejected, the second with no term.
    let rejected = format!("{EMBEDDING_REJECTION_MARKER} 钟声从哪里来？");
    let termless = format!("{EMBEDDING_REJECTION_MARKER} 谁不上船？");
    let message = format!(
        "SCRIPT:hybrid_search_manuscript 谁在渡口等船？|Lin\nSCRIPT:search_manuscript Lin\n\
         SCRIPT:hybrid_search_manuscript 谁在渡口等船？\n\
         SCRIPT:hybrid_search_manuscript |Lin\nSCRIPT:hybrid_search_manuscript {rejected}|Lin|Mei\n\
         SCRIPT:hybrid_search_manuscript {termless}"
    );
    let new = ConversationSelection::New;
    let used = admitted(&store, &bound, &chapter_id, "fed", &message, new).await;
    complete(&store, &admin, &bound, &used).await;
    let (other, other_chapter, _, _) = project(&plain, &admin, "fee", 0xfef8, &["Lin ran."]).await;
    let message =
        "SCRIPT:hybrid_search_manuscript 谁在渡口等船？\nSCRIPT:search_manuscript 谁在渡口等船？";
    let new = ConversationSelection::New;
    let unbound = admitted(&plain, &other, &other_chapter, "fef", message, new).await;
    complete(&plain, &admin, &other, &unbound).await;
    // The Run of each hybrid search call (true for the Run of the bound Project), its state, and
    // whether its result is the exact-term list only.
    let states: Vec<(bool, String, bool)> = admin
        .query(
            "SELECT run_id = $2::text::uuid, state,
                    COALESCE(starts_with(result_text, $1), false)
               FROM storyos.tool_calls
              WHERE run_id IN ($2::text::uuid, $3::text::uuid)
                AND function_name = 'hybrid_search_manuscript'
              ORDER BY run_id = $2::text::uuid DESC, decision_position, call_position",
            &[&NO_SEARCH_BY_MEANING, &used, &unbound],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1), row.get(/*idx*/ 2)))
        .collect();

    // Only the call of the rejected request has the exact-term list only. The Run of the other
    // Project gets no entry for its refused call.
    assert_eq!(
        (
            states,
            uses(&store, &bound, &used).await,
            uses(&store, &bound, &first).await,
            uses(&plain, &other, &unbound).await,
            uses(&plain, &other, &used).await,
        ),
        (
            [
                (true, "settled", false),
                (true, "settled", false),
                (true, "refused", false),
                (true, "settled", true),
                (true, "settled", true),
                (false, "refused", false),
            ]
            .map(|(bound, state, exact)| (bound, state.to_owned(), exact))
            .to_vec(),
            Some(Some(vec![
                hybrid_search("谁在渡口等船？", 0),
                keyword_search("Lin", 0),
                hybrid_search("谁在渡口等船？", 0),
                exact_terms(&rejected, &["Lin", "Mei"]),
                exact_terms(&termless, &[]),
            ])),
            Some(Some(Vec::new())),
            Some(Some(vec![keyword_search("谁在渡口等船？", 0)])),
            None,
        )
    );
}

/// The statement of the stored calls gives only the part of each result that the rules read: the
/// first two lines of a Chapter read and of a search.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_statement_selects_only_the_part_of_each_result_that_the_rules_read() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let blocks = ["Lin ran.", "The bell.", "Lin came back."];
    let (scope, chapter_a, _, _) = project(&store, &admin, "188", 0xbd40, &blocks).await;
    let message = "SCRIPT:search_manuscript Lin\nSCRIPT:read_chapter 1";
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_a, "1a8", message, new).await;
    complete(&store, &admin, &scope, &run_id).await;
    let revisions = [
        READ_CHAPTER_TOOL_SPEC.revision,
        SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
    ];
    let stored: Vec<(Option<String>, Option<String>)> = admin
        .query(
            "SELECT tool_spec_revision, result_text FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND tool_spec_revision = ANY($2::text[])
              ORDER BY decision_position, call_position",
            &[&run_id, &revisions.as_slice()],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect();
    let selected = super::shown_calls(&admin, &scope, &run_id).await;
    let selected: Vec<(Option<String>, Option<String>)> = (selected.unwrap().into_iter())
        .map(|call| (call.tool_spec_revision, call.result_text))
        .collect();
    let head = |text: &Option<String>| {
        text.as_deref()
            .map(|text| text.lines().take(2).collect::<Vec<_>>().join("\n"))
    };

    assert_eq!(
        (
            selected,
            stored
                .iter()
                .map(|(_, text)| text.as_deref().map(|text| text.lines().count() > 2))
                .collect::<Vec<_>>(),
        ),
        (
            vec![
                (stored[0].0.clone(), head(&stored[0].1)),
                (stored[1].0.clone(), head(&stored[1].1)),
            ],
            vec![Some(true), Some(true)],
        )
    );
}

/// Issue 2752, rows 3 and 5: the fake model writes a text beside two `read_chapter` calls of one
/// response. The store keeps it in the column of the first call, and the Run Timeline gives it one
/// time, before the Tool Use of that call (ADR 0172).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_gives_the_work_note_of_a_call_before_its_tool_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let blocks = ["Lin ran.", "The bell."];
    let (scope, chapter_a, _, _) = project(&store, &admin, "ac7", 0xbd50, &blocks).await;
    let message = "SCRIPT:read_chapter 1,1|先读第一章。";
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_a, "be8", message, new).await;
    complete(&store, &admin, &scope, &run_id).await;
    let rows: Vec<(String, String, Option<String>, String, String)> = admin
        .query(
            "SELECT function_name, tool_call_id::text, work_note, arguments::text, argument_digest
               FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND function_name <> 'finish'
              ORDER BY decision_position, call_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| {
            (
                row.get(/*idx*/ 0),
                row.get(/*idx*/ 1),
                row.get(/*idx*/ 2),
                row.get(/*idx*/ 3),
                row.get(/*idx*/ 4),
            )
        })
        .collect();
    let (read, later) = (&rows[0], &rows[1]);
    let arguments: serde_json::Value = serde_json::from_str(&read.3).unwrap();
    let digest = storyos_core::canonical_json(&arguments);
    let run = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(
        (
            [&read.0, &later.0],
            [&read.2, &later.2],
            arguments,
            read.4.clone(),
        ),
        (
            ["read_chapter", "read_chapter"]
                .map(str::to_owned)
                .each_ref(),
            [&Some("先读第一章。".to_owned()), &None],
            serde_json::json!({"chapter": 1, "first_block": null, "last_block": null}),
            format!("sha256:{}", storyos_core::hex_sha256(digest.as_bytes())),
        )
    );
    assert_eq!(
        run.timeline,
        Some(vec![
            RunTimelineItem::WorkNote {
                tool_call_id: read.1.clone(),
                text: "先读第一章。".to_owned(),
            },
            RunTimelineItem::ToolUse {
                tool_call_id: read.1.clone(),
                tool_use: chapter_read(1, &chapter_a, "第1章 Chapter A"),
            },
            RunTimelineItem::ToolUse {
                tool_call_id: later.1.clone(),
                tool_use: chapter_read(1, &chapter_a, "第1章 Chapter A"),
            },
        ])
    );
}

/// Finding 3 of issue 2524: the Tool Use of a `propose_edit` call gives no fact of its arguments,
/// so the read takes none of them (issue 2547). A `propose_edit` call with a Work Note (the fake
/// writes no text beside it, so the setup puts one in its column) has its note and `null`
/// arguments, and its stored arguments do not change. The Run Timeline gives the change at the
/// place of its call: after the read of the RunStep before it. Its Proposal names the same call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_gives_a_change_at_its_place_and_takes_no_arguments_of_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_a, _, _) = project(&store, &admin, "e18", 0xbd60, &["Lin ran."]).await;
    let (revision, _) = head(&admin, &chapter_a).await;
    let block = blocks(&admin, &revision).await.remove(0);
    let message = format!("SCRIPT:read_chapter 1|先读第一章。\nSCRIPT:propose_block {block}");
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_a, "e90", &message, new).await;
    crate::shared_tests::agent_run_propose_edit::complete(&store, &admin, &scope, &run_id).await;
    let stored = admin
        .query_one(
            "UPDATE storyos.tool_calls SET work_note = '先改第一段。'
              WHERE run_id = $1::text::uuid AND tool_spec_revision = $2
              RETURNING arguments::text, tool_call_id::text",
            &[&run_id, &PROPOSE_EDIT_TOOL_SPEC.revision],
        )
        .await
        .unwrap();
    let (stored, change): (String, String) = (stored.get(/*idx*/ 0), stored.get(/*idx*/ 1));
    let calls = super::shown_calls(&admin, &scope, &run_id).await.unwrap();
    let first = calls[0].tool_call_id.clone();
    let read: Vec<_> = (calls.into_iter().skip(1))
        .map(|call| (call.tool_spec_revision, call.arguments))
        .collect();
    let run = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(
        (
            read,
            serde_json::from_str::<serde_json::Value>(&stored).unwrap()["changes"].is_array()
        ),
        (
            vec![(
                Some(PROPOSE_EDIT_TOOL_SPEC.revision.to_owned()),
                serde_json::Value::Null,
            )],
            true,
        )
    );
    let of_calls: Vec<&String> = (run.results.iter().flatten())
        .filter_map(|result| match result {
            storyos_contracts::AgentRunResultInspect::Proposal { tool_call_id, .. } => {
                Some(tool_call_id)
            }
            _ => None,
        })
        .collect();
    assert_eq!(of_calls, [&change]);
    assert_eq!(
        run.timeline,
        Some(vec![
            RunTimelineItem::WorkNote {
                tool_call_id: first.clone(),
                text: "先读第一章。".to_owned(),
            },
            RunTimelineItem::ToolUse {
                tool_call_id: first,
                tool_use: chapter_read(1, &chapter_a, "第1章 Chapter A"),
            },
            // The response also has the `finish` call, so its text is the answer (ADR 0174).
            RunTimelineItem::ToolUse {
                tool_call_id: change,
                tool_use: ToolUse::ChangeProposal {
                    state: ToolUseState::Done,
                },
            },
        ])
    );
}
