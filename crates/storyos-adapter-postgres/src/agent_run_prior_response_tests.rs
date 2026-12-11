//! Each request that names a prior response gives one output for each call of that response, in
//! the body of the tool loop wire (ADR 0091). The fake model of the tool loop profile answers
//! each request.

use std::sync::Mutex;

use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, ConversationSelection,
    CreatePurpose, CreateRequest, DestinationRequest, DispatchClaim, ModelProviderAdapter,
    ModelStreamSink, NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest,
    RequestAttempt, RequestRoute, SteerAgentRunInput, complete_agent_run,
};
use storyos_contracts::ProseChangeLocationOutcome;
use storyos_core::{
    ACTIVE_COMPACTION_REQUEST_PREFIX, ADVISORY_TEXT, AgentRunStatus, NO_FUNCTION_CALL_FACTS,
    NO_FUNCTION_CALL_INPUT, RequestBounds,
};

use crate::shared_tests::agent_run_finish_rule::tool_loop_run;
use crate::shared_tests::agent_run_retrieval::{broken_stream, complete_plan, plan_run, stored};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Creates, Moment, queued, settle, steering,
};
use crate::shared_tests::agent_run_tool_exposure::{finish_stream, sse};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_steer_agent_run::STEER_AGENT_RUN;
use crate::shared_tests::command_sequence_support::{CommandCall, issued, stores};
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, assisted_chapter, claim_run};

/// The call identifier, the name, and the arguments that `PriorCall::of` gives for `item`.
pub(crate) fn prior_call(item: &Value) -> Option<(String, String, String)> {
    super::PriorCall::of(item).map(|call| (call.call_id, call.name, call.arguments))
}

/// The adapter `inner`, which also keeps the input of each Create request in the body that the
/// tool loop wire of the Agent Plan route builds for it.
struct RealWire<A> {
    inner: A,
    bodies: Mutex<Vec<Value>>,
    inputs: Mutex<Vec<Value>>,
    tool_choices: Mutex<Vec<Value>>,
}

impl<A> RealWire<A> {
    fn new(inner: A) -> Self {
        Self {
            inner,
            bodies: Mutex::new(Vec::new()),
            inputs: Mutex::new(Vec::new()),
            tool_choices: Mutex::new(Vec::new()),
        }
    }

    /// The `input` of the body of each Create request, in order.
    fn inputs(&self) -> Vec<Value> {
        self.inputs.lock().unwrap().clone()
    }

    /// For each Create request in order: its purpose, whether it names a prior response, and
    /// each input item as `message`, `no_function_call` (`NO_FUNCTION_CALL_INPUT`),
    /// `no_function_call_facts` (the Host sentence of the last RunStep), `[output, call_id]`,
    /// `[unexecuted, call_id]`, or `[call, call_id]`.
    fn requests(self) -> Value {
        Value::Array(self.bodies.into_inner().unwrap())
    }
}

impl<A: ModelProviderAdapter + Sync> ModelProviderAdapter for RealWire<A> {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = A::ADAPTERS;
    type Prepared = A::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        if let DestinationRequest::Create(create) = request {
            let wire = CreateRequest {
                // A claimed Attempt needs no credential, and its prepare sends nothing.
                attempt: RequestAttempt::Claimed(DispatchClaim {
                    model_attempt_id: "018f0000-0000-7001-8000-000000057f00".to_owned(),
                }),
                route: RequestRoute {
                    mapping_revision: storyos_core::AGENT_PLAN_MAPPING_REVISION.to_owned(),
                    endpoint: Some("http://127.0.0.1:9".to_owned()),
                    bounds: Some(RequestBounds {
                        max_output_tokens: 1024,
                        timeout: std::time::Duration::from_secs(/*secs*/ 60),
                    }),
                    ..create.route.clone()
                },
                ..create.clone()
            };
            let prepared = crate::shared_tests::agent_run_retrieval::adapter()
                .prepare(&DestinationRequest::Create(wire))
                .await
                .ok()
                .unwrap();
            let body: Value =
                serde_json::from_str(&prepared.projection.serialized_payload.unwrap()).unwrap();
            let unexecuted = create.run_step.unexecuted_call_output();
            let items: Vec<Value> = body["input"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| match item["type"].as_str() {
                    Some("function_call_output") if item["output"] == unexecuted.as_str() => {
                        json!(["unexecuted", item["call_id"]])
                    }
                    Some("function_call_output") => json!(["output", item["call_id"]]),
                    Some("function_call") => json!(["call", item["call_id"]]),
                    _ if item["content"][0]["text"] == NO_FUNCTION_CALL_INPUT => {
                        json!("no_function_call")
                    }
                    _ if item["content"][0]["text"] == NO_FUNCTION_CALL_FACTS => {
                        json!("no_function_call_facts")
                    }
                    _ => json!("message"),
                })
                .collect();
            let purpose = match create.purpose {
                CreatePurpose::CompactionSummary => "summary",
                CreatePurpose::Decision
                | CreatePurpose::ToolQualification(_)
                | CreatePurpose::MemoryCapture(_)
                | CreatePurpose::MemoryConsolidation
                | CreatePurpose::IntentPass
                | CreatePurpose::Subrun => "decision",
            };
            self.inputs.lock().unwrap().push(body["input"].clone());
            self.tool_choices
                .lock()
                .unwrap()
                .push(body["tool_choice"].clone());
            self.bodies.lock().unwrap().push(json!([
                purpose,
                body["previous_response_id"].is_string(),
                items
            ]));
        }
        self.inner.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        self.inner.exchange(prepared, sink).await
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_request_after_a_steering_input_between_two_requests_answers_each_call_of_its_prior_response()
 {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued(&store, "570").await;
    let input = steering(&store, &scope, 0x57f0, &run_id, "Keep the voice.", None).await;
    // While the response of RunStep 1 with the `finish` call is out: the Run completes at that
    // call and opens again, and the next RunStep reads the input (ADR 0111).
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Steer(vec![input]),
    );
    let adapter = RealWire::new(author);
    settle(&store, &admin, &scope, &run_id, &adapter)
        .await
        .unwrap();
    let record = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();

    // The request of the RunStep that read the input names the response of RunStep 1, so it
    // answers the `finish` call of that response after the current input. Its own `finish` call
    // ends the Run.
    assert_eq!(
        (adapter.requests(), record.status),
        (
            json!([
                ["decision", false, ["message"]],
                ["decision", true, ["message", ["output", "call_finish"]]],
            ]),
            AgentRunStatus::Completed,
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_next_run_sends_the_author_request_and_answers_each_call_of_the_earlier_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let unexecuted = json!([
        ["unexecuted", "call_look_up_notes_23"],
        ["unexecuted", "call_finish_23"]
    ]);
    let cases = [
        // The response of RunStep 24 has a final answer and two calls. The first request of the
        // next Run sends the author request, then an output for each call.
        (
            ["571", "572", "573"],
            "SCRIPT:never_finish",
            "Help again.".to_owned(),
            json!([["decision", true, ["message", unexecuted[0], unexecuted[1]]]]),
        ),
        // The response of RunStep 24 has only the two calls. The summary request of the next
        // Run answers them before its instruction, and the later request starts a new
        // transport.
        (
            ["574", "575", "576"],
            "SCRIPT:never_finish_quietly",
            format!("{ACTIVE_COMPACTION_REQUEST_PREFIX} Help again."),
            json!([
                ["summary", true, [unexecuted[0], unexecuted[1], "message"]],
                ["decision", false, ["message"]],
            ]),
        ),
        // The earlier Run ended at its response with the `finish` call. The first request of the
        // next Run sends the author request, and then the empty result of that call (ADR 0111).
        (
            ["577", "578", "579"],
            "Help with this passage.",
            "Help again.".to_owned(),
            json!([["decision", true, ["message", ["output", "call_finish"]]]]),
        ),
    ];
    for ([first, limited, next], script, message, expected) in cases {
        let (scope, chapter_id, _, _) =
            tool_loop_run(&store, &admin, [first, limited], script, None, false).await;
        let run_id = Admission {
            message: &message,
            conversation: ConversationSelection::Existing {
                conversation_id: format!("018f0000-0000-7001-8000-00000006{limited}6"),
            },
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, next)
        .await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        let adapter = RealWire::new(FakeDestination);
        complete_agent_run(&store, &adapter, &NoContractFaults, &RuntimeClock, &claim)
            .await
            .unwrap();
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();

        assert_eq!(
            (adapter.requests(), record.status),
            (expected, AgentRunStatus::Completed),
            "{script}"
        );
    }
}

/// The fake model of the tool loop profile. While the first Create request is out, the author
/// sends `steering`, and the request is not submitted.
struct NotSubmittedFirst<'a> {
    store: &'a crate::PostgresProjectReader,
    steering: CommandCall<SteerAgentRunInput>,
    creates: Creates,
}

impl ModelProviderAdapter for NotSubmittedFirst<'_> {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = (
        Option<usize>,
        <FakeDestination as ModelProviderAdapter>::Prepared,
    );

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let create = self.creates.count(request);
        let prepared = FakeDestination.prepare(request).await?;
        Ok(PreparedRequest {
            prepared: (create, prepared.prepared),
            projection: prepared.projection,
        })
    }

    async fn exchange(
        &self,
        (create, prepared): Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        if create == Some(1) {
            let call = &self.steering;
            self.store
                .steer_agent_run(&call.envelope, &call.input)
                .await
                .unwrap();
            return Observation::NotSubmitted;
        }
        FakeDestination.exchange(prepared, sink).await
    }
}

/// The first request of a Run that continues the response of an earlier Run is not submitted,
/// and a Steering Input opens the next RunStep. Its request continues the same response of the
/// earlier Run, so it sends the current input with no label, and then the result of the `finish`
/// call (#2158).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_steering_input_after_a_request_that_was_not_submitted_goes_with_no_label() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, _, _) = tool_loop_run(
        &store,
        &admin,
        ["d04", "d05"],
        "Help with this passage.",
        None,
        false,
    )
    .await;
    let conversation_id = "018f0000-0000-7001-8000-00000006d056".to_owned();
    let run_id = Admission {
        message: "Help again.",
        conversation: ConversationSelection::Existing {
            conversation_id: conversation_id.clone(),
        },
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "d06")
    .await;
    let input = SteerAgentRunInput {
        run_id: run_id.clone(),
        conversation_id,
        author_message: "Keep the voice.".to_owned(),
        selection_references: None,
    };
    let adapter = RealWire::new(NotSubmittedFirst {
        store: &store,
        steering: issued(&store, &scope, 0xd06f, &STEER_AGENT_RUN, input).await,
        creates: Creates::default(),
    });
    settle(&store, &admin, &scope, &run_id, &adapter)
        .await
        .unwrap();
    let texts: Vec<String> = (adapter.inputs().iter()).map(Value::to_string).collect();
    let sends = |text: &str| {
        (texts.iter())
            .map(|input| input.contains(text))
            .collect::<Vec<_>>()
    };
    let label = serde_json::to_string(storyos_core::REPLACED_INPUT_LABEL).unwrap();
    let record = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(
        (
            sends("Keep the voice."),
            sends(label.trim_matches('"')),
            adapter.requests(),
            record.status
        ),
        (
            vec![false, true],
            vec![false, false],
            json!([
                ["decision", true, ["message", ["output", "call_finish"]]],
                ["decision", true, ["message", ["output", "call_finish"]]],
            ]),
            AgentRunStatus::Completed,
        )
    );
}

/// The facts of one Run of `no_call_run`.
struct NoCallRun {
    /// The requests of `RealWire`.
    requests: Value,
    /// The `input` of each request.
    inputs: Vec<Value>,
    /// The `tool_choice` of each request.
    tool_choices: Vec<Value>,
    /// For each decision Model Attempt in order, the payload that the fake destination recorded:
    /// whether it has the author request, its Host sentence, and whether it has a Tool output.
    recorded: Value,
    status: AgentRunStatus,
    decision: AgentRunDecisionInspect,
    /// The final answer of the Run.
    final_answer: Option<String>,
    proposals: i64,
}

/// A Run of the fake model with `message` in a new Project of `prefix`, which the author steers
/// with the text of `steering_input` at its moment when it is `Some`.
async fn no_call_run(
    prefix: &str,
    message: &str,
    steering_input: Option<(Moment, &str)>,
) -> NoCallRun {
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, prefix).await;
    let run_id = Admission {
        message,
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, prefix)
    .await;
    let (moment, inputs) = match steering_input {
        Some((moment, text)) => {
            let suffix = u16::from_str_radix(&format!("{prefix}f"), 16).unwrap();
            let input = steering(&store, &scope, suffix, &run_id, text, None).await;
            (moment, vec![input])
        }
        None => (Moment::BeforeRequest(1), Vec::new()),
    };
    let author = AuthorAt::new(&store, moment, AuthorAction::Steer(inputs));
    let adapter = RealWire::new(author);
    settle(&store, &admin, &scope, &run_id, &adapter)
        .await
        .unwrap();
    let record = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let row = admin
        .query_one(
            concat!(
                "SELECT (SELECT answer.text FROM (",
                crate::agent_run_final_answer::final_answer_rows!("run"),
                ") AS answer),
                    (SELECT count(*) FROM storyos.proposals
                      WHERE source_run_id = $1::text::uuid)
               FROM storyos.agent_runs AS run WHERE run.run_id = $1::text::uuid"
            ),
            &[&run_id],
        )
        .await
        .unwrap();
    let recorded: String = admin
        .query_one(
            "SELECT jsonb_agg(jsonb_build_array(wire ? 'author_message', wire ->> 'host_sentence',
                                                 wire -> 'tool_outputs' <> '[]'::jsonb)
                              ORDER BY decision_position)::text
               FROM storyos.model_attempts,
                    LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire)
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let tool_choices = adapter.tool_choices.lock().unwrap().clone();
    NoCallRun {
        inputs: adapter.inputs(),
        tool_choices,
        recorded: serde_json::from_str(&recorded).unwrap(),
        requests: adapter.requests(),
        status: record.status,
        decision: record.decision,
        final_answer: row.get(0),
        proposals: row.get(1),
    }
}

/// ADR 0110: the request after a response with text and no function call has the Host
/// sentence. It is never empty, and it does not send the author request again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_request_after_a_response_with_no_function_call_sends_the_host_sentence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let run = no_call_run(
        "150",
        "Revise these passages in the narrator voice. SCRIPT:propose_text_before_finish",
        None,
    )
    .await;
    // The Proposal of the `propose_edit` call is the one that the Run shows, and it is open.
    let AgentRunDecisionInspect::ProseChange {
        opened_proposal_id: Some(opened),
        locations: Some(locations),
        ..
    } = &run.decision
    else {
        panic!("{:?}", run.decision)
    };
    let open: Vec<_> = locations
        .iter()
        .map(|location| match &location.outcome {
            ProseChangeLocationOutcome::Opened { proposal_id, .. } => (
                proposal_id == opened,
                location
                    .current
                    .as_ref()
                    .map(|current| current.closure.as_str()),
            ),
            other => panic!("{other:?}"),
        })
        .collect();

    // RunStep 0 settles a `propose_edit` call, and RunStep 1 answers with a text. The Proposal
    // changes the target blocks, so the request of RunStep 1 sends the current input again. The
    // request of RunStep 2 sends the Host sentence and no Tool output, and the fake destination
    // records the same. The `finish` call of RunStep 2 ends the Run.
    assert_eq!(
        (
            run.requests,
            run.recorded,
            run.status,
            run.final_answer,
            run.proposals,
            open
        ),
        (
            json!([
                ["decision", false, ["message"]],
                [
                    "decision",
                    true,
                    ["message", ["output", "call_propose_edit_0_0"]]
                ],
                ["decision", true, ["no_function_call"]],
            ]),
            json!([
                [true, null, false],
                [true, null, true],
                [
                    false,
                    "Your last response had no function call, and the author does not see its \
                     text: call a Tool, or call finish with the complete final answer.",
                    false
                ]
            ]),
            AgentRunStatus::Completed,
            Some(ADVISORY_TEXT.to_owned()),
            1,
            vec![(true, Some("open"))],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_with_no_settled_tool_call_does_not_send_the_author_request_again() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let run = no_call_run("151", "SCRIPT:text_first", None).await;

    // The fake destination records the same input as the real wire: the request of RunStep 1 has
    // the Host sentence and not the author request.
    assert_eq!(
        (run.requests, run.recorded, run.status),
        (
            json!([
                ["decision", false, ["message"]],
                ["decision", true, ["no_function_call"]],
            ]),
            json!([[true, null, false], [false, NO_FUNCTION_CALL_INPUT, false]]),
            AgentRunStatus::Completed,
        )
    );
    assert!(matches!(
        run.decision,
        AgentRunDecisionInspect::Advisory { text, .. } if text == ADVISORY_TEXT
    ));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_steering_input_goes_before_the_host_sentence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let run = no_call_run(
        "152",
        "Revise these passages in the narrator voice. SCRIPT:propose_text_before_finish",
        Some((Moment::BeforeRequest(3), "Keep the voice.")),
    )
    .await;

    let steered = run.inputs[3][0]["content"][0]["text"]
        .as_str()
        .unwrap_or_default();

    // The input arrives after the text of RunStep 1 and stops the prepared request of RunStep 2.
    // The request of the RunStep that reads the input sends the current input with the steering
    // input, and then the Host sentence.
    assert_eq!(
        (
            run.requests,
            run.status,
            run.proposals,
            steered.contains("Keep the voice.")
        ),
        (
            json!([
                ["decision", false, ["message"]],
                [
                    "decision",
                    true,
                    ["message", ["output", "call_propose_edit_0_0"]]
                ],
                ["decision", true, ["no_function_call"]],
                ["decision", true, ["message", "no_function_call"]],
            ]),
            AgentRunStatus::Completed,
            1,
            true,
        )
    );
}

/// A steering input arrives after a response with no function call of a Run with no settled
/// ToolCall. The request that reads it continues a response of the same Run, so it compares the
/// current input with the input that the response read, and it sends the changed current input
/// with the label of a replaced input before the Host sentence (#2158).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_steering_input_before_the_host_sentence_of_a_run_with_no_tool_call_goes_with_the_label()
{
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let run = no_call_run(
        "154",
        "SCRIPT:text_first",
        Some((Moment::BeforeRequest(2), "Keep the voice.")),
    )
    .await;
    let texts: Vec<String> = (run.inputs.iter()).map(Value::to_string).collect();
    let sends = |text: &str| {
        (texts.iter())
            .map(|input| input.contains(text))
            .collect::<Vec<_>>()
    };
    let label = serde_json::to_string(storyos_core::REPLACED_INPUT_LABEL).unwrap();

    // The input stops the prepared request of RunStep 1. The request that reads it sends the
    // current input with the label and the steering input, and then the Host sentence.
    assert_eq!(
        (
            run.requests,
            run.recorded,
            sends("Keep the voice."),
            sends(label.trim_matches('"')),
            run.status
        ),
        (
            json!([
                ["decision", false, ["message"]],
                ["decision", true, ["no_function_call"]],
                ["decision", true, ["message", "no_function_call"]],
            ]),
            json!([[true, null, false], [true, NO_FUNCTION_CALL_INPUT, false]]),
            vec![false, false, true],
            vec![false, false, true],
            AgentRunStatus::Completed,
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_model_that_never_calls_a_function_stops_at_the_limit_of_24_run_steps() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let run = no_call_run("153", "SCRIPT:always_text", None).await;
    let mut expected = vec![json!(["decision", false, ["message"]])];
    expected.extend(vec![json!(["decision", true, ["no_function_call"]]); 22]);
    expected.push(json!(["decision", true, ["no_function_call_facts"]]));
    let last = (run.inputs.last().cloned(), run.tool_choices.last().cloned());

    // The last RunStep gives its text as the final answer, as the limit does for each Run. Its
    // instructions give the one action that is left, so its input has only the two facts (ADR
    // 0110).
    assert_eq!(
        (run.requests, last, run.status),
        (
            Value::Array(expected),
            (
                Some(json!([{
                    "role": "user",
                    "content": [{"type": "input_text", "text": NO_FUNCTION_CALL_FACTS}],
                }])),
                Some(json!("none"))
            ),
            AgentRunStatus::Completed
        )
    );
    assert!(matches!(
        run.decision,
        AgentRunDecisionInspect::Advisory { text, .. } if text == ADVISORY_TEXT
    ));
}

/// The compaction estimate counts the output text that the request sends for each call of the
/// prior response with no ToolCall of the Run: the sentence of an unexecuted call for each call of
/// a response of the last RunStep, and the Host sentence for each call of the response with the
/// `finish` call of an earlier Run (ADR 0056, ADR 0091, ADR 0111).
#[test]
fn the_estimate_gets_the_output_text_that_the_request_sends_for_each_call() {
    let call = |call_id: &str, name: &str| super::PriorCall {
        call_id: call_id.to_owned(),
        name: name.to_owned(),
        arguments: "{}".to_owned(),
    };
    let response = |function_request: bool| super::PriorResponse {
        decision_id: None,
        function_request,
        calls: vec![
            call("call_notes", "look_up_notes"),
            call("call_finish", "finish"),
        ],
        run_id: "earlier".to_owned(),
    };
    let claim = storyos_application::ClaimedAgentRun {
        project_scope: storyos_application::ProjectScope::new(
            storyos_application::UserId::new("018f0000-0000-7001-8000-000000000001"),
            storyos_application::ProjectId::new("018f0000-0000-7001-8000-000000000002"),
        ),
        run_id: "current".to_owned(),
        fence_token: 1,
    };
    let place = storyos_core::AgentRunKind::Author.run_step_place(0);
    let unexecuted = "StoryOS did not execute this call, because the Run reached its limit of 24 \
                      RunSteps. No result is available, and this is not an empty result.";
    let earlier = "StoryOS executed this call for an earlier author request. Its result is not \
                   repeated here.";

    let last_step_response = response(/*function_request*/ false);
    let earlier_run_finish_response = response(/*function_request*/ true);

    let texts = |response: &super::PriorResponse| {
        let earlier_run = (response.earlier_run_outputs(&claim).into_iter())
            .map(|output| output.output)
            .collect::<Vec<_>>();
        (earlier_run, response.unexecuted_call_outputs(place))
    };

    assert_eq!(
        [
            texts(&last_step_response),
            texts(&earlier_run_finish_response),
        ],
        [
            (
                Vec::new(),
                vec![unexecuted.to_owned(), unexecuted.to_owned()]
            ),
            (vec![earlier.to_owned(), String::new()], Vec::new()),
        ]
    );
}

/// A function call item that only the stream of `reference` has, before the stream ends with
/// `terminal`: the events of the terminal response, which do not have that item.
fn stream_only_call(reference: &str, terminal: &[Value]) -> String {
    let call = json!({"id": "fc_stream", "type": "function_call", "status": "completed",
        "call_id": "call_stream", "name": "web_search", "arguments": "{\"query\":\"inn\"}"});
    let mut events = vec![
        json!({"type": "response.created",
               "response": {"id": reference, "status": "in_progress", "output": []}}),
        json!({"type": "response.output_item.done", "output_index": 0, "item": call}),
    ];
    events.extend_from_slice(terminal);
    sse(&events)
}

/// For each decision request of the Run on the Agent Plan route, in RunStep order: the prior
/// response that it names, and the call identifier of each `function_call_output` item of its
/// input.
async fn answered_calls(admin: &crate::statement_cache::Client, run_id: &str) -> Value {
    crate::shared_tests::json_row::json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(
                  wire->'previous_response_id',
                  COALESCE((SELECT jsonb_agg(item->'call_id') FROM jsonb_array_elements(wire->'input')
                             AS item WHERE item->>'type' = 'function_call_output'), '[]'))
                ORDER BY decision_position), '[]')::text
           FROM (SELECT (payload #>> '{wire,serialized_payload}')::jsonb AS wire, decision_position
                   FROM storyos.model_attempts
                  WHERE run_id = $1::text::uuid AND attempt_role = 'decision') AS request",
        &[&run_id],
    )
    .await
}

/// Issue 2176: a function call item is only in the stream, and the response that settles the
/// Attempt has only text. The settlement moves the item to `unconfirmed_stream_items`, and the next
/// request answers no call of it. The settling response is the terminal response, the response of
/// the original-result retrieval after the stream broke, or the response of a successor.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_request_answers_no_function_call_that_only_the_stream_has() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let terminal = |reference: &str| {
        let message = json!({"id": "msg_01", "type": "message", "role": "assistant",
            "status": "completed", "content": [{"type": "output_text", "text": "Mara waits."}]});
        [
            json!({"type": "response.output_item.done", "output_index": 1, "item": message}),
            json!({"type": "response.completed", "response": {
                "id": reference, "status": "completed", "output": [message],
                "usage": {"input_tokens": 40, "output_tokens": 4}}}),
        ]
    };
    let moved = json!([
        ["decision", ["msg_01"], ["fc_stream"]],
        ["decision", ["fc_finish"], []]
    ]);
    let cases = [
        (
            "terminal response",
            "021",
            vec![
                stream_only_call("resp_021", &terminal("resp_021")),
                finish_stream("resp_0211"),
            ],
            json!(["decision", "decision"]),
            json!([[null, []], ["resp_021", []]]),
            moved.clone(),
        ),
        (
            "retrieval",
            "022",
            vec![
                stream_only_call("resp_022", &[]),
                stored("resp_022", "completed"),
                finish_stream("resp_0221"),
            ],
            json!(["decision", "retrieval", "decision"]),
            json!([[null, []], ["resp_022", []]]),
            moved,
        ),
        (
            "successor",
            "023",
            vec![
                broken_stream("resp_023"),
                stored("resp_023", "in_progress"),
                stream_only_call("resp_023s", &terminal("resp_023s")),
                stored("resp_023", "completed"),
                finish_stream("resp_0231"),
            ],
            json!([
                "decision",
                "retrieval",
                "successor",
                "late_retrieval",
                "decision"
            ]),
            json!([[null, []], ["resp_023s", []]]),
            // The decision Attempt of the unknown create keeps its stream item `msg_01`.
            json!([
                ["decision", ["msg_01"], []],
                ["successor", ["msg_01"], ["fc_stream"]],
                ["decision", ["fc_finish"], []]
            ]),
        ),
    ];
    for (case, prefix, replies, roles, answered, items) in cases {
        let count = replies.len();
        let (scope, _, run_id, served) = plan_run(&store, &admin, prefix, replies).await;
        complete_plan(&store, &admin, &scope, &run_id).await;
        let attempt_roles: Value = crate::shared_tests::json_row::json_of(
            &admin,
            "SELECT jsonb_agg(attempt_role ORDER BY model_attempt_id)::text
               FROM storyos.model_attempts WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await;
        // For each decision and successor Attempt: the item IDs of its items, and the item IDs of
        // its unconfirmed stream items.
        let stored_items: Value = crate::shared_tests::json_row::json_of(
            &admin,
            "SELECT jsonb_agg(jsonb_build_array(attempt_role,
                      jsonb_path_query_array(payload, '$.items[*].item_id'),
                      jsonb_path_query_array(payload, '$.unconfirmed_stream_items[*].item_id'))
                    ORDER BY model_attempt_id)::text
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role IN ('decision', 'successor')",
            &[&run_id],
        )
        .await;

        assert_eq!(
            (
                attempt_roles,
                answered_calls(&admin, &run_id).await,
                stored_items
            ),
            (roles, answered, items),
            "{case}"
        );
        assert_eq!(served.await.unwrap().len(), count, "{case}");
    }
}

/// #2176: at the last RunStep the stream breaks after a call item with no call identifier, and the
/// original-result retrieval reads a response with that call and a text. The finish rule of the
/// recovery keeps the call out of the items of the answer, but the response has the call, so its
/// stream item stays in the items and does not move to `unconfirmed_stream_items`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_call_that_the_retrieved_response_has_stays_in_the_items() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = json!({"id": "fc_stream", "type": "function_call", "status": "completed",
        "name": "web_search", "arguments": "{\"query\":\"inn\"}"});
    let message = json!({"id": "msg_01", "type": "message", "role": "assistant",
        "status": "completed", "content": [{"type": "output_text", "text": "Mara waits."}]});
    let mut replies: Vec<String> = (0..23)
        .map(|step| {
            sse(
                &crate::shared_tests::agent_run_compaction_summary::streamed(
                    &format!("resp_026_{step}"),
                    "Mara waits.",
                ),
            )
        })
        .collect();
    replies.push(sse(&[
        json!({"type": "response.created",
               "response": {"id": "resp_026", "status": "in_progress", "output": []}}),
        json!({"type": "response.output_item.done", "output_index": 0, "item": call}),
    ]));
    let body = json!({"id": "resp_026", "status": "completed", "output": [call, message],
        "usage": {"input_tokens": 40, "output_tokens": 12}})
    .to_string();
    replies.push(format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
         connection: close\r\n\r\n{body}",
        body.len()
    ));
    let count = replies.len();
    let (scope, _, run_id, served) = plan_run(&store, &admin, "026", replies).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    let last: Value = crate::shared_tests::json_row::json_of(
        &admin,
        "SELECT jsonb_build_array(run.status,
                  (SELECT jsonb_agg(attempt_role ORDER BY model_attempt_id)
                     FROM storyos.model_attempts WHERE run_id = run.run_id
                      AND decision_position = 23),
                  jsonb_path_query_array(attempt.payload, '$.items[*].item_id'),
                  jsonb_path_query_array(attempt.payload, '$.unconfirmed_stream_items[*].item_id'))::text
           FROM storyos.model_attempts AS attempt
           JOIN storyos.agent_runs AS run ON run.run_id = attempt.run_id
          WHERE attempt.run_id = $1::text::uuid AND attempt.attempt_role = 'decision'
            AND attempt.decision_position = 23",
        &[&run_id],
    )
    .await;

    assert_eq!(
        last,
        json!([
            "completed",
            ["decision", "retrieval"],
            ["fc_stream", "msg_01"],
            []
        ])
    );
    assert_eq!(served.await.unwrap().len(), count);
}
