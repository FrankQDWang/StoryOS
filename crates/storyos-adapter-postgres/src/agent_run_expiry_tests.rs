//! The check before the dispatch of the next Run of a Conversation, after the successor Model
//! Attempt of an unknown create (ADR 0088).

use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_volcengine_responses::AgentPlanExchange;
use storyos_application::{
    DestinationRequest, ModelProviderAdapter, ModelStreamSink, NoContractFaults, Observation,
    PreDispatchRefusal, PreparedRequest, ProjectScope, RunPlace, complete_agent_run,
};
use storyos_core::ModelAdapter;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_compaction_summary::{SPACE_TEXT, streamed};
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::agent_run_retrieval::{
    adapter, broken_stream, complete_plan, input_text, plan, plan_run, stored,
};
use crate::shared_tests::agent_run_steering::Creates;
use crate::shared_tests::agent_run_tool_exposure::{finish_stream, sse};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::shared_tests::research_source::{calls_stream, calls_stream_in};

/// The status and the refusal of the Run, the role of each Model Attempt of the Run in the order of
/// its creation and whether it has a continuation binding, and the prior response that each
/// decision request names.
async fn outcome(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(status, settlement->>'capability',
                (SELECT COALESCE(jsonb_agg(jsonb_build_array(attempt.attempt_role,
                                             attempt.continuation_binding_id IS NOT NULL)
                                           ORDER BY attempt.model_attempt_id), '[]')
                   FROM storyos.model_attempts AS attempt WHERE attempt.run_id = run.run_id),
                (SELECT COALESCE(jsonb_agg((attempt.payload #>> '{wire,serialized_payload}')::jsonb
                                             ->'previous_response_id'
                                           ORDER BY attempt.model_attempt_id), '[]')
                   FROM storyos.model_attempts AS attempt
                  WHERE attempt.run_id = run.run_id AND attempt.attempt_role = 'decision'))::text
           FROM storyos.agent_runs AS run WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// Admits a Run in the Conversation of `first` on the Agent Plan route.
async fn next_run(
    store: &PostgresProjectReader,
    project: (&ProjectScope, &str),
    first: &str,
    prefix: &str,
) -> String {
    message_run(store, project, (first, "Make Mara older."), prefix).await
}

/// Admits a Run with `message` in the Conversation of `first` on the Agent Plan route.
async fn message_run(
    store: &PostgresProjectReader,
    (scope, chapter_id): (&ProjectScope, &str),
    (first, message): (&str, &str),
    prefix: &str,
) -> String {
    Admission {
        destination: plan(),
        message,
        conversation: conversation_of(first),
        ..Default::default()
    }
    .admit(store, scope, chapter_id, prefix)
    .await
}

/// Whether the request of the Run sends the first turn with the fact that it has no answer.
async fn sends_unanswered(admin: &Client, run_id: &str) -> bool {
    input_text(admin, run_id).await.contains(
        "[turn 1]\nAuthor:\nHelp with this passage.\n\nStoryOS:\nStoryOS received no answer from you \
         for this turn.",
    )
}

/// The answer of the route to a request that it rejects.
fn bad_request() -> String {
    let body = r#"{"error":{"code":"InvalidParameter","message":"The request is not valid."}}"#;
    format!(
        "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
         connection: close\r\n\r\n{body}",
        body.len()
    )
}

/// The Agent Plan adapter, which refuses the Create request `refused` (counted from 1) before
/// its dispatch.
struct RefuseCreate {
    refused: usize,
    creates: Creates,
}

impl ModelProviderAdapter for RefuseCreate {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = AgentPlanExchange;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<AgentPlanExchange>, PreDispatchRefusal> {
        if self.creates.count(request) == Some(self.refused) {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        adapter().prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: AgentPlanExchange,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        adapter().exchange(prepared, sink).await
    }
}

/// Each of two Runs loses the create of its first request, and its successor holds the `finish`
/// call. Each next Run continues from the response of the successor of the Run before it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_next_run_continues_from_the_successor_that_completed_the_run_before_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![
        broken_stream("resp_496"),
        stored("resp_496", "in_progress"),
        finish_stream("resp_496s"),
        stored("resp_496", "completed"),
        broken_stream("resp_497"),
        stored("resp_497", "in_progress"),
        finish_stream("resp_497s"),
        stored("resp_497", "completed"),
        finish_stream("resp_498"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "496", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let second = next_run(&store, project, "496", "497").await;
    complete_plan(&store, &admin, &scope, &second).await;
    let third = next_run(&store, project, "496", "498").await;
    complete_plan(&store, &admin, &scope, &third).await;

    assert_eq!(
        (
            outcome(&admin, &second).await,
            outcome(&admin, &third).await
        ),
        (
            // The lost create, its retrieval, its successor, and the late retrieval.
            json!([
                "completed",
                null,
                [
                    ["decision", false],
                    ["retrieval", false],
                    ["successor", true],
                    ["late_retrieval", false]
                ],
                ["resp_496s"]
            ]),
            json!(["completed", null, [["decision", true]], ["resp_497s"]]),
        )
    );
    assert_eq!(served.await.unwrap().len(), 9);
}

/// The successor of a completed Run gives no complete response, so the latest response of the
/// Conversation stays unknown. The next Run and a new version of it name no prior response, and
/// each one sends the earlier turn with the fact that it has no answer (#2656).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_with_no_complete_response_gives_the_next_run_the_full_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![
        broken_stream("resp_499"),
        stored("resp_499", "in_progress"),
        bad_request(),
        stored("resp_499", "in_progress"),
        finish_stream("resp_49a"),
        finish_stream("resp_4a3"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "499", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let second = next_run(&store, (&scope, &chapter_id), "499", "49a").await;
    complete_plan(&store, &admin, &scope, &second).await;
    let version = Admission {
        destination: plan(),
        message: "Make Mara older.",
        conversation: conversation_of("499"),
        place: RunPlace::VersionOf {
            run_id: second.clone(),
        },
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "4a3")
    .await;
    complete_plan(&store, &admin, &scope, &version).await;

    assert_eq!(
        (
            outcome(&admin, &first).await,
            outcome(&admin, &second).await,
            outcome(&admin, &version).await,
            [
                sends_unanswered(&admin, &second).await,
                sends_unanswered(&admin, &version).await
            ],
        ),
        (
            json!([
                "completed",
                null,
                [
                    ["decision", false],
                    ["retrieval", false],
                    ["successor", false],
                    ["late_retrieval", false]
                ],
                [null]
            ]),
            json!(["completed", null, [["decision", true]], [null]]),
            json!(["completed", null, [["decision", true]], [null]]),
            [true, true],
        )
    );
    assert_eq!(served.await.unwrap().len(), 6);
}

/// The successor gives a complete function request, and the Run refuses before the request of
/// its next RunStep. The Run did not complete, so the next Run names no prior response.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_of_a_run_that_did_not_complete_gives_the_next_run_the_full_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![
        broken_stream("resp_49b"),
        stored("resp_49b", "in_progress"),
        calls_stream("resp_49bs", &[("call_notes", "look_up_notes", "{}")]),
        stored("resp_49b", "in_progress"),
        finish_stream("resp_49c"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "49b", replies).await;
    let claim = claim_run(&admin, scope.clone(), first.clone()).await;
    let refusing = RefuseCreate {
        refused: 3,
        creates: Creates::default(),
    };
    complete_agent_run(&store, &refusing, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let second = next_run(&store, (&scope, &chapter_id), "49b", "49c").await;
    complete_plan(&store, &admin, &scope, &second).await;

    assert_eq!(
        (
            outcome(&admin, &first).await,
            outcome(&admin, &second).await,
            sends_unanswered(&admin, &second).await,
        ),
        (
            json!([
                "refused",
                "destination_request_unsupported",
                [
                    ["decision", false],
                    ["retrieval", false],
                    ["successor", true],
                    ["late_retrieval", false]
                ],
                [null]
            ]),
            json!(["completed", null, [["decision", true]], [null]]),
            true,
        )
    );
    assert_eq!(served.await.unwrap().len(), 5);
}

/// The successor gives a response with no text and no function call at RunStep 0, so the Run
/// continues from it to RunStep 1. The response of RunStep 1 is cut, and the Run completes with no
/// binding for its last response. The successor did not settle the last response, so the next Run
/// names no prior response.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_before_the_last_run_step_gives_the_next_run_no_prior_response() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![
        broken_stream("resp_49d"),
        stored("resp_49d", "in_progress"),
        sse(&streamed("resp_49ds", SPACE_TEXT)),
        stored("resp_49d", "in_progress"),
        calls_stream_in("resp_49d1", None, &[], "incomplete"),
        finish_stream("resp_49f"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "49d", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let second = next_run(&store, (&scope, &chapter_id), "49d", "49f").await;
    complete_plan(&store, &admin, &scope, &second).await;

    assert_eq!(
        (
            outcome(&admin, &first).await,
            outcome(&admin, &second).await
        ),
        (
            json!([
                "completed",
                null,
                [
                    ["decision", false],
                    ["retrieval", false],
                    ["successor", true],
                    ["late_retrieval", false],
                    ["decision", false]
                ],
                // RunStep 1 continues from the successor in its own Run.
                [null, "resp_49ds"]
            ]),
            json!(["completed", null, [["decision", true]], [null]]),
        )
    );
    assert_eq!(served.await.unwrap().len(), 6);
}

/// ADR 0102, for each role: Run 1 completes with a bound last response, the only response of Run 2
/// is cut and Run 2 completes. Run 3 names no prior response and sends the earlier turns, with the
/// message of Run 2.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn after_a_cut_last_response_the_next_run_sends_the_full_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let cut = |reference| calls_stream_in(reference, None, &[], "incomplete");
    let cases = [
        (
            "decision",
            ["011", "012", "013"],
            "resp_011",
            vec![
                finish_stream("resp_011"),
                cut("resp_012"),
                finish_stream("resp_013"),
            ],
            json!([["decision", true]]),
        ),
        (
            "successor",
            ["014", "015", "016"],
            "resp_014s",
            vec![
                broken_stream("resp_014"),
                stored("resp_014", "in_progress"),
                finish_stream("resp_014s"),
                stored("resp_014", "completed"),
                cut("resp_015"),
                finish_stream("resp_016"),
            ],
            json!([
                ["decision", false],
                ["retrieval", false],
                ["successor", true],
                ["late_retrieval", false]
            ]),
        ),
    ];
    for (case, [first_prefix, second_prefix, third_prefix], last, replies, first_attempts) in cases
    {
        let count = replies.len();
        let (scope, chapter_id, first, served) =
            plan_run(&store, &admin, first_prefix, replies).await;
        complete_plan(&store, &admin, &scope, &first).await;
        let project = (&scope, chapter_id.as_str());
        let second = message_run(
            &store,
            project,
            (first_prefix, "Name the inn."),
            second_prefix,
        );
        let second = second.await;
        complete_plan(&store, &admin, &scope, &second).await;
        let third = next_run(&store, project, first_prefix, third_prefix).await;
        complete_plan(&store, &admin, &scope, &third).await;

        assert_eq!(
            (
                outcome(&admin, &first).await[2].clone(),
                outcome(&admin, &second).await,
                outcome(&admin, &third).await,
                input_text(&admin, &third)
                    .await
                    .contains("Author:\nName the inn."),
            ),
            (
                first_attempts,
                // Run 2 continues from the last response of Run 1, and its response is cut.
                json!(["completed", null, [["decision", false]], [last]]),
                json!(["completed", null, [["decision", true]], [null]]),
                true,
            ),
            "{case}"
        );
        assert_eq!(served.await.unwrap().len(), count, "{case}");
    }
}

/// ADR 0102: the response of RunStep 0 with no text is bound when RunStep 1 opens, and the response
/// of RunStep 1 is cut. The bound response of the earlier RunStep is not the last response, so the
/// next Run names no prior response and sends the earlier turn.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_bound_response_of_an_earlier_run_step_gives_the_next_run_no_prior_response() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![
        sse(&streamed("resp_017", SPACE_TEXT)),
        calls_stream_in("resp_0171", None, &[], "incomplete"),
        finish_stream("resp_018"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "017", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let second = next_run(&store, (&scope, &chapter_id), "017", "018").await;
    complete_plan(&store, &admin, &scope, &second).await;

    assert_eq!(
        (
            outcome(&admin, &first).await,
            outcome(&admin, &second).await,
            input_text(&admin, &second)
                .await
                .contains("Author:\nHelp with this passage."),
        ),
        (
            json!([
                "completed",
                null,
                [["decision", true], ["decision", false]],
                [null, "resp_017"]
            ]),
            json!(["completed", null, [["decision", true]], [null]]),
            true,
        )
    );
    assert_eq!(served.await.unwrap().len(), 3);
}

/// A complete response with one refusal item and no Tool call.
fn refusal_stream(reference: &str) -> String {
    let message = json!({"id": "msg_01", "type": "message", "role": "assistant",
        "status": "completed", "content": [{"type": "refusal", "refusal": "No."}]});
    sse(&[
        json!({"type": "response.created",
               "response": {"id": reference, "status": "in_progress", "output": []}}),
        json!({"type": "response.output_item.done", "output_index": 0, "item": message}),
        json!({"type": "response.completed", "response": {
            "id": reference, "status": "completed", "output": [message],
            "usage": {"input_tokens": 40, "output_tokens": 4}}}),
    ])
}

/// ADR 0088 and ADR 0102: the successor of the last response of a completed Run responded with no
/// binding, so the unknown create has its response. The next Run names no prior response and
/// sends the earlier turn. One successor gets a cut response at RunStep 0. The other gets a
/// response with only a refusal item at the last RunStep, after 23 RunSteps with no text.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_response_with_no_binding_gives_the_next_run_the_full_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let texts = |prefix: &str| {
        (0..23)
            .map(|step| sse(&streamed(&format!("resp_{prefix}_{step}"), SPACE_TEXT)))
            .collect::<Vec<_>>()
    };
    let cases = [
        (
            "cut",
            ["155", "156"],
            vec![],
            calls_stream_in("resp_155s", None, &[], "incomplete"),
        ),
        (
            "refusal",
            ["157", "158"],
            texts("157"),
            refusal_stream("resp_157s"),
        ),
    ];
    for (case, [first_prefix, next_prefix], mut replies, successor) in cases {
        let last = format!("resp_{first_prefix}");
        replies.extend([
            broken_stream(&last),
            stored(&last, "in_progress"),
            successor,
            stored(&last, "in_progress"),
            finish_stream(&format!("resp_{next_prefix}")),
        ]);
        let count = replies.len();
        let (scope, chapter_id, first, served) =
            plan_run(&store, &admin, first_prefix, replies).await;
        complete_plan(&store, &admin, &scope, &first).await;
        let next = next_run(&store, (&scope, &chapter_id), first_prefix, next_prefix).await;
        complete_plan(&store, &admin, &scope, &next).await;
        let first_outcome = outcome(&admin, &first).await;
        let first_attempts = first_outcome[2].as_array().unwrap();

        assert_eq!(
            (
                &first_outcome[0],
                &first_attempts[first_attempts.len() - 4..],
                outcome(&admin, &next).await,
                input_text(&admin, &next)
                    .await
                    .contains("Author:\nHelp with this passage."),
            ),
            (
                &json!("completed"),
                &[
                    json!(["decision", false]),
                    json!(["retrieval", false]),
                    json!(["successor", false]),
                    json!(["late_retrieval", false]),
                ][..],
                json!(["completed", null, [["decision", true]], [null]]),
                true,
            ),
            "{case}"
        );
        assert_eq!(served.await.unwrap().len(), count, "{case}");
    }
}
