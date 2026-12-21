//! The Attempt evidence is only in the read of one Model Attempt (ADR 0113). Test
//! prefixes `d2a` and `a9e`.

use storyos_application::{
    AgentRunEvidence, AgentRunReadSelection, AgentRunReadStore, AgentRunRecord,
    EvidenceAvailability, ProjectScope,
};
use storyos_core::{AgentRunStatus, DeploymentDestination};

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::memory_capture::{project, start};
use crate::shared_tests::message_counting_proxy::{Answers, recording_proxy};
use crate::shared_tests::model_gateway::{Admission, queued_run};
use crate::{AgentTraceSelection, PostgresProjectReader};

// A distinct marker for each request copy, so a leak names its source.
const SENT: &str = "Decision evidence d2a";
const WIRE: &str = "Decision request d2a";
const SUCCESSOR_SENT: &str = "Successor evidence d2a";
const SUCCESSOR_WIRE: &str = "Successor request d2a";

/// The four flags show which markers the database sent. Each pair gives evidence first,
/// then the serialized request. The decision pair comes before the successor pair.
async fn read(
    reader: &PostgresProjectReader,
    answers: &Answers,
    (scope, run_id): (&ProjectScope, &str),
    selection: AgentRunReadSelection,
) -> (AgentRunRecord, [bool; 4]) {
    answers.lock().unwrap().clear();
    let record = reader
        .read_agent_run(scope, run_id, &selection)
        .await
        .unwrap()
        .unwrap();
    let replies = answers.lock().unwrap();
    let response = String::from_utf8_lossy(&replies);
    let sent = [SENT, WIRE, SUCCESSOR_SENT, SUCCESSOR_WIRE].map(|mark| response.contains(mark));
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
    let (proxy_url, _, answers) = recording_proxy(
        &std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
    );
    let reader = PostgresProjectReader::new(proxy_url);
    let run = (&scope, run_id.as_str());
    let mut expected = reader
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let attempt_id = expected.model.as_ref().unwrap().model_attempt_id.clone();
    let selection = AgentRunReadSelection::ModelAttempt(attempt_id.clone());
    let mut original = reader
        .read_agent_run(&scope, &run_id, &selection)
        .await
        .unwrap()
        .unwrap();
    let request: String = admin
        .query_one(
            "SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts
              WHERE model_attempt_id = $1::text::uuid",
            &[&attempt_id],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(
        original
            .model
            .as_mut()
            .unwrap()
            .evidence
            .take()
            .unwrap()
            .first(),
        Some(&AgentRunEvidence::SentContent {
            attempt_id: attempt_id.clone(),
            availability: EvidenceAvailability::Current,
            content: request.clone(),
        }),
    );

    assert_eq!(original.model, expected.model);
    assert_eq!(original.context, expected.context);

    let marked = |marker| request.replace(Admission::default().message, marker);
    let wire = marked(WIRE);
    let sent = marked(SENT);
    assert!(wire.contains(WIRE));
    // A Joinable Block detects removal of the entire wire from the ordinary read.
    let block = uuid::Uuid::now_v7().to_string();
    expected.context.joinable_block_ids = vec![block.clone()];
    // The two recovery markers make the Run read run their statements, and their values keep the
    // recovery records absent.
    let stored: i32 = admin
        .query_one(
            "UPDATE storyos.model_attempts
                SET payload = jsonb_set(jsonb_set(jsonb_set(payload, '{evidence,0,content}', to_jsonb($2::text)),
                        '{wire,serialized_payload}', to_jsonb($3::text)),
                        '{wire,joinable_block_ids}', jsonb_build_array($4::text))
                    || '{\"original_result_retrieval\": {\"reconciled\": false},
                         \"unknown_create_successor\": {\"decided\": false}}'::jsonb
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
          RETURNING jsonb_array_length(payload->'evidence')",
            &[&run_id, &sent, &wire, &block],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let (direct, direct_sent) = read(&reader, &answers, run, AgentRunReadSelection::Current).await;
    assert_eq!(direct, expected);

    // Make the selected successor observable in the returned Run.
    let usage = if expected.model.as_ref().unwrap().usage_kind == "unknown" {
        "reported"
    } else {
        "unknown"
    };
    expected.model.as_mut().unwrap().usage_kind = usage.to_owned();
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
                    model_invocation_id, conversation_id, decision_id, continuation_binding_id,
                    dispatch_state,
                    jsonb_set(jsonb_set(jsonb_set(payload, '{evidence,0,content}', to_jsonb($2::text)),
                        '{wire,serialized_payload}', to_jsonb($3::text)),
                        '{usage,kind}', to_jsonb($4::text)),
                    'successor', decision_position
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'",
            &[&run_id, &marked(SUCCESSOR_SENT), &marked(SUCCESSOR_WIRE), &usage],
        )
        .await
        .unwrap();
    let (current, current_sent) =
        read(&reader, &answers, run, AgentRunReadSelection::Current).await;
    assert_eq!(current, expected);
    let (attempt, attempt_sent) = read(&reader, &answers, run, selection).await;
    let evidence = attempt.model.unwrap().evidence.unwrap();

    // A Decision can be durable while its continuation still waits.
    admin
        .execute(
            "UPDATE storyos.model_attempts SET dispatch_state='uncertain', continuation_binding_id=NULL
              WHERE run_id=$1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    answers.lock().unwrap().clear();
    let page = reader
        .agent_trace_steps(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let [original, successor] = page.attempts.as_slice() else {
        panic!("expected two Attempts")
    };
    // A shared Invocation and position cannot replace the missing predecessor link.
    assert_eq!(original.invocation_id, successor.invocation_id);
    assert!(original.decision_id.is_some());
    assert_eq!(
        (original.dispatch.as_str(), original.output.state()),
        ("uncertain", "stored")
    );
    assert_eq!(
        (
            original.request,
            successor.request,
            successor.related_attempt_id.as_ref()
        ),
        (true, true, None)
    );
    {
        let replies = answers.lock().unwrap();
        for marker in [SENT, WIRE, SUCCESSOR_SENT, SUCCESSOR_WIRE] {
            assert!(!String::from_utf8_lossy(&replies).contains(marker));
        }
    }

    let request = async || {
        answers.lock().unwrap().clear();
        let selected = reader
            .agent_trace_item(&scope, &run_id, &attempt_id, crate::AgentTraceItem::Request)
            .await
            .unwrap()
            .unwrap();
        let replies = answers.lock().unwrap();
        let reply = String::from_utf8_lossy(&replies);
        let transferred =
            [SENT, WIRE, SUCCESSOR_SENT, SUCCESSOR_WIRE].map(|mark| reply.contains(mark));
        (selected.content, transferred)
    };
    assert_eq!(request().await, (Some(wire), [false, true, false, false]));
    // Neither request copy can replace a missing or restricted source.
    for damage in [
        "jsonb_set(payload, '{evidence,0,availability}', '\"unknown\"')",
        "jsonb_set(payload, '{evidence,0,availability}', '\"current\"') #- '{wire,serialized_payload}'",
    ] {
        admin
            .execute(
                &format!(
                    "UPDATE storyos.model_attempts SET payload = {damage}
           WHERE model_attempt_id = $1::text::uuid"
                ),
                &[&attempt_id],
            )
            .await
            .unwrap();
        assert_eq!(request().await, (None, [false; 4]));
    }

    assert_eq!(current.model.unwrap().evidence, None);
    assert_eq!(
        (direct_sent, current_sent, attempt_sent),
        ([false; 4], [false; 4], [true, true, false, false]),
    );
    assert_eq!(
        (evidence.first(), evidence.len()),
        (
            Some(&AgentRunEvidence::SentContent {
                attempt_id,
                availability: EvidenceAvailability::Current,
                content: sent,
            }),
            usize::try_from(stored).unwrap(),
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
    let (scope, _, source) = project(&store, &admin, "a9e").await;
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
    let trace = async || {
        let summary = reader
            .agent_trace_summary(&scope, &capture.run_id)
            .await
            .unwrap()
            .unwrap();
        (summary.state, summary.task.outcome, summary.task.evidence)
    };
    let missing = (AgentRunStatus::Completed, "unknown", "missing");
    assert_eq!(trace().await, missing);
    admin
        .execute(
            "DELETE FROM storyos.memory_captures WHERE run_id = $1::text::uuid",
            &[&capture.run_id],
        )
        .await
        .unwrap();
    for (status, state) in [
        ("claimed", AgentRunStatus::Claimed),
        ("completed", AgentRunStatus::Completed),
    ] {
        admin
            .execute(
                "UPDATE storyos.agent_runs SET status = $2::text WHERE run_id = $1::text::uuid",
                &[&capture.run_id, &status],
            )
            .await
            .unwrap();
        assert_eq!(trace().await, (state, "unknown", "missing"));
    }
    assert!(!String::from_utf8_lossy(&answers.lock().unwrap()).contains(marker));
}
