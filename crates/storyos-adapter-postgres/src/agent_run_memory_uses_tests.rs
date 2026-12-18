//! The Memory uses of the final answer of a Run (ADR 0131): the Host check of each row against
//! the facts of the Run, the place of a sentence in the text that the Run read, the present
//! state of an entry, a search result, and a stored `finish` call with no list. Test prefixes
//! `1e8`, `238`, `268`, `2a8`, `2b8`, and `308`.

use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_application::{AgentRunReadSelection, AgentRunReadStore, ConversationSelection};
use storyos_contracts::AgentRunResultInspect;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_steering::queued;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::memory_entries::write_versions;

/// The text of the entry 2, whose second sentence is a quoted speech.
const BELL_TEXT: &str = "铜铃会再响。“铃声在第三章。”";

/// Each Memory use of the Run read of `run_id` as one value: the entry number, the type, the
/// title, the sentence, its number, and the present state.
async fn uses(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &storyos_application::ProjectScope,
    run_id: &str,
) -> Value {
    let run = store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let mut shown = Vec::new();
    for result in run.results.unwrap_or_default() {
        if let AgentRunResultInspect::MemoryUse {
            memory_entry_id,
            entry_type,
            title,
            sentence,
            sentence_number,
            current,
            ..
        } = result
        {
            let number: i64 = admin
                .query_one(
                    "SELECT DISTINCT entry_number::bigint FROM storyos.memory_entry_versions
                      WHERE memory_entry_id = $1::text::uuid",
                    &[&memory_entry_id],
                )
                .await
                .unwrap()
                .get(/*idx*/ 0);
            shown.push(json!([
                number,
                entry_type,
                title,
                sentence,
                sentence_number,
                current
            ]));
        }
    }
    json!(shown)
}

/// The project of the prefix `lead` with the entries 1 to 3, and its Chapter.
async fn project(
    store: &PostgresProjectReader,
    admin: &Client,
    lead: &str,
) -> (storyos_application::ProjectScope, String) {
    let (scope, chapter_id, first) = queued(store, lead).await;
    complete(store, admin, &scope, &first).await;
    write_versions(
        admin,
        &scope,
        &[
            (
                1,
                1,
                1,
                "current",
                "other",
                "旧雨",
                "雨下了三天。路上没有人。",
            ),
            (2, 1, 2, "current", "foreshadowing", "铜铃", BELL_TEXT),
            (3, 1, 3, "current", "character", "林舟", "他不说话。"),
        ],
    )
    .await;
    (scope, chapter_id)
}

/// The script line of the list `used_memory`.
fn used(rows: &Value) -> String {
    format!("SCRIPT:used_memory {rows}")
}

/// A row stays when the Run saw its entry: a read gives the number of its sentence, and the
/// Memory Index alone gives the entry with no number. A row of an entry that the Run did not see
/// goes, and so does a row of an unknown number. A later delete changes only the present state.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_row_of_an_entry_that_the_run_saw_stays_with_the_place_of_its_sentence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "1e8").await;
    let rows = json!([
        {"entry": 2, "sentence": " “铃声在第三章。” "},
        {"entry": 2, "sentence": "铃声在第三章"},
        {"entry": 1, "sentence": "路上没有人。"},
        {"entry": 4, "sentence": "后来写的。"},
        {"entry": 9, "sentence": "没有这一条。"},
    ]);
    let message = format!("SCRIPT:read_memory_entry 2\n{}", used(&rows));
    let run_id = admitted(
        &store,
        &scope,
        &chapter_id,
        "238",
        &message,
        ConversationSelection::New,
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    // The entry 4 comes after the pin of the Run, and the Run did not read or search it.
    write_versions(
        &admin,
        &scope,
        &[(4, 1, 4, "current", "other", "后来", "后来写的。")],
    )
    .await;
    let before = uses(&store, &admin, &scope, &run_id).await;
    write_versions(
        &admin,
        &scope,
        &[(1, 2, 5, "deleted", "other", "旧雨", "雨下了三天。")],
    )
    .await;

    assert_eq!(
        (before, uses(&store, &admin, &scope, &run_id).await),
        (
            json!([
                [2, "foreshadowing", "铜铃", " “铃声在第三章。” ", 2, true],
                [2, "foreshadowing", "铜铃", "铃声在第三章", null, true],
                [1, "other", "旧雨", "路上没有人。", null, true],
            ]),
            json!([
                [2, "foreshadowing", "铜铃", " “铃声在第三章。” ", 2, true],
                [2, "foreshadowing", "铜铃", "铃声在第三章", null, true],
                [1, "other", "旧雨", "路上没有人。", null, false],
            ])
        )
    );
}

/// An entry that a search result of the Run lists stays. The fake has no Run that writes an
/// entry and then searches it, so the test gives the stored search result the line of an entry
/// that came after the pin.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_entry_of_a_search_result_of_the_run_stays() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "268").await;
    let message = format!(
        "SCRIPT:search_memory 铃\n{}",
        used(&json!([{"entry": 4, "sentence": "新的一句。"}]))
    );
    let run_id = admitted(
        &store,
        &scope,
        &chapter_id,
        "2a8",
        &message,
        ConversationSelection::New,
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    write_versions(
        &admin,
        &scope,
        &[(4, 1, 4, "current", "other", "新", "新的一句。")],
    )
    .await;
    let unseen = uses(&store, &admin, &scope, &run_id).await;
    admin
        .execute(
            r#"UPDATE storyos.tool_calls
                  SET result_text = result_text || E'\n{"description":"新的一句。","id":4,"matched":["text"],"title":"新"}'
                WHERE run_id = $1::text::uuid AND function_name = 'search_memory'"#,
            &[&run_id],
        )
        .await
        .unwrap();

    assert_eq!(
        (unseen, uses(&store, &admin, &scope, &run_id).await),
        (
            json!([]),
            json!([[4, "other", "新", "新的一句。", null, true]])
        )
    );
}

/// A stored `finish` call of the form before ADR 0131 has no list: its Run has the answer and no
/// Memory use, and an empty list is valid.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_finish_call_with_no_list_or_an_empty_list_gives_no_memory_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "2b8").await;
    let run_id = admitted(
        &store,
        &scope,
        &chapter_id,
        "308",
        "Help.",
        ConversationSelection::New,
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    let kinds = |run: storyos_application::AgentRunRecord| {
        (run.results.unwrap_or_default().iter())
            .map(|result| match result {
                AgentRunResultInspect::MemoryUse { .. } => "memory_use",
                AgentRunResultInspect::Answer { .. } => "answer",
                _ => "other",
            })
            .collect::<Vec<_>>()
    };
    let read = || store.read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current);
    let empty = (admin
        .query_one(
            "SELECT (arguments -> 'used_memory')::text FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND function_name = 'finish'",
            &[&run_id],
        )
        .await
        .unwrap())
    .get::<_, String>(/*idx*/ 0);
    let empty: Value = serde_json::from_str(&empty).unwrap();
    let with_list = kinds(read().await.unwrap().unwrap());
    admin
        .execute(
            "UPDATE storyos.tool_calls SET arguments = arguments - 'used_memory'
              WHERE run_id = $1::text::uuid AND function_name = 'finish'",
            &[&run_id],
        )
        .await
        .unwrap();

    assert_eq!(
        (empty, with_list, kinds(read().await.unwrap().unwrap())),
        (json!([]), vec!["answer"], vec!["answer"])
    );
}
