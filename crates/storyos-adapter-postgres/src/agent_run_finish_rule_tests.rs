use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_fake_destination::{FakeDestination, LIMIT_ANSWER};
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, CacheUse, CreateRequest,
    DestinationRequest, ModelProviderAdapter, ModelResponse, ModelStreamSink, ModelUsage,
    NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest, complete_agent_run,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{
    ADVISORY_TEXT, AgentRunStatus, CallValidationRefusal, DeploymentDestination,
    FINISH_DOES_NOT_COUNT_RESULT, IntakeRefusal, NativeStreamItem, RESEARCH_TOOL_OFFER,
    StreamItemRole, StreamItemState, ToolChoice,
};

use crate::shared_tests::agent_run_finish_rule::{
    calls, complete, conversation_of, steps, tool_loop_run,
};
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_steer_agent_run::{STEER_AGENT_RUN, steering};
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run, queued_run_offering};

/// The kind of each result of the Run `run_id` that the author reads, in order.
async fn result_kinds(
    store: &crate::PostgresProjectReader,
    scope: &storyos_application::ProjectScope,
    run_id: &str,
) -> Value {
    let record = storyos_application::inspect_agent_run(
        store,
        scope,
        run_id,
        &AgentRunReadSelection::Current,
    )
    .await
    .unwrap()
    .unwrap();
    let results = record.results.unwrap_or_default();
    let kinds = results.iter().map(|result| match result {
        AgentRunResultInspect::Proposal { .. } => json!("proposal"),
        AgentRunResultInspect::Answer { text, .. } => json!(["answer", text]),
        other => json!(format!("{other:?}")),
    });
    json!(kinds.collect::<Vec<_>>())
}

/// ADR 0111: a Run ends at the response with its `finish` call that counted, and the argument
/// `answer` of that call is its final answer. The Host sends no closing request. A response with
/// no text and no function call does not end the Run (ADR 0142), and an empty answer gives no
/// result.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_ends_at_the_response_with_its_finish_call_and_its_answer_is_the_argument() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let required = "required";
    let answer = json!(["answer", ADVISORY_TEXT]);
    let cases = [
        // Criterion 2: one request.
        (
            ["1f3", "1f4"],
            "Help with this passage.",
            json!([["tool_request", required]]),
            json!([answer]),
            None,
        ),
        // Criterion 3: a `propose_edit` response, then the `finish` response.
        (
            ["1f5", "1f6"],
            "Revise these passages in the narrator voice. SCRIPT:propose_alone",
            json!([["tool_request", required], ["tool_request", required]]),
            json!(["proposal", answer]),
            None,
        ),
        // Criterion 4: a `propose_edit` call and a `finish` call in one response.
        (
            ["1f9", "1fa"],
            "Revise these passages in the narrator voice.",
            json!([["tool_request", required]]),
            json!(["proposal", answer]),
            Some(("result_recorded", "available")),
        ),
        // Criterion 6: an empty answer.
        (
            ["1f7", "1f8"],
            "SCRIPT:empty_final_answer",
            json!([["tool_request", required]]),
            json!([]),
            Some(("unknown", "missing")),
        ),
        // Criterion 7: a response with no text and no function call, then the `finish` response.
        (
            ["1fc", "1fd"],
            "SCRIPT:blank_first",
            json!([[null, required], ["tool_request", required]]),
            json!([answer]),
            None,
        ),
    ];
    for (prefixes, message, expected_steps, expected_results, damaged_answer) in cases {
        let (scope, _, _, run_id) =
            tool_loop_run(&store, &admin, prefixes, message, None, false).await;
        let steps = steps(&admin, &run_id).await;
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                json!(
                    steps
                        .iter()
                        .map(|step| json!([step[0], step[1]]))
                        .collect::<Vec<_>>()
                ),
                record.status,
                result_kinds(&store, &scope, &run_id).await,
            ),
            (expected_steps, AgentRunStatus::Completed, expected_results),
            "{message}"
        );
        // Each RunStep continues from the response of the RunStep before it, also from a response
        // with no text.
        for pair in steps.windows(2) {
            assert_eq!((&pair[1][3], pair[0][2].is_string()), (&pair[0][2], true));
        }
        // Missing finish evidence is different from a known end with no answer. An earlier
        // Proposal still has its own record.
        let Some(expected) = damaged_answer else {
            continue;
        };
        admin
            .execute(
                "UPDATE storyos.tool_calls SET arguments = arguments - 'answer'
              WHERE run_id = $1::text::uuid AND function_name = 'finish'",
                &[&run_id],
            )
            .await
            .unwrap();
        let task = store
            .agent_trace_summary(&scope, &run_id)
            .await
            .unwrap()
            .unwrap()
            .task;
        assert_eq!((task.outcome, task.evidence), expected);
    }
}

/// ADR 0142, the create path: a complete response with a text and no function call ends the Run
/// in its first RunStep. The text is the final answer, as the text of a last RunStep: the Run read
/// gives the text that the fake streamed, which is the text of the Run Preview, and the answer
/// advances the continuation. The Run has one model request and no ToolCall, and the next Run of
/// the Conversation continues from that response.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_with_no_function_call_ends_the_run_and_is_its_final_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, _, run_id) = tool_loop_run(
        &store,
        &admin,
        ["d08", "d09"],
        "SCRIPT:text_answer",
        None,
        true,
    )
    .await;
    let record = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let decision = match &record.decision {
        AgentRunDecisionInspect::Advisory {
            text,
            continuation_binding_id,
            ..
        } => json!([text, continuation_binding_id.is_some()]),
        other => json!(format!("{other:?}")),
    };
    let ended = steps(&admin, &run_id).await;
    assert_eq!(
        (
            json!(
                (ended.iter())
                    .map(|step| json!([step[0], step[1]]))
                    .collect::<Vec<_>>()
            ),
            record.status,
            decision,
            result_kinds(&store, &scope, &run_id).await,
            calls(&admin, &run_id).await,
        ),
        (
            json!([["advisory", "required"]]),
            AgentRunStatus::Completed,
            json!([ADVISORY_TEXT, true]),
            json!([["answer", ADVISORY_TEXT]]),
            Vec::<Value>::new(),
        )
    );
    let next = Admission {
        message: "Help again.",
        conversation: conversation_of("d08"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "d0a")
    .await;
    complete(&store, &admin, &scope, &next).await;
    assert_eq!(steps(&admin, &next).await[0][3], ended[0][2]);
}

/// ADR 0111: the next Run of the Conversation continues from the response with the
/// `finish` call that ended the earlier Run, also when its answer is empty.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_next_run_of_the_conversation_continues_from_the_response_with_the_finish_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The second Run ends with an empty answer, and the third Run follows it.
    let message = "SCRIPT:empty_final_answer";
    let (scope, chapter_id, first, second) =
        tool_loop_run(&store, &admin, ["1f1", "1f2"], message, None, true).await;
    let record = store
        .read_agent_run(&scope, &first, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        record.decision,
        AgentRunDecisionInspect::Advisory {
            continuation_binding_id: Some(_),
            ..
        }
    ));
    let third = Admission {
        message: "Help again.",
        conversation: conversation_of("1f1"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "1fb")
    .await;
    complete(&store, &admin, &scope, &third).await;

    for (run, next) in [(&first, &second), (&second, &third)] {
        let finish = steps(&admin, run).await.last().unwrap()[2].clone();
        assert!(finish.is_string());
        assert_eq!(steps(&admin, next).await[0][3], finish);
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_rebuilt_run_records_its_reference_recovery_once_across_run_steps() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for ([a, b, c], [suffix, second_suffix], request, rejected_at) in [
        (["8f4", "8f5", "8f6"], [0x8f6f, 0x8f6e], 2, 0),
        (["8f1", "8f2", "8f3"], [0x8f3f, 0x8f3e], 1, 1),
    ] {
        // The destination lost the reference of the finish response of the second Run.
        let message = "Help with this passage. SCRIPT:reference-expires";
        let (scope, chapter_id, first, second) =
            tool_loop_run(&store, &admin, [a, b], message, None, true).await;
        let third = Admission {
            message: "SCRIPT:blank_first",
            conversation: conversation_of(a),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, c)
        .await;
        // Steering can precede the rejection or come between the rejection and the new dispatch.
        let input = steering(&admin, &third, /*characters*/ 1).await;
        let mut calls = vec![issued(&store, &scope, suffix, &STEER_AGENT_RUN, input).await];
        if request == 2 {
            // A second retained input must wait for the first input to get its request.
            let next = steering(&admin, &third, /*characters*/ 2).await;
            calls.push(issued(&store, &scope, second_suffix, &STEER_AGENT_RUN, next).await);
        }
        let author = AuthorAt::new(
            &store,
            Moment::BeforeRequest(request),
            AuthorAction::Steer(calls),
        );
        settle(&store, &admin, &scope, &third, &author)
            .await
            .unwrap();

        // The first full request rebuilds the reference. The next request continues its response.
        let record = store
            .read_agent_run(&scope, &third, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        let inputs = crate::shared_tests::run_timeline_items::steering_inputs(&record);
        assert_eq!(inputs.len(), request);
        let trace = async || {
            store
                .agent_trace_steps(&scope, &third, /*after*/ None)
                .await
                .unwrap()
                .unwrap()
        };
        let page = trace().await;
        let [rejected, rebuilt, later] = page.attempts.as_slice() else {
            panic!("expected the full input and a continuation");
        };
        let prior = store
            .agent_trace_steps(&scope, &second, /*after*/ None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                rejected.position,
                rebuilt.position,
                rebuilt.prior_run_id.as_ref(),
                rebuilt.prior_attempt_id.as_ref(),
                rebuilt.rebuilt_after.as_ref(),
                rebuilt.rebuilt,
                later.rebuilt
            ),
            (
                rejected_at,
                1,
                Some(&second),
                Some(&prior.attempts[0].attempt_id),
                Some(&rejected.attempt_id),
                Some(true),
                None
            )
        );
        let recoveries: Vec<String> = admin
            .query(
                "SELECT disposition FROM storyos.context_reference_recoveries
                  WHERE successor_run_id = $1::text::uuid",
                &[&third],
            )
            .await
            .unwrap()
            .iter()
            .map(|row| row.get(0))
            .collect();
        assert_eq!(
            (record.status, recoveries, steps(&admin, &third).await.len()),
            (AgentRunStatus::Completed, vec!["rebuilt".to_owned()], 2)
        );
        // The recovery alone can name another valid response in this Conversation.
        admin
            .execute(
                "UPDATE storyos.context_reference_recoveries
                    SET predecessor_run_id = other.run_id,
                        predecessor_model_attempt_id = other.model_attempt_id,
                        predecessor_continuation_binding_id = other.continuation_binding_id
                   FROM storyos.model_attempts AS other
                  WHERE other.run_id = $1::text::uuid AND other.attempt_role = 'decision'
                    AND successor_run_id = $2::text::uuid",
                &[&first, &third],
            )
            .await
            .unwrap();
        let damaged = trace().await;
        let attempt = &damaged.attempts[1];
        assert_eq!(
            (
                attempt.prior_run_id.as_ref(),
                attempt.prior_attempt_id.as_ref(),
                attempt.rebuilt,
                attempt.rebuilt_after.as_ref()
            ),
            (None, None, None, None)
        );
    }
}

/// The function output of the call `call_id` that the request of RunStep 1 sent.
async fn second_step_output(admin: &Client, run_id: &str, call_id: &str) -> Value {
    json_of(
        admin,
        "SELECT (SELECT output -> 'output' FROM jsonb_array_elements(
                       (payload #>> '{wire,serialized_payload}')::jsonb -> 'tool_outputs')
                       AS output WHERE output ->> 'call_id' = $2)::text
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                AND decision_position = 1",
        &[&run_id, &call_id],
    )
    .await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_refused_call_gives_its_reason_and_the_model_corrects_it_before_finish_counts() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let unexposed = CallValidationRefusal::Unexposed;
    let malformed = CallValidationRefusal::Intake(IntakeRefusal::Malformed);
    let query = CallValidationRefusal::Intake(IntakeRefusal::Query);
    let cases = [
        (["2d1", "2d2"], "look_up_notes", "{}", None, unexposed),
        (["2d3", "2d4"], "finish", r#"{"now":true}"#, None, malformed),
        (
            ["2d5", "2d6"],
            "web_search",
            r#"{"query":""}"#,
            Some(&RESEARCH_TOOL_OFFER),
            query,
        ),
    ];
    for (prefixes, name, arguments, research, refusal) in cases {
        let message = format!("SCRIPT:refuse {name} {arguments}");
        let (scope, _, _, run_id) =
            tool_loop_run(&store, &admin, prefixes, &message, research, false).await;
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        let refused_call = format!("call_{name}_refused");

        // The refused call does not end the Run, and the `finish` call beside it does not
        // count. The next RunStep is an ordinary RunStep, and its `finish` call counts.
        assert_eq!(
            (
                calls(&admin, &run_id).await,
                json!(
                    steps(&admin, &run_id)
                        .await
                        .iter()
                        .map(|step| json!([step[0], step[1]]))
                        .collect::<Vec<_>>()
                ),
                second_step_output(&admin, &run_id, &refused_call).await,
                record.status,
                matches!(record.decision, AgentRunDecisionInspect::Advisory { ref text, .. }
                    if text == ADVISORY_TEXT),
            ),
            (
                vec![
                    json!([0, name, "refused", refusal.label(), refusal.result_text()]),
                    json!([0, "finish", "settled", null, FINISH_DOES_NOT_COUNT_RESULT]),
                    json!([1, "finish", "settled", null, ""]),
                ],
                json!([["tool_request", "required"], ["tool_request", "required"]]),
                json!(format!(
                    r#"<tool_result source="{refused_call}" state="rejected">{}</tool_result>"#,
                    refusal.result_text()
                )),
                AgentRunStatus::Completed,
                true,
            ),
            "{message}"
        );
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_last_of_24_run_steps_gives_its_text_as_the_final_answer_and_executes_no_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let cases = [
        (["2d7", "2d8"], "SCRIPT:never_finish", json!(LIMIT_ANSWER)),
        (["2d9", "2da"], "SCRIPT:never_finish_quietly", Value::Null),
    ];
    for (prefixes, message, expected_answer) in cases {
        let (scope, _, _, run_id) =
            tool_loop_run(&store, &admin, prefixes, message, None, false).await;
        let steps = steps(&admin, &run_id).await;
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        let answer = match record.decision {
            AgentRunDecisionInspect::Advisory { text, .. } => json!(text),
            AgentRunDecisionInspect::Absent => Value::Null,
            other => panic!("{message}: {other:?}"),
        };
        let calls = calls(&admin, &run_id).await;
        let mut expected_choices = vec![json!("required"); 23];
        expected_choices.push(json!("none"));

        // The calls of RunStep 24 (position 23) have no ToolCall.
        assert_eq!(
            (
                steps.iter().map(|step| step[1].clone()).collect::<Vec<_>>(),
                (calls.len(), calls.last().map(|call| call[0].clone())),
                record.status,
                answer,
            ),
            (
                expected_choices,
                (46, Some(json!(22))),
                AgentRunStatus::Completed,
                expected_answer
            ),
            "{message}"
        );
    }
}

/// The fake destination with the `SCRIPT:never_finish` script for each create before the last
/// RunStep. The recovery script of the author message loses the first create of the last
/// RunStep. A `finish` call, with a text unless `quiet`, answers the Retrieve of its reference
/// when `retrieved`, and the successor create.
struct LoseLastCreate {
    retrieved: bool,
    quiet: bool,
}

enum LastStepExchange {
    Fake(<FakeDestination as ModelProviderAdapter>::Prepared),
    Scripted,
}

impl ModelProviderAdapter for LoseLastCreate {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = LastStepExchange;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let request = match request {
            DestinationRequest::Create(create) if create.tool_choice != ToolChoice::None => {
                DestinationRequest::Create(CreateRequest {
                    author_message: "SCRIPT:never_finish".to_owned(),
                    ..create.clone()
                })
            }
            other => other.clone(),
        };
        let prepared = FakeDestination.prepare(&request).await?;
        let scripted = match &request {
            DestinationRequest::Retrieve(_) => self.retrieved,
            DestinationRequest::Create(create) => create.successor_of.is_some(),
            DestinationRequest::Abort(_) => false,
        };
        Ok(PreparedRequest {
            prepared: match scripted {
                true => LastStepExchange::Scripted,
                false => LastStepExchange::Fake(prepared.prepared),
            },
            projection: prepared.projection,
        })
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let LastStepExchange::Fake(prepared) = prepared else {
            let text = NativeStreamItem {
                item_id: "msg_01".to_owned(),
                role: StreamItemRole::Assistant,
                state: StreamItemState::Complete,
                text: Some(LIMIT_ANSWER.to_owned()),
                summary: None,
                call_id: None,
                arguments: None,
                refusal: None,
                native_type: None,
                name: None,
            };
            let call = NativeStreamItem {
                item_id: "fc_01".to_owned(),
                role: StreamItemRole::Tool,
                text: None,
                call_id: Some("call_finish_lost".to_owned()),
                arguments: Some("{}".to_owned()),
                native_type: Some(storyos_core::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
                name: Some("finish".to_owned()),
                ..text.clone()
            };
            return Observation::Terminal(ModelResponse {
                state: StreamItemState::Complete,
                items: match self.quiet {
                    true => vec![call],
                    false => vec![text, call],
                },
                usage: ModelUsage::Unknown,
                cache_use: CacheUse::Unknown,
                response_reference: None,
            });
        };
        FakeDestination.exchange(prepared, sink).await
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_recovered_response_of_the_last_run_step_executes_no_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The author message selects the recovery path. The adapter scripts each response.
    let cases = [
        (["2db", "2dc"], "SCRIPT:retrieve-complete", true, false),
        (["2dd", "2de"], "SCRIPT:successor-once", false, false),
        (["2df", "2e0"], "SCRIPT:retrieve-complete", true, true),
        (["2e1", "2e2"], "SCRIPT:successor-once", false, true),
    ];
    for (prefixes, message, retrieved, quiet) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, chapter_id, first) =
            queued_run_offering(&store, prefixes[0], destination.clone(), None).await;
        complete(&store, &admin, &scope, &first).await;
        let run_id = Admission {
            destination,
            message,
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, prefixes[1])
        .await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        complete_agent_run(
            &store,
            &LoseLastCreate { retrieved, quiet },
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        let calls = calls(&admin, &run_id).await;
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();

        let answer = match record.decision {
            AgentRunDecisionInspect::Advisory { text, .. } => json!(text),
            AgentRunDecisionInspect::Absent => Value::Null,
            other => panic!("{message}: {other:?}"),
        };

        if quiet {
            let trace = async || {
                let summary = store
                    .agent_trace_summary(&scope, &run_id)
                    .await
                    .unwrap()
                    .unwrap();
                (summary.state, summary.task.outcome, summary.task.evidence)
            };
            let completed = AgentRunStatus::Completed;
            assert_eq!(trace().await, (completed, "no_result", "available"));
            if retrieved {
                admin
                    .execute(
                        "UPDATE storyos.model_attempts SET continuation_binding_id = NULL
                          WHERE run_id = $1::text::uuid AND decision_position = $2::text::numeric",
                        &[
                            &run_id,
                            &(storyos_core::AgentRunKind::Author.max_run_steps() - 1).to_string(),
                        ],
                    )
                    .await
                    .unwrap();
                assert_eq!(trace().await, (completed, "unknown", "missing"));
            } else {
                // Give an earlier settled call the identity of a Tool with a missing result link.
                for spec in [
                    storyos_core::PROPOSE_EDIT_TOOL_SPEC,
                    storyos_core::SUBMIT_RESEARCH_TOOL_SPEC,
                ] {
                    admin
                        .execute(
                            "UPDATE storyos.tool_calls SET function_name = $2, tool_spec_revision = $3
                              WHERE run_id = $1::text::uuid AND decision_position = 0 AND state = 'settled'",
                            &[&run_id, &spec.operation.function_name(), &spec.revision],
                        )
                        .await
                        .unwrap();
                    assert_eq!(trace().await, (completed, "unknown", "missing"));
                }
            }
        }
        // The `finish` call of the recovered response of RunStep 24 has no ToolCall, and no
        // RunStep 25 opens. A response with no text completes the Run with no result.
        assert_eq!(
            (
                steps(&admin, &run_id).await.len(),
                (calls.len(), calls.last().map(|call| call[0].clone())),
                record.status,
                answer,
            ),
            (
                24,
                (46, Some(json!(22))),
                AgentRunStatus::Completed,
                if quiet {
                    Value::Null
                } else {
                    json!(LIMIT_ANSWER)
                },
            ),
            "{message} {quiet}"
        );
    }
}

/// The one item of a response that is cut before it is complete.
#[derive(Clone, Copy, Debug)]
enum CutItem {
    /// A `finish` call with an answer, in this state.
    Finish(StreamItemState),
    /// A partial message text.
    Text,
    /// No item: the response ends before its first item.
    Nothing,
}

/// A destination whose first response is cut before it is complete.
struct CutResponse {
    item: CutItem,
}

impl ModelProviderAdapter for CutResponse {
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
        _prepared: Self::Prepared,
        _sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let item = |role, state, text: Option<&str>, arguments: Option<String>| NativeStreamItem {
            item_id: "item_cut".to_owned(),
            role,
            state,
            text: text.map(str::to_owned),
            summary: None,
            call_id: arguments.as_ref().map(|_| "call_finish_cut".to_owned()),
            native_type: arguments
                .as_ref()
                .map(|_| storyos_core::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
            name: arguments.as_ref().map(|_| "finish".to_owned()),
            arguments,
            refusal: None,
        };
        let items = match self.item {
            CutItem::Finish(state) => {
                let arguments = match state {
                    StreamItemState::Complete => {
                        json!({ "answer": ADVISORY_TEXT, "used_memory": [] }).to_string()
                    }
                    _ => r#"{"answer":"Keep the"#.to_owned(),
                };
                vec![item(StreamItemRole::Tool, state, None, Some(arguments))]
            }
            CutItem::Text => vec![item(
                StreamItemRole::Assistant,
                StreamItemState::Incomplete,
                Some("Keep the"),
                None,
            )],
            CutItem::Nothing => Vec::new(),
        };
        Observation::Terminal(ModelResponse {
            state: StreamItemState::Incomplete,
            items,
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: None,
        })
    }
}

/// Criterion 9 of the ticket: a response that is cut before it is complete gives the outcome of a
/// cut closing response before ADR 0111. The Run completes with no Agent Decision, no ToolCall,
/// and no result, also when its `finish` call is complete, and also when the response ends before
/// its first Tool item. No second RunStep opens.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cut_response_completes_the_run_with_no_result() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let cases = [
        ("2e3", CutItem::Finish(StreamItemState::Complete)),
        ("2e4", CutItem::Finish(StreamItemState::Incomplete)),
        ("2e5", CutItem::Text),
        ("2e6", CutItem::Nothing),
    ];
    for (prefix, item) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, _, run_id) = queued_run_offering(&store, prefix, destination, None).await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        complete_agent_run(
            &store,
            &CutResponse { item },
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        let record = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();

        assert_eq!(
            (
                steps(&admin, &run_id).await.len(),
                calls(&admin, &run_id).await.len(),
                record.status,
                matches!(record.decision, AgentRunDecisionInspect::Absent),
                result_kinds(&store, &scope, &run_id).await,
            ),
            (1, 0, AgentRunStatus::Completed, true, json!([])),
            "{item:?}"
        );
    }
}

/// A destination whose first response is complete and holds one `finish` call for each answer,
/// in order.
struct FinishCalls {
    answers: &'static [&'static str],
}

impl ModelProviderAdapter for FinishCalls {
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
        _prepared: Self::Prepared,
        _sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let items = (self.answers.iter().enumerate())
            .map(|(index, answer)| NativeStreamItem {
                item_id: format!("fc_finish_{index}"),
                role: StreamItemRole::Tool,
                state: StreamItemState::Complete,
                text: None,
                summary: None,
                call_id: Some(format!("call_finish_{index}")),
                arguments: Some(json!({ "answer": answer, "used_memory": [] }).to_string()),
                refusal: None,
                native_type: Some(storyos_core::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
                name: Some("finish".to_owned()),
            })
            .collect();
        Observation::Terminal(ModelResponse {
            state: StreamItemState::Complete,
            items,
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: None,
        })
    }
}

/// ADR 0111: each reader gets the same final answer. When a response has more than one
/// `finish` call, the first in item order gives the answer. An answer of only white space, also
/// U+00A0, is no answer for the Run read and for the shared SQL source of the other readers.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_reader_gets_the_answer_of_the_first_finish_call_and_one_blank_rule() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let cases: [(&str, &'static [&'static str], Value); 3] = [
        ("2e7", &["\u{a0}"], json!([])),
        ("2e8", &["", "The second answer."], json!([])),
        (
            "2e9",
            &["The first answer.", "The second answer."],
            json!(["The first answer."]),
        ),
    ];
    for (prefix, answers, expected) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, _, run_id) = queued_run_offering(&store, prefix, destination, None).await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        complete_agent_run(
            &store,
            &FinishCalls { answers },
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        let shared: Vec<String> = admin
            .query(
                concat!(
                    "SELECT answer.text FROM storyos.agent_runs AS run
                      CROSS JOIN LATERAL (",
                    crate::agent_run_final_answer::final_answer_rows!("run"),
                    ") AS answer WHERE run.run_id = $1::text::uuid"
                ),
                &[&run_id],
            )
            .await
            .unwrap()
            .iter()
            .map(|row| row.get(0))
            .collect();
        let answers: Vec<Value> = result_kinds(&store, &scope, &run_id)
            .await
            .as_array()
            .unwrap()
            .iter()
            .map(|result| result[1].clone())
            .collect();

        assert_eq!(
            (json!(answers), json!(shared)),
            (expected.clone(), expected),
            "{prefix}"
        );
    }
}
