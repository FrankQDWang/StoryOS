//! #1814: the output call of a background Run completes its Run, and the Host refuses each other
//! pending ToolCall of the Run with `run_completed` in the same transaction. The output call that
//! completed the Run keeps its effect, and the other call has none.

use serde_json::{Value, json};

use crate::intent_pass::tests::{character, consolidate, run_intent, source_project};
use crate::shared_tests::agent_run_finish_rule::calls;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::{project, run_capture, start};
use crate::shared_tests::memory_capture_loop::{record, script, settlement};
use crate::shared_tests::memory_consolidation::{
    capture, create, run_pass, scripted, settled, versions,
};
use crate::statement_cache::Client;

/// The script line of the fake model that adds a call of `name` with `arguments` after the call
/// of each RunStep.
fn also(name: &str, arguments: &Value) -> String {
    format!("\nSCRIPT:also {name} {arguments}")
}

/// The RunStep, the function, the state, and the refusal of each ToolCall of the Run `run_id`.
async fn states(admin: &Client, run_id: &str) -> Vec<Value> {
    calls(admin, run_id)
        .await
        .iter()
        .map(|call| json!([call[0], call[1], call[2], call[3]]))
        .collect()
}

/// A capture: a second output call, and a read call after the output call. The capture records
/// only the observation of the first output call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_host_refuses_each_call_after_the_output_call_of_a_capture() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let first = json!([{ "type": "character", "title": "林舟", "text": "撑船的人。" }]);
    let second = record(json!([{ "type": "other", "title": "渡口", "text": "渡口在河边。" }]));
    let cases = [
        ("3f1", "record_memory_observations", second.1),
        ("3f2", "read_memory_entry", json!({"entry": 1})),
    ];
    for (prefix, name, arguments) in cases {
        let (scope, _, source) = project(&store, &admin, prefix).await;
        let input = script(&[record(first.clone())]) + &also(name, &arguments);
        let started = start(&store, &scope, &source, &input).await.unwrap();
        run_capture(&store, &admin, &scope, &started.run_id).await;

        assert_eq!(
            (
                states(&admin, &started.run_id).await,
                settlement(&admin, &started.run_id).await
            ),
            (
                vec![
                    json!([0, "record_memory_observations", "settled", null]),
                    json!([0, name, "refused", "run_completed"]),
                ],
                json!([
                    "completed",
                    "settled",
                    "observations_recorded",
                    null,
                    [[1, "character", "林舟", "撑船的人。", "waiting"]]
                ])
            ),
            "{name}"
        );
    }
}

/// A consolidation pass with a second output call: the pass writes only the entry of the first
/// call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_host_refuses_a_second_output_call_of_a_consolidation_pass() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, source) = project(&store, &admin, "3f3").await;
    let mut observation = scripted("林舟", &[create("character", "林舟", json!([1]))]);
    let second = json!({ "operations": [create("other", "渡口", json!([1]))] });
    observation["text"] = json!(
        observation["text"].as_str().unwrap().to_owned()
            + &also("apply_memory_operations", &second)
    );
    capture(&store, &admin, &scope, &source, json!([observation])).await;
    let started = run_pass(&store, &admin, &scope).await;

    assert_eq!(
        (
            states(&admin, &started.run_id).await,
            settled(&admin, &started.run_id).await,
            versions(&admin, &scope).await
        ),
        (
            vec![
                json!([0, "apply_memory_operations", "settled", null]),
                json!([0, "apply_memory_operations", "refused", "run_completed"]),
            ],
            json!([
                "completed",
                "applied",
                null,
                [["applied", null, 1]],
                ["consumed"]
            ]),
            json!([[
                1,
                1,
                1,
                "current",
                "character",
                "conversation",
                "林舟",
                "文。",
                "consolidation",
                ["conversation"]
            ]])
        )
    );
}

/// An intent pass with a second output call: the Run completes, and the entry gets only the
/// intent of the first call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_host_refuses_a_second_output_call_of_an_intent_pass() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, source) = source_project(&store, &admin, "3f4", 0x3fa0).await;
    let second = json!({ "intent": "我今晚就过河。", "questions": [] });
    let text = "林舟是渡口的船夫。".to_owned() + &also("record_character_intent", &second);
    consolidate(&store, &admin, &scope, &source, &[character("林舟", &text)]).await;
    let run_id = run_intent(&store, &admin, &scope).await;
    let status = json_of(
        &admin,
        "SELECT to_jsonb(status)::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    let intents = json_of(
        &admin,
        "SELECT COALESCE(jsonb_agg(intent ORDER BY version), '[]')::text
           FROM storyos.memory_entry_versions
          WHERE project_id = $1::text::uuid AND intent IS NOT NULL",
        &[&scope.project_id.as_ref()],
    )
    .await;

    assert_eq!(
        (states(&admin, &run_id).await, status, intents),
        (
            vec![
                json!([0, "record_character_intent", "settled", null]),
                json!([0, "record_character_intent", "refused", "run_completed"]),
            ],
            json!("completed"),
            json!(["我明天一早去渡口，看看那条船还在不在。"])
        )
    );
}
