use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, ConversationSelection,
    CreatePurpose, NoContractFaults, complete_agent_run,
};
use storyos_core::{
    ACTIVE_COMPACTION_POSITIONS_PREFIX, ACTIVE_COMPACTION_REQUEST_PREFIX, ADVISORY_TEXT,
    AgentRunStatus, DeploymentDestination,
};

use crate::shared_tests::agent_run_compaction_summary::{
    ChangingFake, SPACE_TEXT, finish_events, near_threshold, refused_finish_events,
    second_run_on_agent_plan, second_run_on_agent_plan_after, streamed, with_usage,
};
use crate::shared_tests::agent_run_finish_rule::tool_loop_run;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run, queued_run};

/// An author message that asks the Host fake to compact at RunSteps 0 and 1. The Host refuses
/// the first call of RunStep 0, so its `finish` call does not count, and the Run has RunStep 1
/// (ADR 0111).
fn compact_twice() -> String {
    format!(
        "{ACTIVE_COMPACTION_REQUEST_PREFIX} {ACTIVE_COMPACTION_POSITIONS_PREFIX} 0 1. SCRIPT:refuse look_up_notes {{}}"
    )
}

/// For each compaction record of the Run in RunStep order: its position, its install state, and
/// its refusal reason.
async fn records(admin: &Client, run_id: &str) -> Vec<Value> {
    admin
        .query(
            "SELECT jsonb_build_array(decision_position, install_state, refusal_reason)::text
               FROM storyos.active_context_compactions
              WHERE run_id = $1::text::uuid
              ORDER BY decision_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect()
}

/// The status of the Run, the capability of its refusal, and its count of decision Attempts.
async fn settlement(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(run.status, run.settlement->>'capability',
                      (SELECT count(*) FROM storyos.model_attempts AS decision
                        WHERE decision.run_id = run.run_id
                          AND decision.attempt_role = 'decision'))::text
               FROM storyos.agent_runs AS run
              WHERE run.run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn one_run_compacts_at_two_run_steps_and_the_second_summary_continues_the_first() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // RunStep 0 continues the response of the first Run of the Conversation. RunStep 1 continues
    // the later request of RunStep 0, and it waits for the outputs of its two calls.
    let (scope, _, _, run_id) = tool_loop_run(
        &store,
        &admin,
        ["840", "841"],
        &compact_twice(),
        None,
        /*same_conversation*/ true,
    )
    .await;
    let record = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let rows: Vec<Value> = admin
        .query(
            "SELECT jsonb_build_array(record.decision_position, record.install_state,
                      record.compaction_id, record.prior_model_attempt_id,
                      record.installed_model_attempt_id, later.payload->>'response_reference',
                      wire.later->>'previous_response_reference',
                      wire.summary->>'previous_response_reference',
                      (SELECT jsonb_agg(output->'call_id')
                         FROM jsonb_array_elements(wire.summary->'tool_outputs') AS output),
                      (SELECT jsonb_agg(item->>'source_version')
                         FROM jsonb_array_elements(assembly.payload->'selected') AS item
                        WHERE item->>'source_class' = 'conversation_summary'))::text
               FROM storyos.active_context_compactions AS record
               JOIN storyos.model_attempts AS later
                 ON later.model_attempt_id = record.installed_model_attempt_id
               JOIN storyos.model_attempts AS summary
                 ON summary.model_attempt_id = record.producer_model_attempt_id
               JOIN storyos.context_assembly_manifests AS assembly
                 ON assembly.destination_context_manifest_id =
                    later.destination_context_manifest_id,
                    LATERAL (SELECT (later.payload #>> '{wire,serialized_payload}')::jsonb,
                                    (summary.payload #>> '{wire,serialized_payload}')::jsonb)
                      AS wire(later, summary)
              WHERE record.run_id = $1::text::uuid
              ORDER BY record.decision_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect();
    // Each later request starts a new transport and sends only the summary of its own record.
    let facts = |row: &Value| {
        (
            row[0].clone(),
            row[1].clone(),
            row[6].is_null(),
            row[9] == json!([row[2]]),
        )
    };

    assert_eq!(
        (
            rows.iter().map(facts).collect::<Vec<_>>(),
            // The second summary request continues the response of the first later request, so
            // it summarizes the Provider conversation that holds the first summary.
            rows[1][3] == rows[0][4],
            rows[1][7] == rows[0][5],
            rows[1][8].clone(),
            record.compactions.len(),
            record.status,
            matches!(record.decision, AgentRunDecisionInspect::Advisory { ref text, .. }
                if text == ADVISORY_TEXT),
        ),
        (
            vec![
                (json!(0), json!("installed"), true, true),
                (json!(1), json!("installed"), true, true),
            ],
            true,
            true,
            json!(["call_look_up_notes_refused", "call_finish"]),
            2,
            AgentRunStatus::Completed,
            true,
        )
    );
}

/// Settles a first AgentRun and then an AgentRun that compacts at RunSteps 0 and 1 in the same
/// Conversation. The admin connection runs `statement`, with `{project}`, `{chapter}`, and
/// `{run}`, at the first preparation of the request that `at` selects. Returns the compaction
/// records, the input mapping of the decision request of RunStep 1, and the Run status.
async fn compact_twice_with_change(
    prefixes: [&str; 2],
    at: fn(&storyos_application::CreateRequest) -> bool,
    statement: &str,
) -> Value {
    let (store, admin) = stores().await;
    let destination = DeploymentDestination::HostFakeToolLoop;
    let (scope, chapter_id, first) = queued_run(&store, prefixes[0], destination.clone()).await;
    let fake = storyos_adapter_fake_destination::FakeDestination;
    let claim = claim_run(&admin, scope.clone(), first).await;
    complete_agent_run(&store, &fake, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let run_id = Admission {
        destination,
        message: &compact_twice(),
        conversation: ConversationSelection::Existing {
            conversation_id: format!("018f0000-0000-7001-8000-00000006{}6", prefixes[0]),
        },
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, prefixes[1])
    .await;
    let adapter = ChangingFake {
        admin: &admin,
        at,
        statement: statement
            .replace("{project}", scope.project_id.as_ref())
            .replace("{chapter}", &chapter_id)
            .replace("{run}", &run_id),
        done: std::sync::Mutex::default(),
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    complete_agent_run(&store, &adapter, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let mapping: Option<String> = admin
        .query_one(
            "SELECT payload->'continuation'->>'input_mapping' FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                AND decision_position = 1",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    json!([
        records(&admin, &run_id).await,
        mapping,
        settlement(&admin, &run_id).await[0]
    ])
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_install_check_refuses_a_changed_input_or_a_restricted_source_at_the_second_compaction()
{
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let changed_input = "UPDATE storyos.authoritative_payloads AS payload
            SET canonical_bytes = convert_to('An edit during the second summary.', 'UTF8')
           FROM storyos.authoritative_heads AS head
           JOIN storyos.authoritative_revisions AS revision
             ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id,
                 revision.revision_id) =
                (head.owner_user_id, head.project_id, head.manuscript_object_id,
                 head.current_revision_id)
          WHERE (payload.owner_user_id, payload.project_id, payload.payload_id) =
                (revision.owner_user_id, revision.project_id, revision.payload_id)
            AND head.project_id = '{project}'::uuid
            AND head.manuscript_object_id = '{chapter}'::uuid";
    // The source of the second summary is the later request of RunStep 0. It becomes restricted
    // after the install check, while the second later request is prepared.
    let restricted_source = "UPDATE storyos.model_attempts
            SET payload = jsonb_set(payload, '{produced_binding,covered_copy_restricted}', 'true')
          WHERE run_id = '{run}'::uuid AND attempt_role = 'decision'
            AND decision_position = 0";
    // The second summary request and the second later request are the requests of RunStep 1.
    let second_summary: fn(&storyos_application::CreateRequest) -> bool = |create| {
        create.purpose == CreatePurpose::CompactionSummary && create.run_step.decision_position == 1
    };
    let second_later: fn(&storyos_application::CreateRequest) -> bool = |create| {
        create.purpose == CreatePurpose::Decision
            && create.run_step.decision_position == 1
            && create.context.first().map(|item| item.source_class)
                == Some(storyos_core::ContextSourceClass::ConversationSummary)
    };
    let cases = [
        (
            ["842", "843"],
            second_summary,
            changed_input,
            "changed_input",
            "incremental",
        ),
        (
            ["844", "845"],
            second_later,
            restricted_source,
            "restricted_source",
            "new_transport",
        ),
    ];
    for (prefixes, at, statement, reason, mapping) in cases {
        assert_eq!(
            compact_twice_with_change(prefixes, at, statement).await,
            json!([
                [[0, "installed", null], [1, "refused", reason]],
                mapping,
                "completed"
            ]),
            "{reason}"
        );
    }
}

const FIRST_SUMMARY: &str = "The author keeps the rain scene.";
const SECOND_SUMMARY: &str = "The author keeps the rain scene and the open letter.";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_that_crosses_the_threshold_two_times_compacts_two_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // RunStep 0 compacts: the response with the `finish` call of the first Run puts the new turn
    // above the threshold of 812,646 tokens. The later request is a full input, and its response
    // reports its usage. Its `finish` call does not count, because the Host refuses the call
    // beside it. RunStep 1 sends only the outputs of the two calls of that response, because
    // that response read the author message of 4,800 tokens.
    let message = "Help again. ".repeat(/*n*/ 400);
    let cases = [
        // 810,646 tokens and the short outputs are below the threshold.
        (["846", "847"], 810_546, None),
        // 812,646 tokens and the outputs are above the threshold, so RunStep 1 compacts again.
        (["848", "849"], 812_546, Some(SECOND_SUMMARY)),
    ];
    for (prefixes, input_tokens, second) in cases {
        let closing = match second {
            Some(summary) => vec![
                streamed("resp_summary_2", summary),
                finish_events("resp_later_finish"),
            ],
            None => vec![finish_events("resp_finish")],
        };
        let replies = [
            near_threshold().to_vec(),
            vec![
                streamed("resp_summary", FIRST_SUMMARY),
                with_usage(
                    refused_finish_events("resp_later"),
                    input_tokens,
                    /*output*/ 100,
                ),
            ],
            closing,
        ]
        .concat();
        let run_id = second_run_on_agent_plan(&store, &admin, prefixes, &message, replies).await;
        let sent: Value = json_of(
            &admin,
            "SELECT jsonb_build_array(
                          (summary.payload #>> '{wire,serialized_payload}')::jsonb
                            ->> 'previous_response_id',
                          (later.payload #>> '{wire,serialized_payload}')::jsonb
                            ? 'previous_response_id',
                          (later.payload #>> '{wire,serialized_payload}')::jsonb
                            #>> '{input,0,content,0,text}')::text
                   FROM storyos.model_attempts AS later
                   LEFT JOIN storyos.model_attempts AS summary
                     ON summary.run_id = later.run_id AND summary.attempt_role = 'compaction'
                    AND summary.decision_position = 1
                  WHERE later.run_id = $1::text::uuid AND later.attempt_role = 'decision'
                    AND later.decision_position = 1",
            &[&run_id],
        )
        .await;
        let first_text = sent[2].as_str().unwrap_or_default();
        let mut expected_records = vec![json!([0, "installed", null])];
        if second.is_some() {
            expected_records.push(json!([1, "installed", null]));
        }

        assert_eq!(
            (
                records(&admin, &run_id).await,
                settlement(&admin, &run_id).await,
                // The second summary request continues the response of the first later request.
                // The second later request starts a new transport with the second summary only.
                sent[0].clone(),
                sent[1].clone(),
                first_text.starts_with("Summary of the earlier conversation:")
                    && first_text.contains(SECOND_SUMMARY),
            ),
            (
                expected_records,
                json!(["completed", null, 2]),
                json!(second.map(|_| "resp_later")),
                json!(second.is_none()),
                second.is_some(),
            ),
            "{prefixes:?}"
        );
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_that_a_compaction_cannot_fit_ends_as_too_long() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The window after the output bound is 1,048,576 - 32,768 = 1,015,808 tokens.
    let mut dropped = streamed("resp_dropped", "The author keeps the rain.");
    dropped.truncate(/*len*/ 3);
    let first_compaction = || {
        [
            near_threshold().to_vec(),
            vec![streamed("resp_summary", FIRST_SUMMARY)],
        ]
        .concat()
    };
    // The Host refuses the first call of the later response, so its `finish` call does not
    // count, and the Run has RunStep 1.
    let later = |input_tokens| {
        with_usage(
            refused_finish_events("resp_later"),
            input_tokens,
            /*output*/ 100,
        )
    };
    // The count stands for a long input of RunStep 0. With the summary, the full input of the
    // later request is above the window.
    let long_input = "UPDATE storyos.context_assembly_manifests
            SET payload = jsonb_set(payload, '{selected,0,token_count}', '1015808')
          WHERE run_id = '{run}'::uuid AND manifest_role = 'decision'
            AND decision_position = 0";
    // The count makes the full input of the decision request one token below the window, so
    // only the summary of the later request takes it to the window.
    let decision_fits = "UPDATE storyos.context_assembly_manifests
            SET payload = jsonb_set(payload, '{selected,0,token_count}', to_jsonb(1015807 -
                (SELECT sum((item->>'token_count')::bigint)
                   FROM jsonb_array_elements(payload->'selected') WITH ORDINALITY AS i(item, n)
                  WHERE n > 1)))
          WHERE run_id = '{run}'::uuid AND manifest_role = 'decision'
            AND decision_position = 0";
    let cases = [
        // The second summary request supplies no summary, and the usage is at the window.
        (
            ["84a", "84b"],
            [first_compaction(), vec![later(1_015_800), dropped]].concat(),
            "",
            json!([
                [0, "installed", null],
                [1, "refused", "summary_unavailable"]
            ]),
            json!(["refused", "conversation_too_long", 1]),
        ),
        // The second summary is over the item limit. The usage is below the window, so RunStep 1
        // continues the response with no compaction.
        (
            ["84c", "84d"],
            [
                first_compaction(),
                vec![
                    later(812_546),
                    streamed("resp_long", &"a".repeat(/*n*/ 32_001)),
                    finish_events("resp_finish"),
                ],
            ]
            .concat(),
            "",
            json!([
                [0, "installed", null],
                [1, "refused", "summary_over_item_limit"]
            ]),
            json!(["completed", null, 2]),
        ),
        // The summary installs, and the full input of the later request is still at the window.
        (
            ["84e", "84f"],
            first_compaction(),
            long_input,
            json!([[0, "staged", null]]),
            json!(["refused", "conversation_too_long", 0]),
        ),
        // The install check counts the later request with its summary, not the decision request
        // that fits (#2156).
        (
            ["0be", "0bf"],
            first_compaction(),
            decision_fits,
            json!([[0, "staged", null]]),
            json!(["refused", "conversation_too_long", 0]),
        ),
    ];
    for (prefixes, replies, before_claim, expected_records, expected_settlement) in cases {
        let run_id = second_run_on_agent_plan_after(
            &store,
            &admin,
            prefixes,
            "Help again.",
            replies,
            before_claim,
        )
        .await;

        assert_eq!(
            (
                Value::from(records(&admin, &run_id).await),
                settlement(&admin, &run_id).await
            ),
            (expected_records, expected_settlement),
            "{prefixes:?}"
        );
    }
}

/// ADR 0056 and ADR 0110: after a response of the Run with no function call, the
/// expected input of the next request is the Host sentence, not the author message again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_request_after_a_response_with_no_function_call_counts_only_the_host_sentence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The response of RunStep 0 with no text reports 810,000 tokens, 2,646 below the threshold of
    // 812,646. The author message of about 4,800 tokens would go above it, and the Host sentence
    // does not.
    let message = "Help again. ".repeat(/*n*/ 400);
    let replies = vec![
        finish_events("resp_finish"),
        with_usage(
            streamed("resp_text", SPACE_TEXT),
            /*input*/ 809_900,
            /*output*/ 100,
        ),
        finish_events("resp_finish_2"),
    ];
    let run_id = second_run_on_agent_plan(&store, &admin, ["85a", "85c"], &message, replies).await;

    assert_eq!(
        (
            Value::from(records(&admin, &run_id).await),
            settlement(&admin, &run_id).await
        ),
        (json!([]), json!(["completed", null, 2]))
    );
}
