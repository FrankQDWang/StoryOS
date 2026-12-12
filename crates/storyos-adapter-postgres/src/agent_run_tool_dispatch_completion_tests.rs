//! #1814: the output call of a background Run completes its Run, and the Host refuses each other
//! ToolCall of the Run with `run_completed` in the same transaction. The output call that
//! completed the Run keeps its effect, and the other call has none.

use serde_json::{Value, json};
use storyos_adapter_fake_destination::{FakeDestination, FakeEmbeddings};
use storyos_application::{
    DestinationRequest, MemoryWorkOutcome, ModelProviderAdapter, ModelStreamSink, NoContractFaults,
    NoToolDestination, Observation, PreDispatchRefusal, PreparedRequest, ProjectScope,
    complete_agent_run_with_destinations,
};
use storyos_core::{NativeStreamItem, StreamItemRole, StreamItemState};

use crate::PostgresProjectReader;
use crate::intent_pass::tests::{age, character, claim, consolidate, source_project};
use crate::shared_tests::agent_run_finish_rule::calls;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::{project, start};
use crate::shared_tests::memory_capture_loop::{record, script, settlement};
use crate::shared_tests::memory_consolidation::{capture, create, scripted, settled, start_pass};
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run};
use crate::statement_cache::Client;

/// The fake model, with one more call of `name` with `arguments` after the items of each
/// response.
struct AddCall {
    name: &'static str,
    arguments: Value,
}

impl ModelProviderAdapter for AddCall {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let Observation::Terminal(mut response) = FakeDestination.exchange(prepared, sink).await
        else {
            panic!("the fake gives a response");
        };
        response.items.push(NativeStreamItem {
            item_id: "fc_added".to_owned(),
            role: StreamItemRole::Tool,
            state: StreamItemState::Complete,
            text: None,
            summary: None,
            call_id: Some("call_added".to_owned()),
            arguments: Some(self.arguments.to_string()),
            refusal: None,
            native_type: Some(storyos_core::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
            name: Some(self.name.to_owned()),
        });
        Observation::Terminal(response)
    }
}

/// Completes the background Run `run_id` with `adapter`, one claim for each RunStep, until the
/// Run is not queued.
async fn complete_with(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
    adapter: &AddCall,
) {
    for _ in 0..=storyos_core::MEMORY_CAPTURE_MAX_RUN_STEPS {
        let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
        complete_agent_run_with_destinations(
            store,
            adapter,
            &NoToolDestination,
            &FakeEmbeddings,
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        let status = json_of(
            admin,
            "SELECT to_jsonb(status)::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await;
        if status != json!("queued") {
            return;
        }
    }
    panic!("the background Run {run_id} did not end");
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
        let started = start(&store, &scope, &source, &script(&[record(first.clone())]))
            .await
            .unwrap();
        let adapter = AddCall { name, arguments };
        complete_with(&store, &admin, &scope, &started.run_id, &adapter).await;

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

/// A consolidation pass with a second output call: the pass applies only the operations of the
/// first call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_host_refuses_a_second_output_call_of_a_consolidation_pass() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, source) = project(&store, &admin, "3f3").await;
    let operation = create("character", "林舟", json!([1]));
    capture(
        &store,
        &admin,
        &scope,
        &source,
        json!([scripted("林舟", &[operation])]),
    )
    .await;
    let started = start_pass(&store, &scope).await.unwrap();
    let adapter = AddCall {
        name: "apply_memory_operations",
        arguments: json!({ "operations": [create("other", "渡口", json!([1]))] }),
    };
    complete_with(&store, &admin, &scope, &started.run_id, &adapter).await;

    assert_eq!(
        (
            states(&admin, &started.run_id).await,
            settled(&admin, &started.run_id).await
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
            ])
        )
    );
}

/// An intent pass with a second output call: the entry gets only the intent of the first call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_host_refuses_a_second_output_call_of_an_intent_pass() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, source) = source_project(&store, &admin, "3f4", 0x3fa0).await;
    consolidate(
        &store,
        &admin,
        &scope,
        &source,
        &[character("林舟", "林舟是渡口的船夫。")],
    )
    .await;
    age(&admin, &scope).await;
    let MemoryWorkOutcome::IntentPassStarted(started) = claim(&store, &admin, &scope).await else {
        panic!("the claim must start an intent pass");
    };
    let adapter = AddCall {
        name: "record_character_intent",
        arguments: json!({ "intent": "我今晚就过河。", "questions": [] }),
    };
    complete_with(&store, &admin, &scope, &started.run_id, &adapter).await;
    let intents = json_of(
        &admin,
        "SELECT COALESCE(jsonb_agg(intent ORDER BY version), '[]')::text
           FROM storyos.memory_entry_versions
          WHERE project_id = $1::text::uuid AND intent IS NOT NULL",
        &[&scope.project_id.as_ref()],
    )
    .await;

    assert_eq!(
        (states(&admin, &started.run_id).await, intents),
        (
            vec![
                json!([0, "record_character_intent", "settled", null]),
                json!([0, "record_character_intent", "refused", "run_completed"]),
            ],
            json!(["我明天一早去渡口，看看那条船还在不在。"])
        )
    );
}
