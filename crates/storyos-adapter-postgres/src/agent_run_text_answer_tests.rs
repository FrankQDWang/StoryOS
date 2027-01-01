//! The text of a response as the final answer of a Run of the author (ADR 0174): each row of the
//! table of issue 2762 in the store. Test prefixes `019`, `01c` to `020`, `02f`, `039`, `04b` to
//! `04f`, `060`, `065` to `067`, `06a`, `06e`, `06f`, `080`, `088`, `089`, `09b`, `09c`, `2e7` to
//! `2e9`, `4a4`, `4a5`, `4ce`, `4cf`, `4d0`, `4d5` to `4f5`, `a8e`, and `a8f`.

use std::sync::Mutex;

use serde_json::{Value, json};
use storyos_adapter_fake_destination::{FakeDestination, LIMIT_ANSWER};
use storyos_application::{
    AgentRunReadSelection, CacheUse, ConversationSelection, DestinationRequest,
    ModelProviderAdapter, ModelResponse, ModelStreamSink, ModelUsage, Observation,
    PreDispatchRefusal, PreparedRequest, ProjectScope, RunPlace, RunTimelineItem,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{
    ADVISORY_TEXT, AUTHOR_FINISH_DOES_NOT_COUNT_RESULT, DeploymentDestination,
    FINISH_WITH_NO_TEXT_RESULT, NativeStreamItem, StreamItemState,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{
    complete, conversation_of, finish_item, steps, text_item, tool_loop_run,
};
use crate::shared_tests::agent_run_read_chapter::project;
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle, steering};
use crate::shared_tests::agent_run_submit_research::research_project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, queued_run};
use crate::shared_tests::research_source::SEARCH_TEXT;
use crate::statement_cache::Client;

/// One response: its text, or an empty text for none, and the name and the arguments of each call.
type Response = (&'static str, &'static [(&'static str, &'static str)]);

const ANSWER: &str = "雾港在海湾最北端。";
const PROGRESS: &str = "我先看第一章。";
const FINISH: (&str, &str) = ("finish", r#"{"used_memory":[]}"#);
const PLAN: (&str, &str) = (
    "update_plan",
    r#"{"steps":[{"text":"Read","status":"in_progress"}]}"#,
);
/// The change of the declared target of the request, whose identity replaces `TARGET`.
const EDIT: (&str, &str) = (
    "propose_edit",
    r#"{"summary":"Shorter.","changes":[{"block_id":"TARGET","candidate_text":"Rain.","explanation":"Shorter."}]}"#,
);
const REPLACE: (&str, &str) = (
    "propose_replacement",
    r#"{"summary":"林舟 becomes 林晚.","pairs":[{"text":"林舟","replacement":"林晚","places":null}]}"#,
);
/// The same change with an empty summary.
const EDIT_WITH_NO_SUMMARY: (&str, &str) = (
    "propose_edit",
    r#"{"summary":"","changes":[{"block_id":"TARGET","candidate_text":"Rain.","explanation":"Shorter."}]}"#,
);
const UNKNOWN: (&str, &str) = ("look_up_notes", "{}");

/// A model that gives `responses` in order, one to each request.
struct Scripted {
    responses: &'static [Response],
    requests: Mutex<usize>,
}

impl ModelProviderAdapter for Scripted {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = (usize, Vec<NativeStreamItem>);

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let DestinationRequest::Create(create) = request else {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        };
        let projection = FakeDestination.prepare(request).await?.projection;
        let mut requests = self.requests.lock().unwrap();
        let (text, calls) = self.responses[*requests];
        let calls = calls.iter().enumerate().map(|(index, (name, arguments))| {
            let arguments = match create.declared_targets.first() {
                Some(target) => arguments.replace("TARGET", &target.block_id),
                None => (*arguments).to_owned(),
            };
            NativeStreamItem {
                arguments: Some(arguments),
                name: Some((*name).to_owned()),
                ..finish_item(&format!("call_{requests}_{index}"))
            }
        });
        let items = (!text.is_empty())
            .then(|| text_item(text))
            .into_iter()
            .chain(calls)
            .collect();
        *requests += 1;
        Ok(PreparedRequest {
            projection,
            prepared: (*requests, items),
        })
    }

    async fn exchange(
        &self,
        (request, items): Self::Prepared,
        _sink: &mut impl ModelStreamSink,
    ) -> Observation {
        Observation::Terminal(ModelResponse {
            state: StreamItemState::Complete,
            items,
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: Some(format!("resp_scripted_{request}")),
        })
    }
}

/// What the author sees of the settled Run `run_id`: its status, its Work Notes, and its results;
/// then the answer of the shared SQL source of the other readers, and each ToolCall with its
/// RunStep, state, refusal, and result.
async fn shown(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> [Value; 5] {
    let run = store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let notes: Vec<&str> = (run.timeline.iter().flatten())
        .filter_map(|item| match item {
            RunTimelineItem::WorkNote { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    let results: Vec<Value> = (run.results.iter().flatten())
        .map(|result| match result {
            AgentRunResultInspect::Answer { text, .. } => json!(["answer", text]),
            AgentRunResultInspect::Proposal { .. } => json!("proposal"),
            other => json!(format!("{other:?}")),
        })
        .collect();
    let shared = json_of(
        admin,
        concat!(
            "SELECT coalesce(jsonb_agg(answer.text), '[]')::text FROM storyos.agent_runs AS run
              CROSS JOIN LATERAL (",
            crate::agent_run_final_answer::final_answer_rows!("run"),
            ") AS answer WHERE run.run_id = $1::text::uuid"
        ),
        &[&run_id],
    )
    .await;
    let calls = json_of(
        admin,
        "SELECT coalesce(jsonb_agg(jsonb_build_array(decision_position, function_name, state,
                           refusal, CASE WHEN function_name = 'finish' THEN result_text END)
                           ORDER BY decision_position, call_position), '[]')::text
           FROM storyos.tool_calls WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    [
        json!(format!("{:?}", run.status)),
        json!(notes),
        json!(results),
        shared,
        calls,
    ]
}

/// The `finish` call of the RunStep `step` that ends the Run.
fn counted(step: u64) -> Value {
    json!([step, "finish", "settled", null, ""])
}

/// The rows 1 to 8 of the table: whether the response ends the Run, and the place of its text. The
/// Run has one request for each scripted response, and the next Run of the Conversation continues
/// from the last one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_row_of_the_table_ends_the_run_or_continues_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let empty = |step: u64| {
        json!([
            step,
            "finish",
            "refused",
            "finish_with_no_text",
            FINISH_WITH_NO_TEXT_RESULT
        ])
    };
    let edited = json!([0, "propose_edit", "settled", null, null]);
    let answer = json!(["answer", ANSWER]);
    // The row, the leads of the Run and of its next Run, the responses, the Work Notes, the results,
    // and the calls.
    type Case = (
        &'static str,
        [&'static str; 2],
        &'static [Response],
        Value,
        Value,
        Value,
    );
    let cases: Vec<Case> = vec![
        (
            "1: a text and finish",
            ["4d5", "4d7"],
            &[(ANSWER, &[FINISH])],
            json!([]),
            json!([answer]),
            json!([counted(0)]),
        ),
        (
            "2: a text, an accepted propose_edit, and finish",
            ["4d9", "4dc"],
            &[(ANSWER, &[EDIT, FINISH])],
            json!([]),
            json!(["proposal", answer]),
            json!([edited, counted(0)]),
        ),
        (
            "3: a text, a refused call, and finish",
            ["4de", "4df"],
            &[(PROGRESS, &[UNKNOWN, FINISH]), (ANSWER, &[FINISH])],
            json!([PROGRESS]),
            json!([answer]),
            json!([
                [0, "look_up_notes", "refused", "unexposed_name", null],
                [
                    0,
                    "finish",
                    "settled",
                    null,
                    AUTHOR_FINISH_DOES_NOT_COUNT_RESULT
                ],
                counted(1)
            ]),
        ),
        (
            "4: finish with no text or white space, and no result",
            ["4e3", "4e5"],
            &[
                ("", &[FINISH]),
                ("\u{a0}\n", &[FINISH]),
                (ANSWER, &[FINISH]),
            ],
            json!([]),
            json!([answer]),
            json!([empty(0), empty(1), counted(2)]),
        ),
        (
            "5: finish with no text beside an accepted propose_edit",
            ["4e7", "4ef"],
            &[("", &[EDIT, FINISH])],
            json!([]),
            json!(["proposal"]),
            json!([edited, counted(0)]),
        ),
        (
            "5: finish with no text after an accepted propose_edit",
            ["4cf", "4f5"],
            &[(PROGRESS, &[EDIT]), ("", &[FINISH])],
            json!([PROGRESS]),
            json!(["proposal"]),
            json!([edited, counted(1)]),
        ),
        (
            "6: a text and no call",
            ["4a4", "4a5"],
            &[(ANSWER, &[])],
            json!([]),
            json!([answer]),
            json!([]),
        ),
        (
            "7: a text and a call other than finish",
            ["4a8", "4a9"],
            &[(PROGRESS, &[PLAN]), (ANSWER, &[FINISH])],
            json!([PROGRESS]),
            json!([answer]),
            json!([[0, "update_plan", "settled", null, null], counted(1)]),
        ),
        (
            "8: a text and finish with wrong arguments",
            ["4ab", "4ad"],
            &[
                (PROGRESS, &[("finish", r#"{"answer":"Old."}"#)]),
                (ANSWER, &[FINISH]),
            ],
            json!([PROGRESS]),
            json!([answer]),
            json!([
                [
                    0,
                    "finish",
                    "refused",
                    "intake_malformed",
                    storyos_core::CallValidationRefusal::Intake(
                        storyos_core::IntakeRefusal::Malformed
                    )
                    .result_text()
                ],
                counted(1)
            ]),
        ),
    ];
    for (row, [lead, next], responses, notes, results, calls) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, chapter_id, run_id) = queued_run(&store, lead, destination).await;
        let model = Scripted {
            responses,
            requests: Mutex::new(0),
        };
        settle(&store, &admin, &scope, &run_id, &model)
            .await
            .unwrap();
        let shared: Vec<&str> = match results.to_string().contains(ANSWER) {
            true => vec![ANSWER],
            false => Vec::new(),
        };

        assert_eq!(
            shown(&store, &admin, &scope, &run_id).await,
            [json!("Completed"), notes, results, json!(shared), calls],
            "{row}"
        );
        assert_eq!(model.requests.into_inner().unwrap(), responses.len());
        let next = Admission {
            message: "Help again.",
            conversation: conversation_of(lead),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, next)
        .await;
        complete(&store, &admin, &scope, &next).await;
        assert_eq!(
            steps(&admin, &next).await[0][3],
            steps(&admin, &run_id).await.last().unwrap()[2],
            "{row}"
        );
    }
}

/// Row 9: a Steering Input arrives while the model writes a text that would end the Run. The Run goes
/// on, so the text is a Kept Text before the input (ADR 0176), and the text of the response that ends
/// the Run is the answer.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_text_before_a_steering_input_is_a_kept_text_and_not_the_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let planned = json!([0, "update_plan", "settled", null, null]);
    let cases: [(&str, u16, &'static [Response], Value); 3] = [
        (
            "4d0",
            0x4ce0,
            &[("First.", &[FINISH]), (ANSWER, &[FINISH])],
            json!([counted(0), counted(1)]),
        ),
        ("a8e", 0xa8e8, &[("First.", &[]), (ANSWER, &[])], json!([])),
        (
            "a8f",
            0xa8f8,
            &[("First.", &[PLAN, FINISH]), (ANSWER, &[FINISH])],
            json!([planned, counted(0), counted(1)]),
        ),
    ];
    for (lead, suffix, responses, calls) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, _, run_id) = queued_run(&store, lead, destination).await;
        let input = steering(&store, &scope, suffix, &run_id, "Why this one?", None).await;
        let author = AuthorAt::with_model(
            Scripted {
                responses,
                requests: Mutex::new(0),
            },
            &store,
            Moment::DuringRequest(1),
            AuthorAction::Steer(vec![input]),
        );
        settle(&store, &admin, &scope, &run_id, &author)
            .await
            .unwrap();
        let run = (store.read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current))
            .await
            .unwrap()
            .unwrap();
        let texts: Vec<Value> = (run.timeline.iter().flatten())
            .map(|item| match item {
                RunTimelineItem::KeptText { text, .. } => json!(["kept_text", text]),
                RunTimelineItem::SteeringInput(input) => json!(["input", input.author_message]),
                other => json!(format!("{other:?}")),
            })
            .collect();

        assert_eq!(
            (json!(texts), shown(&store, &admin, &scope, &run_id).await),
            (
                json!([["kept_text", "First."], ["input", "Why this one?"]]),
                [
                    json!("Completed"),
                    json!([]),
                    json!([["answer", ANSWER]]),
                    json!([ANSWER]),
                    calls,
                ]
            ),
            "{lead}"
        );
    }
}

/// Row 13: a result from before a Steering Input that the Run read does not answer that input, so
/// `finish` with no text does not count. A result from after the input counts.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_result_from_before_a_steering_input_does_not_end_the_run_with_no_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let edited = |step: u64| json!([step, "propose_edit", "settled", null, null]);
    let cases: [(&str, u16, &'static [Response], Value, Value); 2] = [
        (
            "06e",
            0x0800,
            &[("", &[EDIT]), ("", &[FINISH]), (ANSWER, &[FINISH])],
            json!(["proposal", ["answer", ANSWER]]),
            json!([
                edited(0),
                [
                    1,
                    "finish",
                    "refused",
                    "finish_with_no_text",
                    FINISH_WITH_NO_TEXT_RESULT
                ],
                counted(2)
            ]),
        ),
        (
            "06f",
            0x0880,
            &[("", &[PLAN]), ("", &[EDIT, FINISH])],
            json!(["proposal"]),
            json!([
                [0, "update_plan", "settled", null, null],
                edited(1),
                counted(1)
            ]),
        ),
    ];
    for (lead, suffix, responses, results, calls) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, _, run_id) = queued_run(&store, lead, destination).await;
        let input = steering(&store, &scope, suffix, &run_id, "Why this one?", None).await;
        let model = Scripted {
            responses,
            requests: Mutex::new(0),
        };
        let author = AuthorAt::with_model(
            model,
            &store,
            Moment::DuringRequest(1),
            AuthorAction::Steer(vec![input]),
        );
        settle(&store, &admin, &scope, &run_id, &author)
            .await
            .unwrap();
        let [status, _, shown_results, _, shown_calls] =
            shown(&store, &admin, &scope, &run_id).await;

        assert_eq!(
            [status, shown_results, shown_calls],
            [json!("Completed"), results, calls],
            "{lead}"
        );
    }
}

/// Row 10: the text of the last RunStep is the answer, and the text of each earlier RunStep stays a
/// Work Note.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_text_of_the_last_run_step_is_the_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let message = "SCRIPT:never_finish";
    let (scope, _, _, run_id) =
        tool_loop_run(&store, &admin, ["4af", "4b0"], message, None, false).await;
    let [status, notes, results, shared, _] = shown(&store, &admin, &scope, &run_id).await;

    assert_eq!(
        [status, notes, results, shared],
        [
            json!("Completed"),
            json!(vec![ADVISORY_TEXT; 23]),
            json!([["answer", LIMIT_ANSWER]]),
            json!([LIMIT_ANSWER]),
        ]
    );
}

/// Row 11, and a response with two `finish` calls: the first one in item order gives the answer. A
/// stored Run of an earlier package has the answer in the arguments, and the text beside it stays a
/// Work Note. Each reader has the same answer, and a blank answer is no answer.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stored_finish_call_with_an_answer_keeps_its_work_note_and_its_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let cases: [(&str, Option<&str>, Value, Value); 3] = [
        ("2e7", None, json!([]), json!([PROGRESS])),
        ("2e8", Some(ANSWER), json!([PROGRESS]), json!([ANSWER])),
        ("2e9", Some("\u{a0}"), json!([PROGRESS]), json!([])),
    ];
    for (lead, stored, notes, answers) in cases {
        let destination = DeploymentDestination::HostFakeToolLoop;
        let (scope, _, run_id) = queued_run(&store, lead, destination).await;
        let model = Scripted {
            responses: &[(PROGRESS, &[FINISH, FINISH])],
            requests: Mutex::new(0),
        };
        settle(&store, &admin, &scope, &run_id, &model)
            .await
            .unwrap();
        if let Some(answer) = stored {
            admin
                .execute(
                    "UPDATE storyos.tool_calls
                        SET tool_spec_revision = 'storyos.tool.finish.v3',
                            arguments = jsonb_build_object('used_memory', '[]'::jsonb, 'answer',
                              CASE call_position WHEN 0 THEN $2 ELSE 'The second answer.' END)
                      WHERE run_id = $1::text::uuid",
                    &[&run_id, &answer],
                )
                .await
                .unwrap();
        }
        let results: Vec<Value> = (answers.as_array().unwrap().iter())
            .map(|answer| json!(["answer", answer]))
            .collect();

        assert_eq!(
            shown(&store, &admin, &scope, &run_id).await,
            [
                json!("Completed"),
                notes,
                json!(results),
                answers,
                json!([counted(0), counted(0)]),
            ],
            "{lead}"
        );
    }
}

/// An earlier turn with no answer text has the summary of its last accepted suggestion or research
/// result, and an answer text comes first (#2762). Each case is the first turn of its Conversation.
/// The next request and a branch, which the same text permits (ADR 0140), send it. The trace names
/// each accepted result.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_earlier_turn_with_no_answer_text_has_the_summary_of_its_last_accepted_result() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let blocks = ["林舟来了。", "江上没有人。"];
    let (scope, chapter, ..) = project(&store, &admin, "019", 0x01c0, &blocks).await;
    // The model of each case, its leads, the kind and the text of its turn, and the trace.
    type Case = (
        &'static [Response],
        [&'static str; 3],
        [&'static str; 2],
        Value,
    );
    let cases: [Case; 4] = [
        (
            &[("", &[REPLACE, FINISH])],
            ["01d", "01e", "060"],
            ["answer", "林舟 becomes 林晚."],
            json!(["Recorded", ["replacement"]]),
        ),
        (
            &[(ANSWER, &[REPLACE, FINISH])],
            ["01f", "020", "065"],
            ["answer", ANSWER],
            json!(["Recorded", ["replacement"]]),
        ),
        (
            &[("", &[EDIT, FINISH])],
            ["02f", "039", "066"],
            ["answer", "Shorter."],
            json!(["Recorded", ["proposal"]]),
        ),
        // The page shows the suggestion, so a branch starts there too.
        (
            &[("", &[EDIT_WITH_NO_SUMMARY, FINISH])],
            ["089", "09b", "09c"],
            ["answer", ""],
            json!(["Recorded", ["proposal"]]),
        ),
    ];
    for (responses, [lead, next, branch], turn, trace) in cases {
        let run_id = Admission::default()
            .admit(&store, &scope, &chapter, lead)
            .await;
        let model = Scripted {
            responses,
            requests: Mutex::new(0),
        };
        settle(&store, &admin, &scope, &run_id, &model)
            .await
            .unwrap();
        let place = (&scope, chapter.as_str());
        let sent = turns_of_later_requests(&store, &admin, place, lead, &run_id, [next, branch]);
        assert_eq!(
            (sent.await, traced(&store, &scope, &run_id).await),
            ([json!(turn), json!(turn)], trace)
        );
    }

    let project = research_project("04b").await;
    let (scope, chapter) = (&project.scope, project.chapter_id.as_str());
    let arguments = r#"{"summary":"The tides of 1890.","claims":[{"text":"High water came at 10.42.","citations":["$SOURCE"]}]}"#;
    // `propose` also makes a suggestion after the research result.
    for (variant, [lead, next, branch], summary, kinds) in [
        (
            "quiet",
            ["04c", "04d", "067"],
            "The tides of 1890.",
            json!(["research_artifact"]),
        ),
        (
            "propose",
            ["04e", "04f", "06a"],
            "Kept the narrator voice.",
            json!(["proposal", "research_artifact"]),
        ),
    ] {
        let script = format!("SCRIPT:submit_research {variant} web_search {arguments}");
        let run_id = project.settle(lead, &script, SEARCH_TEXT).await;
        // The fake writes an answer beside the suggestion. This Run has none.
        admin
            .execute(
                "UPDATE storyos.tool_calls SET work_note = NULL WHERE run_id = $1::text::uuid",
                &[&run_id],
            )
            .await
            .unwrap();
        let place = (scope, chapter);
        let sent = turns_of_later_requests(&store, &admin, place, lead, &run_id, [next, branch]);
        let turn = json!(["answer", summary]);
        assert_eq!(
            (sent.await, traced(&store, scope, &run_id).await),
            ([turn.clone(), turn], json!(["Recorded", kinds]))
        );
    }
}

/// The last message of the turn `run_id` in the first request of two later Runs with no prior
/// response reference: the next Run of its Conversation, which is the one of `lead`, and the first
/// Run of a branch after it.
async fn turns_of_later_requests(
    store: &PostgresProjectReader,
    admin: &Client,
    (scope, chapter_id): (&ProjectScope, &str),
    lead: &str,
    run_id: &str,
    [next, branch]: [&str; 2],
) -> [Value; 2] {
    let after = RunPlace::After {
        run_id: run_id.to_owned(),
    };
    let mut turns = [Value::Null, Value::Null];
    for (turn, (prefix, conversation, place)) in turns.iter_mut().zip([
        (next, conversation_of(lead), RunPlace::AfterNewest),
        (branch, ConversationSelection::New, after),
    ]) {
        let later = Admission {
            message: "Submit the complete current request. Repeat the first sentence.",
            conversation,
            place,
            ..Default::default()
        }
        .admit(store, scope, chapter_id, prefix)
        .await;
        complete(store, admin, scope, &later).await;
        *turn = json_of(
            admin,
            "SELECT ((payload #>> '{wire,serialized_payload}')::jsonb
                      #> '{earlier_turns,turns,0,-1}')::text
               FROM storyos.model_attempts WHERE run_id = $1::text::uuid",
            &[&later],
        )
        .await;
    }
    turns
}

/// The assessment and the result kinds of the trace of the Run.
async fn traced(store: &PostgresProjectReader, scope: &ProjectScope, run_id: &str) -> Value {
    let task = (store.agent_trace_summary(scope, run_id).await)
        .unwrap()
        .unwrap()
        .task;
    json!([format!("{:?}", task.assessment), task.result_kinds])
}
