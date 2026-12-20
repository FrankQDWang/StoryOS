//! The Attempt evidence is only in the read of one Model Attempt (ADR 0113). Test
//! prefixes `d2a` and `328`.

use storyos_application::{
    AgentRunEvidence, AgentRunReadSelection, AgentRunReadStore, AgentRunRecord,
    EvidenceAvailability, ProjectScope,
};
use storyos_core::DeploymentDestination;

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::memory_capture::{project, start};
use crate::shared_tests::message_counting_proxy::{Answers, recording_proxy};
use crate::shared_tests::model_gateway::queued_run;
use crate::{AgentTraceSelection, PostgresProjectReader};

/// The start of each sent content that the test puts in an Attempt evidence.
const MARK: &str = "The sent content of the test d2a";
/// A sent content that only the evidence of the decision Model Attempt has.
const SENT: &str = "The sent content of the test d2a: decision.";
/// A sent content that only the evidence of the successor Model Attempt has.
const SUCCESSOR_SENT: &str = "The sent content of the test d2a: successor.";

/// The record of one read, and whether the database sent a content that starts with `MARK` to the
/// Server for it.
async fn read(
    reader: &PostgresProjectReader,
    answers: &Answers,
    (scope, run_id): (&ProjectScope, &str),
    selection: AgentRunReadSelection,
) -> (AgentRunRecord, bool) {
    answers.lock().unwrap().clear();
    let record = reader
        .read_agent_run(scope, run_id, &selection)
        .await
        .unwrap()
        .unwrap();
    let sent = String::from_utf8_lossy(&answers.lock().unwrap()).contains(MARK);
    (record, sent)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_the_read_of_one_model_attempt_takes_the_evidence_from_the_database() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) =
        queued_run(&store, "d2a", DeploymentDestination::HostFakeToolLoop).await;
    complete(&store, &admin, &scope, &run_id).await;
    // The two recovery markers make the Run read run their statements, and their values keep the
    // recovery records absent.
    let stored: i32 = admin
        .query_one(
            "UPDATE storyos.model_attempts
                SET payload = jsonb_set(payload, '{evidence,0,content}', to_jsonb($2::text))
                    || '{\"original_result_retrieval\": {\"reconciled\": false},
                         \"unknown_create_successor\": {\"decided\": false}}'::jsonb
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
          RETURNING jsonb_array_length(payload->'evidence')",
            &[&run_id, &SENT],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    admin
        .execute(
            "INSERT INTO storyos.model_attempts
                    (owner_user_id, project_id, run_id, model_attempt_id, destination_attempt_id,
                     outbound_disclosure_event_id, destination_context_manifest_id,
                     outbound_disclosure_manifest_id, wire_payload_projection_id,
                     model_invocation_id, conversation_id, decision_id, continuation_binding_id,
                     dispatch_state, payload, attempt_role, decision_position)
             SELECT owner_user_id, project_id, run_id, gen_random_uuid(), gen_random_uuid(),
                    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
                    gen_random_uuid(), conversation_id, decision_id, continuation_binding_id,
                    dispatch_state,
                    jsonb_set(payload, '{evidence,0,content}', to_jsonb($2::text)),
                    'successor', decision_position
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'",
            &[&run_id, &SUCCESSOR_SENT],
        )
        .await
        .unwrap();
    let (proxy_url, _, answers) = recording_proxy(
        &std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
    );
    let reader = PostgresProjectReader::new(proxy_url);
    let run = (&scope, run_id.as_str());

    let (current, current_sent) =
        read(&reader, &answers, run, AgentRunReadSelection::Current).await;
    let current = current.model.unwrap();
    let attempt_id = current.model_attempt_id;
    let selection = AgentRunReadSelection::ModelAttempt(attempt_id.clone());
    let (attempt, attempt_sent) = read(&reader, &answers, run, selection).await;
    let evidence = attempt.model.unwrap().evidence.unwrap();

    assert_eq!((current.evidence, current_sent), (None, false));
    assert_eq!(
        (evidence.first(), evidence.len(), attempt_sent),
        (
            Some(&AgentRunEvidence::SentContent {
                attempt_id,
                availability: EvidenceAvailability::Current,
                content: SENT.to_owned(),
            }),
            usize::try_from(stored).unwrap(),
            true
        )
    );
}

/// The Run completed but the capture result is absent. Neither a failed task nor a successful
/// task is proven. The database must not send the private settlement with the candidate row.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn trace_candidates_keep_the_source_and_omit_the_settlement_of_a_damaged_capture() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, source) = project(&store, &admin, "328").await;
    let storyos_application::MemoryCaptureSource::Conversation {
        first_run_id,
        last_run_id,
        ..
    } = &source
    else {
        panic!("expected a Conversation source")
    };
    let capture = start(&store, &scope, &source, "An ordinary passage.")
        .await
        .unwrap();
    let marker = "Private settlement of a capture";
    admin
        .execute(
            "UPDATE storyos.agent_runs SET status = 'completed', wakeup_pending = false,
                settlement = jsonb_build_object('reason', $2::text) WHERE run_id = $1::text::uuid",
            &[&capture.run_id, &marker],
        )
        .await
        .unwrap();
    let (url, _, answers) = recording_proxy(&std::env::var("STORYOS_TEST_DATABASE_URL").unwrap());
    let reader = PostgresProjectReader::new(url);
    let rows = reader
        .agent_trace_candidates(&scope, AgentTraceSelection::Page { after: None })
        .await
        .unwrap()
        .unwrap();
    assert!(!String::from_utf8_lossy(&answers.lock().unwrap()).contains(marker));
    let row = rows
        .iter()
        .find(|row| row.run_id == capture.run_id)
        .unwrap();
    assert!(row.time_us.is_some());
    assert_eq!(row.capture.as_ref().unwrap().evidence, "missing");
    assert_eq!(
        (
            row.first_source_run_id.as_ref(),
            row.last_source_run_id.as_ref()
        ),
        (Some(first_run_id), Some(last_run_id))
    );
}
