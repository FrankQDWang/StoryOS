//! The Attempt evidence is only in the read of one Model Attempt (ADR 0113). Test
//! prefix `d2a`.

use storyos_application::{
    AgentRunEvidence, AgentRunReadSelection, AgentRunReadStore, AgentRunRecord,
    EvidenceAvailability, ProjectScope,
};
use storyos_core::DeploymentDestination;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::message_counting_proxy::{Answers, recording_proxy};
use crate::shared_tests::model_gateway::queued_run;

// A distinct marker for each request copy, so a leak names its source.
const SENT: &str = "Decision evidence d2a";
const WIRE: &str = "Decision request d2a";
const SUCCESSOR_SENT: &str = "Successor evidence d2a";
const SUCCESSOR_WIRE: &str = "Successor request d2a";

/// Count all replies and their DataRow messages on a warm connection. Count the Attempt
/// payload fields separately. Both marked rows have a nonempty set of Joinable Blocks.
fn result_bytes(mut replies: &[u8]) -> (usize, usize, Vec<usize>) {
    let mut rows = 0;
    let mut payloads = Vec::new();
    let total = replies.len();
    while !replies.is_empty() {
        let size = u32::from_be_bytes(replies[1..5].try_into().unwrap()) as usize + 1;
        if replies[0] == b'D' {
            rows += size;
            let mut fields = &replies[7..size];
            while !fields.is_empty() {
                let length = i32::from_be_bytes(fields[..4].try_into().unwrap());
                fields = &fields[4..];
                if let Ok(length) = usize::try_from(length) {
                    let (field, rest) = fields.split_at(length);
                    if String::from_utf8_lossy(field).contains("joinable_block_ids") {
                        payloads.push(length);
                    }
                    fields = rest;
                }
            }
        }
        replies = &replies[size..];
    }
    (total, rows, payloads)
}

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
    println!(
        "Database bytes (all, rows, payloads) {:?}, markers {sent:?}",
        result_bytes(&replies)
    );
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
    let (proxy_url, _, answers) =
        recording_proxy(&std::env::var("STORYOS_TEST_DATABASE_URL").unwrap());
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

    // Keep the original request size and shape except for the marker. Give the wire a
    // Joinable Block to detect removal of the entire wire from the ordinary read.
    let marked = |marker| request.replace("Help with this passage.", marker);
    let wire = marked(WIRE);
    let sent = marked(SENT);
    assert!(wire.contains(WIRE));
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
                    gen_random_uuid(), conversation_id, decision_id, continuation_binding_id,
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

    assert_eq!(current.model.unwrap().evidence, None);
    assert_eq!(
        (direct_sent, current_sent, &attempt_sent[2..]),
        ([false; 4], [false; 4], [false; 2].as_slice()),
    );
    assert_eq!(
        (evidence.first(), evidence.len(), attempt_sent[0]),
        (
            Some(&AgentRunEvidence::SentContent {
                attempt_id,
                availability: EvidenceAvailability::Current,
                content: sent,
            }),
            usize::try_from(stored).unwrap(),
            true
        )
    );
}
