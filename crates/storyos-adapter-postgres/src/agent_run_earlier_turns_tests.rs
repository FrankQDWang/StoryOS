use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunReadSelection, DestinationRequest, ModelProviderAdapter, ModelStreamSink, Observation,
    PreDispatchRefusal, PreparedRequest, ProjectScope, RunPlace,
};
use storyos_core::{ADVISORY_TEXT, AgentRunStatus, ContextSourceClass, RESEARCH_TOOL_OFFER};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_retrieval::{
    broken_stream, complete_plan, input_text, plan, plan_run, stored,
};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, queued, settle, steering,
};
use crate::shared_tests::agent_run_tool_exposure::{answer_stream, finish_stream};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::research_source::calls_stream;
use crate::shared_tests::set_current_chapter_authority::open_session_request;

pub(super) const FULL: &str = "Submit the complete current request. Repeat the first sentence.";

/// For each decision request and each rejected create of the Run in the order of its creation: its
/// role, its position, whether it sent a prior response reference, and the earlier turns that it
/// sent.
pub(crate) async fn sent(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(attempt_role, decision_position,
                      wire ? 'previous_response_reference', wire->'earlier_turns')
                      ORDER BY model_attempt_id)::text
               FROM storyos.model_attempts,
                    LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire)
              WHERE run_id = $1::text::uuid AND attempt_role IN ('decision', 'rejected_create')",
        &[&run_id],
    )
    .await
}

/// For each decision request of the Run on the Agent Plan route in the order of its creation: the
/// prior response that it names, and the call of each function output that it sends.
async fn continued(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(wire->'previous_response_id',
                      (SELECT jsonb_agg(item->'call_id') FROM jsonb_array_elements(wire->'input')
                           AS item
                        WHERE item->>'type' = 'function_call_output'))
                      ORDER BY model_attempt_id), '[]')::text
               FROM storyos.model_attempts,
                    LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire)
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'",
        &[&run_id],
    )
    .await
}

/// For each decision Context Assembly of the Run in RunStep order: its position and the Run and
/// the kind of each earlier-turn source that its Operation Requirement records.
async fn recorded(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(decision_position,
                      (SELECT jsonb_agg(jsonb_build_array(source->>'run_id',
                                                          source->>'message_kind'))
                         FROM jsonb_array_elements(
                                payload #> '{operation_requirement,earlier_turns,sources}')
                              AS source))
                      ORDER BY decision_position)::text
               FROM storyos.context_assembly_manifests
              WHERE run_id = $1::text::uuid AND manifest_role = 'decision'",
        &[&run_id],
    )
    .await
}

/// The current input digest of the decision request of RunStep 0 of the Run.
async fn input_digest(admin: &Client, run_id: &str) -> String {
    let row = admin
        .query_one(
            "SELECT payload #>> '{wire,current_input_digest}' FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                AND decision_position = 0",
            &[&run_id],
        )
        .await
        .unwrap();
    row.get(0)
}

/// The earlier turns of the fake wire: each turn as its messages of kind and text.
pub(crate) fn turns(turns: &[&[(&str, &str)]]) -> Value {
    json!({"older_turns_left_out": false, "turns": turns})
}

/// Admits and completes one Run with `message` in the Conversation of the Project of `first`.
pub(crate) async fn next_run(
    store: &PostgresProjectReader,
    admin: &Client,
    (scope, chapter_id): (&ProjectScope, &str),
    first: &str,
    message: &str,
    prefix: &str,
) -> String {
    let run_id = Admission {
        message,
        conversation: conversation_of(first),
        ..Default::default()
    }
    .admit(store, scope, chapter_id, prefix)
    .await;
    complete(store, admin, scope, &run_id).await;
    run_id
}

/// A destination that refuses each request before the dispatch, so the Run refuses.
pub(super) struct Refusing;

impl ModelProviderAdapter for Refusing {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        _request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        Err(PreDispatchRefusal::UnsupportedRequest)
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        FakeDestination.exchange(prepared, sink).await
    }
}

pub(super) async fn status(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
) -> AgentRunStatus {
    (store.read_agent_run(scope, run_id, &AgentRunReadSelection::Current))
        .await
        .unwrap()
        .unwrap()
        .status
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_full_input_with_no_prior_response_sends_the_earlier_turn_in_exact_words() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The first Run reads a steering input at RunStep 1 and completes with a final answer.
    let (scope, chapter_id, first) = queued(&store, "481").await;
    let input = steering(&store, &scope, 0x1430, &first, "Keep the voice.", None).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Steer(vec![input]),
    );
    settle(&store, &admin, &scope, &first, &author)
        .await
        .unwrap();
    let second = next_run(&store, &admin, (&scope, &chapter_id), "481", FULL, "482").await;
    // The same message in a new Conversation has the same current input and no earlier turn.
    let alone = Admission {
        message: FULL,
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "48a")
    .await;
    complete(&store, &admin, &scope, &alone).await;
    let read = store
        .read_agent_run(&scope, &second, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let earlier = turns(&[&[
        ("author", "Help with this passage."),
        ("author", "Keep the voice."),
        ("answer", ADVISORY_TEXT),
    ]]);
    let answer = (read.context.record.selected.iter())
        .filter(|item| item.source_class == ContextSourceClass::EarlierAnswer)
        .map(|item| item.content.clone())
        .collect::<Vec<_>>();

    assert_eq!(
        (
            read.status,
            answer,
            sent(&admin, &second).await,
            sent(&admin, &alone).await[0][3].clone(),
            input_digest(&admin, &second).await == input_digest(&admin, &alone).await,
        ),
        (
            AgentRunStatus::Completed,
            vec![ADVISORY_TEXT.to_owned()],
            // The mapping `Full` sends the full input with no prior response reference, so the
            // request sends the earlier turn.
            json!([["decision", 0, false, &earlier]]),
            Value::Null,
            // The current input digest does not count the earlier turns.
            true,
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_refused_and_a_cancelled_run_are_earlier_turns_and_a_continuing_request_sends_none() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "483").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let refused = Admission {
        message: "Name the inn.",
        conversation: conversation_of("483"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "484")
    .await;
    settle(&store, &admin, &scope, &refused, &Refusing)
        .await
        .unwrap();
    let cancelled = Admission {
        message: "Name the gull.",
        conversation: conversation_of("483"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "485")
    .await;
    let cancel = cancellation(&store, &scope, 0x48d0, &cancelled).await;
    store
        .cancel_agent_run(&cancel.envelope, &cancel.input)
        .await
        .unwrap();
    let ordinary = next_run(&store, &admin, project, "483", "Make Mara older.", "486").await;
    let continuing = next_run(&store, &admin, project, "483", "Name the dog.", "487").await;
    let earlier = turns(&[
        &[("author", "Name the inn."), ("no_answer", "not_received")],
        &[("author", "Name the gull."), ("no_answer", "stopped")],
    ]);
    let sources = json!([
        [first, "author"],
        [first, "answer"],
        [refused, "author"],
        [cancelled, "author"]
    ]);

    assert_eq!(
        (
            [
                status(&store, &scope, &refused).await,
                status(&store, &scope, &cancelled).await,
            ],
            sent(&admin, &ordinary).await,
            recorded(&admin, &ordinary).await,
            sent(&admin, &continuing).await,
        ),
        (
            [AgentRunStatus::Refused, AgentRunStatus::Cancelled],
            // The response of the first Run does not have the two turns after it.
            json!([["decision", 0, true, earlier]]),
            json!([[0, &sources]]),
            // The response of the Run directly before it has each earlier turn.
            json!([["decision", 0, true, null]]),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_new_transport_and_a_rebuilt_full_input_send_the_earlier_turns() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The destination loses the responses of the first Run, so the next Run rebuilds a full
    // input after the rejection of its incremental request.
    let lost = "Help with this passage. SCRIPT:reference-unusable";
    let (scope, chapter_id, first) = queued(&store, "488").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    next_run(&store, &admin, project, "488", lost, "489").await;
    let after_loss = next_run(&store, &admin, project, "488", "Make Mara older.", "48b").await;
    // The deployment starts to offer the research destination, so the Tool Exposure changes.
    let exposed = Admission {
        message: "Check the tide tables of 1890.",
        conversation: conversation_of("488"),
        research: Some(&RESEARCH_TOOL_OFFER),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "48c")
    .await;
    complete(&store, &admin, &scope, &exposed).await;
    let earlier = |count: usize| {
        let messages: [&[(&str, &str)]; 3] = [
            &[
                ("author", "Help with this passage."),
                ("answer", ADVISORY_TEXT),
            ],
            &[("author", lost), ("answer", ADVISORY_TEXT)],
            &[("author", "Make Mara older."), ("answer", ADVISORY_TEXT)],
        ];
        turns(&messages[..count])
    };

    assert_eq!(
        (
            sent(&admin, &after_loss).await,
            sent(&admin, &exposed).await
        ),
        (
            // The incremental request is rejected with `continuation_unusable`, and the full
            // input that follows it sends the earlier turns.
            json!([
                ["rejected_create", 0, true, null],
                ["decision", 0, false, earlier(2)]
            ]),
            // The changed Tool Exposure sends a new transport with the earlier turns.
            json!([["decision", 0, false, earlier(3)]]),
        )
    );
}

/// Admits a Run with `message` on the Agent Plan route in the Conversation of `first`, makes the
/// last selected item of its record `count` tokens long, and completes the Run. The window after
/// the output bound is 1,048,576 - 32,768 = 1,015,808 tokens. Returns the Run, and its status, its
/// refusal, and the count of its Model Attempts.
async fn long_plan_run(
    store: &PostgresProjectReader,
    admin: &Client,
    (scope, chapter_id): (&ProjectScope, &str),
    (first, message, prefix, place): (&str, &str, &str, RunPlace),
    count: &str,
) -> (String, Value) {
    let run_id = Admission {
        destination: plan(),
        message,
        conversation: conversation_of(first),
        place,
        ..Default::default()
    }
    .admit(store, scope, chapter_id, prefix)
    .await;
    let others = "(SELECT sum((item->>'token_count')::bigint)
                     FROM jsonb_array_elements(payload->'selected') WITH ORDINALITY AS i(item, n)
                    WHERE n < jsonb_array_length(payload->'selected'))";
    admin
        .execute(
            &format!(
                "UPDATE storyos.context_assembly_manifests
                    SET payload = jsonb_set(payload, '{{selected,-1,token_count}}',
                                            to_jsonb({})::jsonb)
                  WHERE run_id = $1::text::uuid AND manifest_role = 'decision'",
                count.replace("OTHERS", others)
            ),
            &[&run_id],
        )
        .await
        .unwrap();
    complete_plan(store, admin, scope, &run_id).await;
    let outcome = json_of(
        admin,
        "SELECT jsonb_build_array(status, settlement->>'capability',
                (SELECT count(*) FROM storyos.model_attempts AS attempt
                  WHERE attempt.run_id = run.run_id))::text
           FROM storyos.agent_runs AS run WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    (run_id, outcome)
}

/// ADR 0056 and ADR 0102: the expected input of a full input with no prior response
/// counts the earlier turns and the declared target texts. The selected items are one token below
/// the window, so only the text of the target block crosses it, and the Run refuses before the
/// dispatch.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_full_input_with_the_earlier_turns_above_the_window_refuses_before_the_dispatch() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![finish_stream("resp_e1")];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "48e", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let request = open_session_request(&store, &scope, "49e0").await;
    let session = store.create_editor_session(&request).await.unwrap();
    apply_named_edit(
        &store,
        &scope,
        NamedEdit {
            editor_session_id: request.editor_session_id.as_ref(),
            chapter_id: &chapter_id,
            expected_revision_id: &session.base_snapshot.authoritative_revision_id,
            suffix: "49e1",
            local_intent_sequence: 1,
            text: "The rain did not stop.",
            proposal_target: None,
        },
    )
    .await;
    let project = (&scope, chapter_id.as_str());
    let refused = long_plan_run(
        &store,
        &admin,
        project,
        ("48e", FULL, "48f", RunPlace::AfterNewest),
        "1015807 - OTHERS",
    );

    assert_eq!(
        (refused.await.1, served.await.unwrap().len()),
        (json!(["refused", "conversation_too_long", 0]), 1)
    );
}

/// ADR 0088 and ADR 0102: the successor Model Attempt of an unknown continuation request holds
/// the `finish` call of a completed Run. The next Run continues from the response of the
/// successor, and a later full input sends that final answer as an earlier turn. The answer is in
/// the request of each way one time: in the named response, or in the earlier turns (ADR 0174).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_final_answer_on_a_successor_attempt_is_an_earlier_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The Host refuses the call of the first response, so the Run continues. The stream of the
    // continuation breaks, and its successor holds the `finish` call.
    let replies = vec![
        calls_stream("resp_491", &[("call_notes", "look_up_notes", "{}")]),
        broken_stream("resp_491c"),
        stored("resp_491c", "in_progress"),
        answer_stream("resp_491s", "Mara is forty."),
        stored("resp_491c", "completed"),
        finish_stream("resp_492"),
        finish_stream("resp_495"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "491", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let mut runs = Vec::new();
    for (message, prefix) in [("Make Mara older.", "492"), (FULL, "495")] {
        let run_id = Admission {
            destination: plan(),
            message,
            conversation: conversation_of("491"),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, prefix)
        .await;
        complete_plan(&store, &admin, &scope, &run_id).await;
        runs.push(run_id);
    }
    let [second, full] = <[String; 2]>::try_from(runs).unwrap();
    let earlier = json!([
        [&first, "author"],
        [&first, "answer"],
        [&second, "author"],
        [&second, "answer"]
    ]);
    let turns_text = "[turn 1]\nAuthor:\nHelp with this passage.\n\nAssistant:\nMara is forty.\n\n\
                      [turn 2]\nAuthor:\nMake Mara older.\n\nAssistant:\nKeep it.";

    let sent_answers = async |admin: &Client, run_id: &str| {
        let sent = "SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts
                     WHERE run_id = $1::text::uuid AND attempt_role = 'decision'";
        let row = admin.query_one(sent, &[&run_id]).await.unwrap();
        row.get::<_, String>(/*idx*/ 0)
            .matches("Mara is forty.")
            .count()
    };
    let settled = "SELECT jsonb_agg(jsonb_build_array(status, settlement->>'capability')
                                    ORDER BY run_id)::text
                     FROM storyos.agent_runs WHERE run_id IN ($1::text::uuid, $2::text::uuid)";
    assert_eq!(
        json_of(&admin, settled, &[&second, &full]).await,
        json!([["completed", null], ["completed", null]])
    );
    assert_eq!(
        (
            continued(&admin, &second).await,
            continued(&admin, &full).await,
            recorded(&admin, &full).await,
            input_text(&admin, &full).await.contains(turns_text),
            [
                sent_answers(&admin, &second).await,
                sent_answers(&admin, &full).await,
            ],
        ),
        (
            // The request names the response of the successor and gives its `finish` call the
            // output of an earlier Run (ADR 0111).
            json!([["resp_491s", ["call_finish_resp_491s"]]]),
            // The full input names no prior response, so it sends the earlier turns.
            json!([[null, null]]),
            json!([[0, &earlier]]),
            // The first turn has the answer of the successor.
            true,
            [0, 1],
        )
    );
    assert_eq!(served.await.unwrap().len(), 7);
}

/// ADR 0102: a prior binding with no response reference sends the full input, so the
/// earlier turns count, and the Run refuses before the dispatch above the window. A new version of
/// that Run gets the same refusal, so its turn has no 重新生成 (#2656).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_prior_binding_with_no_reference_sends_a_full_input_that_must_fit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![finish_stream("resp_493")];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "493", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    admin
        .execute(
            "UPDATE storyos.model_attempts SET payload = payload - 'response_reference'
              WHERE run_id = $1::text::uuid",
            &[&first],
        )
        .await
        .unwrap();
    let project = (&scope, chapter_id.as_str());
    let message = "Make Mara older.";
    let run = |prefix, place| {
        let turn = ("493", message, prefix, place);
        long_plan_run(&store, &admin, project, turn, "1015808")
    };
    let (run_id, refused) = run("494", RunPlace::AfterNewest).await;
    let (_, version) = run("4a7", RunPlace::VersionOf { run_id }).await;

    let expected = json!(["refused", "conversation_too_long", 0]);
    assert_eq!(
        (refused, version, served.await.unwrap().len()),
        (expected.clone(), expected, 1)
    );
}
