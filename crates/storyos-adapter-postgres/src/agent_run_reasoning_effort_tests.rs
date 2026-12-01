//! ADR 0110 section 1: the AgentRun record holds the Reasoning Effort of the Run, and each model
//! request of the Run sends it. The fake destination records the field in the Wire Payload
//! Projection of each Model Attempt as the real route sends it. The test prefixes have the lead
//! `16`.

use serde_json::{Value, json};
use storyos_adapter_fake_destination::{FakeDestination, START_SUBRUN_SCRIPT};
use storyos_application::CompleteAgentRunError;
use storyos_core::{ACTIVE_COMPACTION_REQUEST_PREFIX, DeploymentDestination, ReasoningEffort};

use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, SteeringAnswer, queued, settle, steering,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, assisted_chapter, queued_run_offering};
use crate::statement_cache::Client;

/// The recorded Reasoning Effort of the Run, and for each Model Attempt of the Run in the order
/// of its creation: its role, its RunStep, the `tool_choice` of its request, and the effort that
/// its request sent.
pub(super) async fn sent_efforts(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(run.reasoning_effort,
                  (SELECT jsonb_agg(jsonb_build_array(attempt.attempt_role,
                            attempt.decision_position, wire ->> 'tool_choice',
                            wire #>> '{reasoning,effort}') ORDER BY attempt.model_attempt_id)
                     FROM storyos.model_attempts AS attempt,
                          LATERAL (SELECT (attempt.payload #>> '{wire,serialized_payload}')::jsonb)
                            AS w(wire)
                    WHERE attempt.run_id = run.run_id))::text
           FROM storyos.agent_runs AS run
          WHERE run.run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// The decision request `[role, step, tool_choice, effort]` of each RunStep of `steps`.
fn decisions(steps: &[(i64, &str)], effort: &str) -> Vec<Value> {
    steps
        .iter()
        .map(|(step, tool_choice)| json!(["decision", step, tool_choice, effort]))
        .collect()
}

/// A Run with the effort `low` sends `low` in each request, also in the closing request after
/// `finish`. A steering input before the third request does not change the effort of the Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_sends_its_effort_in_each_request_and_a_steering_input_does_not_change_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "160").await;
    let run_id = Admission {
        message: "Revise these passages in the narrator voice. SCRIPT:propose_text_before_finish",
        reasoning_effort: Some(ReasoningEffort::Low),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "160")
    .await;
    let input = steering(&store, &scope, 0x160f, &run_id, "Keep the voice.", None).await;
    let author = AuthorAt::new(
        &store,
        Moment::BeforeRequest(3),
        AuthorAction::Steer(vec![input]),
    );
    settle(&store, &admin, &scope, &run_id, &author)
        .await
        .unwrap();
    let steered = json_of(
        &admin,
        "SELECT jsonb_agg(decision_position ORDER BY decision_position)::text
           FROM storyos.model_attempts
          WHERE run_id = $1::text::uuid
            AND (payload #>> '{wire,serialized_payload}')::jsonb ->> 'author_message'
                LIKE '%Keep the voice.%'",
        &[&run_id],
    )
    .await;

    // The steering input stops the prepared request of RunStep 2 before its dispatch, so RunStep
    // 2 has no Model Attempt. RunStep 3 reads the input. The request of RunStep 4 is the closing
    // request, with no Tool choice.
    assert_eq!(
        (
            author.answers.into_inner().unwrap(),
            steered,
            sent_efforts(&admin, &run_id).await,
        ),
        (
            vec![SteeringAnswer::Retained],
            json!([3]),
            json!([
                "low",
                decisions(
                    &[
                        (0, "required"),
                        (1, "required"),
                        (3, "required"),
                        (4, "none"),
                    ],
                    "low"
                )
            ]),
        )
    );
}

/// A Run that requests no effort records the default of its Registration, and each request
/// sends it. The Run before it in the Project has the effort `high`, and it changes nothing.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_with_no_requested_effort_sends_the_default_of_its_registration() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "161").await;
    let first = Admission {
        reasoning_effort: Some(ReasoningEffort::High),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "161")
    .await;
    complete(&store, &admin, &scope, &first).await;
    let run_id = Admission {
        conversation: conversation_of("161"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "162")
    .await;
    complete(&store, &admin, &scope, &run_id).await;

    assert_eq!(
        [
            sent_efforts(&admin, &first).await,
            sent_efforts(&admin, &run_id).await,
        ],
        [
            json!(["high", decisions(&[(0, "required"), (1, "none")], "high")]),
            json!([
                "medium",
                decisions(&[(0, "required"), (1, "none")], "medium")
            ]),
        ]
    );
}

/// ADR 0110 section 1: a Subrun has the effort of its parent Run, also when that is not the
/// default.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_subrun_sends_the_effort_of_its_parent() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "163").await;
    complete(&store, &admin, &scope, &first).await;
    let run_id = Admission {
        message: START_SUBRUN_SCRIPT,
        conversation: conversation_of("163"),
        reasoning_effort: Some(ReasoningEffort::Low),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "164")
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    let subrun: String = admin
        .query_one(
            "SELECT subrun_run_id::text FROM storyos.subrun_requests
              WHERE parent_run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);

    assert_eq!(
        [
            sent_efforts(&admin, &run_id).await,
            sent_efforts(&admin, &subrun).await,
        ],
        [
            json!([
                "low",
                decisions(&[(0, "required"), (1, "required"), (2, "none")], "low")
            ]),
            json!([
                "low",
                decisions(&[(0, "required"), (1, "required"), (2, "none")], "low")
            ]),
        ]
    );
}

/// ADR 0110 section 1: the summary request of a compaction sends the effort of its Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_summary_request_of_a_compaction_sends_the_effort_of_its_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) =
        queued_run_offering(&store, "165", DeploymentDestination::HostFakeToolLoop, None).await;
    complete(&store, &admin, &scope, &first).await;
    let message = format!("{ACTIVE_COMPACTION_REQUEST_PREFIX} Help with this passage.");
    let run_id = Admission {
        message: &message,
        conversation: conversation_of("165"),
        reasoning_effort: Some(ReasoningEffort::Low),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "166")
    .await;
    complete(&store, &admin, &scope, &run_id).await;

    // RunStep 0 has the prior response of the first Run, so it compacts first.
    assert_eq!(
        sent_efforts(&admin, &run_id).await,
        json!([
            "low",
            [
                ["compaction", 0, null, "low"],
                ["decision", 0, "required", "low"],
                ["decision", 1, "none", "low"],
            ]
        ])
    );
}

/// The request route refuses a stored Reasoning Effort that the build does not know, before a
/// dispatch: the Run gets no Model Attempt.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_route_refuses_a_stored_effort_that_the_build_does_not_know_before_a_dispatch() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "168").await;
    let run_id = Admission::default()
        .admit(&store, &scope, &chapter_id, "168")
        .await;
    admin
        .execute(
            "UPDATE storyos.agent_runs SET reasoning_effort = 'max' WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let refused = match settle(&store, &admin, &scope, &run_id, &FakeDestination).await {
        Err(CompleteAgentRunError::Unavailable(error)) => error.to_string(),
        other => panic!("{other:?}"),
    };

    assert_eq!(
        (refused.as_str(), sent_efforts(&admin, &run_id).await),
        (
            "The Reasoning Effort of the Run is damaged",
            json!(["max", null])
        )
    );
}
