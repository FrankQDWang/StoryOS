use std::sync::Mutex;

use serde_json::json;
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, CacheUse, CreateRequest,
    DestinationRequest, ModelProviderAdapter, ModelResponse, ModelStreamSink, ModelUsage,
    NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest, ToolOutputOrigin,
    complete_agent_run,
};
use storyos_core::{
    ADVISORY_TEXT, AgentRunStatus, CallValidationRefusal, DeploymentDestination,
    FINISH_DOES_NOT_COUNT_RESULT, NativeStreamItem, StreamItemRole, StreamItemState, ToolChoice,
};

use crate::shared_tests::agent_run_finish_rule::{calls, complete};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_steer_agent_run::STEER_AGENT_RUN;
use crate::shared_tests::command_sequence_support::{CommandCall, issued, stores};
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run, queued_run_offering};

/// The author message of each create that the destination does not lose. RunStep 2 (position
/// 1) of this script is an ordinary RunStep after a refused call.
const SCRIPT: &str = "SCRIPT:refuse look_up_notes {}";

/// Whether the destination loses `create`: the first create of RunStep 2.
fn loses(create: &CreateRequest) -> bool {
    create.tool_choice == ToolChoice::Required
        && create.tool_outputs.len() == 2
        && create
            .tool_outputs
            .iter()
            .all(|output| output.origin == ToolOutputOrigin::PriorResponse)
}

/// The fake destination that loses the first create of RunStep 2. The recovery script of the
/// author message selects the path. The Retrieve of the lost reference when `retrieved`, or the
/// successor create, answers with `recovered`. Each create keeps its `tool_choice` and whether
/// it is a successor.
struct LoseOneCreate {
    retrieved: bool,
    recovered: Vec<NativeStreamItem>,
    creates: Mutex<Vec<(ToolChoice, bool)>>,
}

enum LostExchange {
    Fake(<FakeDestination as ModelProviderAdapter>::Prepared),
    Recovered,
}

impl ModelProviderAdapter for LoseOneCreate {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = LostExchange;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let request = match request {
            DestinationRequest::Create(create) => {
                self.creates
                    .lock()
                    .unwrap()
                    .push((create.tool_choice, create.successor_of.is_some()));
                match loses(create) {
                    true => request.clone(),
                    false => DestinationRequest::Create(CreateRequest {
                        author_message: SCRIPT.to_owned(),
                        ..create.clone()
                    }),
                }
            }
            other => other.clone(),
        };
        let prepared = FakeDestination.prepare(&request).await?;
        let recovered = match &request {
            DestinationRequest::Retrieve(retrieve) => {
                self.retrieved
                    && retrieve.purpose == storyos_application::RetrievePurpose::OriginalResult
            }
            DestinationRequest::Create(create) => create.successor_of.is_some(),
            DestinationRequest::Abort(_) => false,
        };
        Ok(PreparedRequest {
            prepared: match recovered {
                true => LostExchange::Recovered,
                false => LostExchange::Fake(prepared.prepared),
            },
            projection: prepared.projection,
        })
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let LostExchange::Fake(prepared) = prepared else {
            return Observation::Terminal(ModelResponse {
                state: StreamItemState::Complete,
                items: self.recovered.clone(),
                usage: ModelUsage::Unknown,
                cache_use: CacheUse::Unknown,
                response_reference: None,
            });
        };
        FakeDestination.exchange(prepared, sink).await
    }
}

const RECOVERED_ANSWER: &str = "The recovered final answer.";

fn text(text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: "msg_recovered".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Complete,
        text: Some(text.to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    }
}

fn call(name: &str, arguments: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: format!("fc_{name}_recovered"),
        role: StreamItemRole::Tool,
        text: None,
        call_id: Some(format!("call_{name}_recovered")),
        arguments: Some(arguments.to_owned()),
        native_type: Some(storyos_core::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
        name: Some(name.to_owned()),
        ..text("")
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_recovered_response_gives_the_agent_decision_of_a_direct_response_at_each_run_step() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let unexposed = CallValidationRefusal::Unexposed;
    let refused = |position: u64| {
        json!([
            position,
            "look_up_notes",
            "refused",
            unexposed.label(),
            unexposed.result_text()
        ])
    };
    let finish = |position: u64, counts: bool| {
        json!([
            position,
            "finish",
            "settled",
            null,
            if counts {
                ""
            } else {
                FINISH_DOES_NOT_COUNT_RESULT
            }
        ])
    };
    let finish_call = |answer: &str| {
        call(
            "finish",
            &json!({ "answer": answer, "used_memory": [] }).to_string(),
        )
    };
    // The refused call and the `finish` call of RunStep 1 come before RunStep 2.
    let before = [refused(0), finish(0, false)];
    let cases = [
        // ADR 0142, the retrieval path and the successor path: a text with no function call
        // ends the Run, and the text is the final answer.
        (
            vec![text(RECOVERED_ANSWER)],
            before.to_vec(),
            RECOVERED_ANSWER,
        ),
        // A response with no text and no function call opens the next RunStep with the same
        // `tool_choice`.
        (
            vec![text("")],
            [before.to_vec(), vec![finish(2, true)]].concat(),
            ADVISORY_TEXT,
        ),
        // The `finish` call counts, and its argument is the final answer (ADR 0111).
        (
            vec![finish_call(RECOVERED_ANSWER)],
            [before.to_vec(), vec![finish(1, true)]].concat(),
            RECOVERED_ANSWER,
        ),
        // A text beside the `finish` call is not the final answer.
        (
            vec![text(ADVISORY_TEXT), finish_call(RECOVERED_ANSWER)],
            [before.to_vec(), vec![finish(1, true)]].concat(),
            RECOVERED_ANSWER,
        ),
        // An empty answer completes the Run with no result.
        (
            vec![finish_call("")],
            [before.to_vec(), vec![finish(1, true)]].concat(),
            "Absent",
        ),
        // A refused call is a result, the `finish` call beside it does not count, and the Run
        // continues.
        (
            vec![call("look_up_notes", "{}"), finish_call(RECOVERED_ANSWER)],
            [
                before.to_vec(),
                vec![refused(1), finish(1, false), finish(2, true)],
            ]
            .concat(),
            ADVISORY_TEXT,
        ),
    ];
    // The two leads of each Run: the first Run of its Project and the Run of the case. The list
    // names each lead, so that the lead guard reads them (scripts/verify-store-test-leads.py).
    let leads = [
        ("630", "631"),
        ("632", "633"),
        ("634", "635"),
        ("636", "637"),
        ("638", "639"),
        ("63a", "63b"),
        ("63c", "63d"),
        ("63e", "63f"),
        ("640", "641"),
        ("642", "643"),
        ("644", "645"),
        ("646", "647"),
    ];
    let paths = [
        ("SCRIPT:retrieve-complete", true),
        ("SCRIPT:successor-once", false),
    ];
    let runs = cases
        .iter()
        .flat_map(|case| paths.iter().map(move |path| (case, path)));
    assert_eq!(cases.len() * paths.len(), leads.len());
    for (((recovered, expected_calls, expected_answer), (message, retrieved)), (first, second)) in
        runs.zip(leads)
    {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, chapter_id, first_run) =
            queued_run_offering(&store, first, destination.clone(), None).await;
        complete(&store, &admin, &scope, &first_run).await;
        let run_id = Admission {
            destination,
            message,
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, second)
        .await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        let adapter = LoseOneCreate {
            retrieved: *retrieved,
            recovered: recovered.clone(),
            creates: Mutex::new(Vec::new()),
        };
        // A recovered response that opens a new RunStep each time does not end.
        tokio::time::timeout(
            std::time::Duration::from_secs(60),
            complete_agent_run(&store, &adapter, &NoContractFaults, &RuntimeClock, &claim),
        )
        .await
        .expect("The Run ends")
        .unwrap();
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        // The recovered response of RunStep 2 is the prior response of the RunStep or the Run
        // after it.
        let bound: i64 = admin
            .query_one(
                "SELECT count(*) FROM storyos.model_attempts
                  WHERE run_id = $1::text::uuid AND decision_position = 1
                    AND continuation_binding_id IS NOT NULL",
                &[&run_id],
            )
            .await
            .unwrap()
            .get(0);
        let answer = match record.decision {
            AgentRunDecisionInspect::Advisory { text, .. } => json!(text),
            other => json!(format!("{other:?}")),
        };
        // The successor request keeps the `tool_choice` of its RunStep.
        let successor_choices: Vec<_> = adapter
            .creates
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, successor)| *successor)
            .map(|(choice, _)| choice.as_str())
            .collect();
        let expected_successor = match retrieved {
            true => vec![],
            false => vec!["required"],
        };
        assert_eq!(
            (
                calls(&admin, &run_id).await,
                record.status,
                answer,
                successor_choices,
                bound
            ),
            (
                expected_calls.clone(),
                AgentRunStatus::Completed,
                json!(expected_answer),
                expected_successor,
                1
            ),
            "{message} {recovered:?}"
        );
    }
}

/// `LoseOneCreate` on the successor path, and the author who sends one steering input while the
/// successor request is out.
struct SteerDuringSuccessor<'a> {
    lose: LoseOneCreate,
    store: &'a crate::PostgresProjectReader,
    steering: CommandCall<storyos_application::SteerAgentRunInput>,
}

impl ModelProviderAdapter for SteerDuringSuccessor<'_> {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = LostExchange;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        self.lose.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        if matches!(prepared, LostExchange::Recovered) {
            let settlement = self
                .store
                .steer_agent_run(&self.steering.envelope, &self.steering.input)
                .await
                .unwrap();
            assert!(matches!(
                settlement.outcome,
                storyos_core::TransitionOutcome::NoEffect(
                    storyos_core::SteerAgentRunNoEffect::SteeringRetained
                )
            ));
        }
        self.lose.exchange(prepared, sink).await
    }
}

/// ADR 0111 on the successor path: a steering input
/// that arrives while the successor request with the counted `finish` call is out is retained.
/// The Run completes at that call and opens again, and the next RunStep reads the input, as on
/// the direct path.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_finish_call_reopens_the_run_for_a_retained_steering_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let destination = DeploymentDestination::HostFakeToolLoop;
    let (scope, chapter_id, first_run) =
        queued_run_offering(&store, "64a", destination.clone(), None).await;
    complete(&store, &admin, &scope, &first_run).await;
    let run_id = Admission {
        destination,
        message: "SCRIPT:successor-once",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "64b")
    .await;
    let conversation_id: String = admin
        .query_one(
            "SELECT conversation_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(0);
    let input = storyos_application::SteerAgentRunInput {
        run_id: run_id.clone(),
        conversation_id,
        author_message: "Keep the voice.".to_owned(),
        selection_references: None,
    };
    let steering = issued(&store, &scope, 0x64b0, &STEER_AGENT_RUN, input).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let adapter = SteerDuringSuccessor {
        lose: LoseOneCreate {
            retrieved: false,
            recovered: vec![call(
                "finish",
                &json!({ "answer": RECOVERED_ANSWER, "used_memory": [] }).to_string(),
            )],
            creates: Mutex::new(Vec::new()),
        },
        store: &store,
        steering,
    };
    tokio::time::timeout(
        std::time::Duration::from_secs(60),
        complete_agent_run(&store, &adapter, &NoContractFaults, &RuntimeClock, &claim),
    )
    .await
    .expect("The Run ends")
    .unwrap();
    let record = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let inputs: Vec<_> = crate::shared_tests::run_timeline_items::steering_inputs(&record)
        .iter()
        .map(|input| {
            (
                input.input_position.clone(),
                input.model_attempt_id.is_some(),
            )
        })
        .collect();
    let answer = match record.decision {
        AgentRunDecisionInspect::Advisory { text, .. } => text,
        other => format!("{other:?}"),
    };

    // RunStep 1 ends at the counted `finish` call of the successor, and RunStep 2 reads the
    // input and ends at its own `finish` call.
    assert_eq!(
        (
            record.status,
            inputs,
            answer,
            calls(&admin, &run_id).await.last().cloned()
        ),
        (
            AgentRunStatus::Completed,
            vec![("2".to_owned(), true)],
            ADVISORY_TEXT.to_owned(),
            Some(json!([2, "finish", "settled", null, ""]))
        )
    );
}
