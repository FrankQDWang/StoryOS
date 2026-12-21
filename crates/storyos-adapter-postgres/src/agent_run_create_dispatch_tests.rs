use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, CreateRequest, DestinationRequest,
    ModelProviderAdapter, ModelStreamSink, NoContractFaults, Observation, PreDispatchRefusal,
    PreparedRequest, ProjectScope, complete_agent_run, inspect_agent_run,
};
use storyos_core::{AgentRunStatus, ToolChoice};

use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::model_gateway::{Admission, assisted_chapter};
use crate::statement_cache::Client;

use crate::shared_tests::agent_run_retrieval::{adapter, destination, real_run};
use crate::shared_tests::agent_run_tool_exposure::{ADVISORY, finish_stream};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run};
use crate::shared_tests::research_source::calls_stream;

/// A native rejection of the Create, before any stream.
fn rejection(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Sends one Agent Plan AgentRun to a destination that answers with `reply`. Returns the status
/// and the decision that the author reads.
async fn rejected_run(prefix: &str, reply: String) -> (AgentRunStatus, AgentRunDecisionInspect) {
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![reply]).await;
    let (scope, run_id) = real_run(&store, &admin, prefix, &base).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    assert_eq!(
        served.await.unwrap(),
        vec!["POST /api/plan/v3/responses HTTP/1.1".to_owned()]
    );
    let run = inspect_agent_run(&store, &scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    (run.status, run.decision)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_destination_rejection_refuses_the_run_with_a_result_for_the_author() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    assert_eq!(
        rejected_run(
            "4d1",
            rejection(
                "400 Bad Request",
                r#"{"error":{"code":"InvalidParameter","message":"The parameter is invalid."}}"#,
            ),
        )
        .await,
        (
            AgentRunStatus::Refused,
            AgentRunDecisionInspect::ExecutionRefused {
                capability: "destination_refused".to_owned(),
            },
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_input_above_the_model_window_refuses_the_run_as_a_conversation_too_long() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    assert_eq!(
        rejected_run(
            "4d2",
            rejection(
                "400 Bad Request",
                r#"{"error":{"code":"InvalidParameter","message":"Total tokens of image and text exceed max message tokens. Request id: 0217","param":"","type":"BadRequest"}}"#,
            ),
        )
        .await,
        (
            AgentRunStatus::Refused,
            AgentRunDecisionInspect::ExecutionRefused {
                capability: "conversation_too_long".to_owned(),
            },
        )
    );
}

/// Sends one Agent Plan AgentRun whose responses are `replies`, which can name the target block
/// of the Run. Returns the settled Run status, each ToolCall with its RunStep, name, state, and
/// refusal, the count of the Proposals, and the final answer that the author reads.
async fn answered_run(prefix: &str, replies: impl FnOnce(&str) -> Vec<String>) -> Value {
    let (store, admin) = stores().await;
    let (scope, run_id) = real_run(&store, &admin, prefix, "http://127.0.0.1:9/api/plan/v3").await;
    let block: String = admin
        .query_one(
            "SELECT payload #>> '{operation_requirement,proposal_target_block_ids,0}'
               FROM storyos.operation_requirements
              WHERE run_id = $1::text::uuid AND decision_position = 0",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let (base, served) = destination(replies(&block)).await;
    admin
        .execute(
            "UPDATE storyos.processing_destination_identity_evidence_revisions
                SET endpoint = $2 WHERE project_id = $1::text::uuid AND endpoint IS NOT NULL",
            &[&scope.project_id.as_ref(), &base],
        )
        .await
        .unwrap();
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    served.await.unwrap();
    let mut facts = json_of(
        &admin,
        "SELECT jsonb_build_object(
                      'status', run.status,
                      'calls', (SELECT jsonb_agg(jsonb_build_array(call.decision_position,
                                  call.function_name, call.state, call.refusal)
                                  ORDER BY call.decision_position, call.call_position)
                                  FROM storyos.tool_calls AS call
                                 WHERE call.run_id = run.run_id),
                      'proposals', (SELECT count(*) FROM storyos.proposals AS proposal
                                     WHERE proposal.project_id = run.project_id))::text
               FROM storyos.agent_runs AS run
              WHERE run.run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    let run = inspect_agent_run(&store, &scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    facts["answer"] = match run.decision {
        AgentRunDecisionInspect::Advisory { text, .. } => json!(text),
        decision => json!(format!("{decision:?}")),
    };
    facts
}

/// PostgreSQL refuses U+0000 in `text` and `jsonb`. A `finish` call whose answer has it is
/// refused as malformed, so it does not count, and a `finish` call beside a refused
/// `propose_edit` call with it does not count (ADR 0111). The model reads the refusal, and its
/// next `finish` call ends the Run with its answer and with no Proposal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_final_answer_or_a_candidate_text_with_u0000_is_refused_and_the_next_finish_counts() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let advisory = answered_run("4d3", |_| {
        vec![
            calls_stream(
                "resp_4d3",
                &[(
                    "call_finish",
                    "finish",
                    r#"{"answer":"Keep\u0000it.","used_memory":[]}"#,
                )],
            ),
            finish_stream("resp_4d3_2"),
        ]
    })
    .await;
    // The arguments are JSON text, so the candidate text holds U+0000 through an escape.
    let prose = answered_run("4d4", |block| {
        let arguments = format!(
            r#"{{"summary":"Shorter.","changes":[{{"block_id":"{block}","candidate_text":"Rain\u0000hit.","explanation":"Shorter."}}]}}"#
        );
        vec![
            calls_stream(
                "resp_4d4",
                &[
                    ("call_propose", "propose_edit", &arguments),
                    ("call_finish", "finish", r#"{"answer":"Done.","used_memory":[]}"#),
                ],
            ),
            finish_stream("resp_4d4_2"),
        ]
    })
    .await;

    let finish =
        |position: u64, state: &str, refusal: Value| json!([position, "finish", state, refusal]);
    assert_eq!(
        (advisory, prose),
        (
            json!({"status": "completed", "proposals": 0, "answer": ADVISORY, "calls": [
                finish(0, "refused", json!("intake_malformed")),
                finish(1, "settled", Value::Null),
            ]}),
            json!({"status": "completed", "proposals": 0, "answer": ADVISORY, "calls": [
                [0, "propose_edit", "refused", "nul_character"],
                finish(0, "settled", Value::Null),
                finish(1, "settled", Value::Null),
            ]}),
        )
    );
}

/// The fake destination, sent each Create with `tool_choice: "none"`. Before the last RunStep the
/// fake rejects such a request of `SCRIPT:always_blank` with no condition.
struct NoToolChoice;

impl ModelProviderAdapter for NoToolChoice {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let request = match request {
            DestinationRequest::Create(create) => DestinationRequest::Create(CreateRequest {
                tool_choice: ToolChoice::None,
                ..create.clone()
            }),
            DestinationRequest::Retrieve(_) | DestinationRequest::Abort(_) => request.clone(),
        };
        FakeDestination.prepare(&request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        FakeDestination.exchange(prepared, sink).await
    }
}

/// For each Model Attempt of the Project with a rejection or a produced binding, in the order of
/// its creation: its role, its stored rejection text, and the reference condition of its binding.
async fn rejections(admin: &Client, scope: &ProjectScope) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(attempt_role, payload->'rejection',
                      payload #> '{produced_binding,reference_condition}')
                      ORDER BY model_attempt_id)::text
           FROM storyos.model_attempts
          WHERE project_id = $1::text::uuid
            AND (payload ? 'rejection' OR payload ? 'produced_binding')",
        &[&scope.project_id.as_ref()],
    )
    .await
}

/// Completes a Run whose message ends with `script` on the fake destination, then a second Run in
/// its Conversation. Returns the rejections of the Project.
async fn continued_run(prefixes: [&str; 2], script: &str) -> Value {
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, prefixes[0]).await;
    let message = format!("Help with this passage. {script}");
    let first = Admission {
        message: &message,
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, prefixes[0])
    .await;
    complete(&store, &admin, &scope, &first).await;
    let next = Admission {
        message: "Help.",
        conversation: conversation_of(prefixes[0]),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, prefixes[1])
    .await;
    complete(&store, &admin, &scope, &next).await;
    rejections(&admin, &scope).await
}

/// The stored rejection text of each condition that the fake destination gives is the text that
/// the fake gave before the condition became a type, and a continuation condition confirms the
/// reference condition of the prior binding.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_rejection_condition_of_the_fake_stores_its_rejection_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let expired = continued_run(["4d6", "4d8"], "SCRIPT:reference-expires").await;
    let unusable = continued_run(["4da", "4db"], "SCRIPT:reference-unusable").await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "4dd").await;
    let refused = Admission {
        message: "SCRIPT:always_blank",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "4dd")
    .await;
    let claim = claim_run(&admin, scope.clone(), refused.clone()).await;
    complete_agent_run(
        &store,
        &NoToolChoice,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await
    .unwrap();
    let no_condition = rejections(&admin, &scope).await;

    // The expected texts are the texts that the code before the condition type stored.
    assert_eq!(
        (expired, unusable, no_condition),
        (
            json!([
                ["decision", null, "confirmed_expired"],
                ["rejected_create", "continuation_expired", null],
                ["decision", null, null],
            ]),
            json!([
                ["decision", null, "confirmed_unusable"],
                ["rejected_create", "continuation_unusable", null],
                ["decision", null, null],
            ]),
            json!([["decision", "unscripted_request", null]]),
        )
    );
}
