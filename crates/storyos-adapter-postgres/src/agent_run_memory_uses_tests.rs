//! The Memory uses of the final answer of a Run (ADR 0131): the Host check of each row against
//! the facts of the Run, the sentence of the Host and its place in the text that the Run read
//! last, one use for each entry, the present state of an entry, and a stored `finish` call with
//! no list. Test prefixes `328`, `330`, `348`, `368`, `398`, `3e8`, and `4b3` to `4b5`.

use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_application::{AgentRunReadSelection, ConversationSelection};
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

/// A row stays when the Run read its entry, with the sentence of the Host and its number when the
/// text that the Run read has the sentence of the row, and when the entry was current at the pin,
/// with no sentence. A row of an entry after the pin goes, and so does a row of an unknown number.
/// One result for each entry: the first row with a found sentence. A later delete changes only the
/// present state.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_entry_that_the_run_read_or_had_at_its_pin_gives_one_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "400").await;
    let rows = json!([
        {"entry": 2, "sentence": "不在文中。"},
        {"entry": 2, "sentence": " “铃声在第三章。 "},
        {"entry": 2, "sentence": "铜铃会再响。"},
        {"entry": 3, "sentence": "他不说话。"},
        {"entry": 1, "sentence": "路上没有人。"},
        {"entry": 4, "sentence": "后来写的。"},
        {"entry": 9, "sentence": "没有这一条。"},
    ]);
    let message = format!("SCRIPT:read_memory_entry 2,3\n{}", used(&rows));
    let run_id = admitted(
        &store,
        &scope,
        &chapter_id,
        "402",
        &message,
        ConversationSelection::New,
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    // The entry 4 comes after the pin of the Run, and the Run did not read it.
    write_versions(
        &admin,
        &scope,
        &[(4, 1, 4, "current", "other", "后来", "后来写的。")],
    )
    .await;
    let before = uses(&store, &admin, &scope, &run_id).await;
    // The Agent Trace has the same uses, each with its version and its decision position.
    let trace = (store.agent_trace_manuscript(&scope, &run_id).await)
        .unwrap()
        .unwrap();
    let cited: Vec<_> = (trace.memory_uses.iter())
        .map(|used| (used.position, used.version, used.read, used.sentence_found))
        .collect();
    assert_eq!(
        cited,
        [(1, 1, true, true), (1, 1, true, true), (1, 1, false, false)]
    );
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
                [2, "foreshadowing", "铜铃", "“铃声在第三章。”", 2, true],
                [3, "character", "林舟", "他不说话。", 1, true],
                [1, "other", "旧雨", null, null, true],
            ]),
            json!([
                [2, "foreshadowing", "铜铃", "“铃声在第三章。”", 2, true],
                [3, "character", "林舟", "他不说话。", 1, true],
                [1, "other", "旧雨", null, null, false],
            ])
        )
    );
}

/// Two reads of two versions of one entry: the use has the title and the sentence of the version
/// that the Run read last. The fake reads one version in one response, so the test gives the
/// later read the next version, as a read after a change of the entry gives it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_version_that_the_run_read_last_gives_the_title_and_the_sentence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "404").await;
    let rows = json!([{"entry": 2, "sentence": "铃声在第五章。"}]);
    let message = format!("SCRIPT:read_memory_entry 2,2\n{}", used(&rows));
    let run_id = admitted(
        &store,
        &scope,
        &chapter_id,
        "406",
        &message,
        ConversationSelection::New,
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    let first = uses(&store, &admin, &scope, &run_id).await;
    write_versions(
        &admin,
        &scope,
        &[(
            2,
            2,
            6,
            "current",
            "foreshadowing",
            "铜铃声",
            "铃声在第五章。",
        )],
    )
    .await;
    admin
        .execute(
            "UPDATE storyos.memory_entry_reads AS read SET version = 2
               FROM storyos.tool_calls AS call
              WHERE call.tool_call_id = read.tool_call_id AND read.run_id = $1::text::uuid
                AND call.call_position = 1",
            &[&run_id],
        )
        .await
        .unwrap();

    assert_eq!(
        (first, uses(&store, &admin, &scope, &run_id).await),
        (
            json!([[2, "foreshadowing", "铜铃", null, null, true]]),
            json!([[2, "foreshadowing", "铜铃声", "铃声在第五章。", 1, true]])
        )
    );
    let trace = (store.agent_trace_manuscript(&scope, &run_id).await)
        .unwrap()
        .unwrap();
    assert_eq!(trace.memory_uses.len(), 1);
    assert_eq!(
        (
            trace.memory_uses[0].version,
            trace.memory_uses[0].sentence_found
        ),
        (2, true)
    );
}

/// A stored `finish` call of the form before ADR 0131 has no list: its Run has the answer and no
/// Memory use, and an empty list is valid.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_finish_call_with_no_list_or_an_empty_list_gives_no_memory_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "398").await;
    let run_id = admitted(
        &store,
        &scope,
        &chapter_id,
        "3e8",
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

/// Issue 2762, rows 1 and 2: the Run read of a Run that ends at a text and `finish` has the Memory
/// uses of that `finish` call, also when the response has an accepted `propose_edit` call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_that_ends_at_a_text_and_finish_has_its_memory_uses() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = project(&store, &admin, "4b3").await;
    let rows = used(&json!([{"entry": 1, "sentence": "路上没有人。"}]));
    let mut kinds = Vec::new();
    for (prefix, request) in [
        ("4b4", "Help."),
        ("4b5", "Revise these passages in the narrator voice."),
    ] {
        let message = format!("{request}\n{rows}");
        let new = ConversationSelection::New;
        let run_id = admitted(&store, &scope, &chapter_id, prefix, &message, new).await;
        complete(&store, &admin, &scope, &run_id).await;
        let run = (store.read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current))
            .await
            .unwrap()
            .unwrap();
        kinds.push(
            (run.results.unwrap_or_default().iter())
                .map(|result| match result {
                    AgentRunResultInspect::MemoryUse { .. } => "memory_use",
                    AgentRunResultInspect::Answer { .. } => "answer",
                    AgentRunResultInspect::Proposal { .. } => "proposal",
                    _ => "other",
                })
                .collect::<std::collections::BTreeSet<_>>(),
        );
    }

    assert_eq!(
        kinds,
        [
            ["memory_use", "answer"].into(),
            ["memory_use", "answer", "proposal"].into()
        ]
    );
}
