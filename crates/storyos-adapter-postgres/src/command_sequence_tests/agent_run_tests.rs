use crate::statement_cache::Client;
use storyos_application::{
    AgentRunControlRefusal, CancelAgentRunInput, PauseAgentRunInput, RefusableCommandError,
};
use storyos_core::{CreateAgentRunRefusal, ReceiptResult};
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::command_sequence::{ProjectCommand, settle_project_command};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::{
    CANCEL_AGENT_RUN, CREATE_AGENT_RUN, PAUSE_AGENT_RUN, create_agent_run_call, request_rows,
    run_input, seed_run,
};
use crate::shared_tests::command_sequence_damaged_evidence::{ReplayError, damaged_replay};
use crate::shared_tests::command_sequence_steer_agent_run::{
    STEER_AGENT_RUN, chapter_reference, steering,
};
use crate::shared_tests::command_sequence_support::{
    Route, SequenceError, issued, seed_project, stores,
};
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::waits::counted_groups;

/// The rows of a refusal before Admission, and then the Run and the Admission after the same
/// call settles against a waiting AgentRun.
#[derive(Debug, PartialEq)]
struct RefusedThenSettled {
    refused_rows: [i64; 3],
    settled: ReceiptResult,
    run: (String, i64, bool, bool, String),
}

/// Settles `input` of `route` for a missing AgentRun, then seeds that AgentRun and settles the
/// same call again.
async fn refused_then_settled<C>(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
    route: &Route,
    input: impl FnOnce(String) -> C,
) -> RefusedThenSettled
where
    C: ProjectCommand<Error = RefusableCommandError<AgentRunControlRefusal>>,
{
    let scope = seed_project(store, &format!("{base:04x}")).await;
    let run_id = Uuid::now_v7().to_string();
    let call = issued(store, &scope, base + 9, route, input(run_id.clone())).await;
    let refused = settle_project_command(store, &call.envelope, &call.input).await;
    assert!(matches!(
        refused,
        Err(RefusableCommandError::RefusedBeforeAdmission(
            AgentRunControlRefusal::MissingRun
        ))
    ));
    let key = &call.envelope.command_binding.idempotency_key;
    let written = request_rows(admin, key).await;
    seed_run(admin, &scope, &run_id, "waiting").await;
    let settled = settle_project_command(store, &call.envelope, &call.input)
        .await
        .map_err(SequenceError::sequence)
        .unwrap();
    let run = admin
        .query_one(
            "SELECT run.status, run.fence_token, run.lease_expires_at IS NULL, run.wakeup_pending,
                    admission.action_class
               FROM storyos.agent_runs AS run, storyos.author_command_admissions AS admission
              WHERE run.run_id = $1::text::uuid AND admission.idempotency_key = $2::text::uuid",
            &[&run_id, key],
        )
        .await
        .unwrap();
    RefusedThenSettled {
        refused_rows: written,
        settled: settled.outcome.receipt_result(),
        run: (
            run.get(/*idx*/ 0),
            run.get(/*idx*/ 1),
            run.get(/*idx*/ 2),
            run.get(/*idx*/ 3),
            run.get(/*idx*/ 4),
        ),
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_refusal_before_admission_writes_no_row_and_keeps_the_key_unused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let observed = vec![
        refused_then_settled(
            &store,
            &admin,
            /*base*/ 0xb200,
            &PAUSE_AGENT_RUN,
            |run_id| PauseAgentRunInput { run_id },
        )
        .await,
        refused_then_settled(
            &store,
            &admin,
            /*base*/ 0xd500,
            &CANCEL_AGENT_RUN,
            |run_id| CancelAgentRunInput { run_id },
        )
        .await,
    ];
    // Without an in-flight Model Attempt, cancellation clears the wakeup.
    let settled = |status: &str| RefusedThenSettled {
        refused_rows: [0, 0, 0],
        settled: ReceiptResult::AuthoritativeApplied,
        run: (
            status.to_owned(),
            1,
            true,
            false,
            "agent_run_control".to_owned(),
        ),
    };
    assert_eq!(observed, vec![settled("paused"), settled("cancelled")]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_create_agent_run_refusal_writes_no_row_and_a_missing_run_is_damaged() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "b300").await;
    let call = issued(
        &store,
        &scope,
        /*suffix*/ 0xb309,
        &CREATE_AGENT_RUN,
        run_input(Uuid::now_v7().to_string()),
    )
    .await;
    let refused = store.create_agent_run(&call.envelope, &call.input).await;
    let key = &call.envelope.command_binding.idempotency_key;
    // A deployment with no Skill refuses each selection before Admission (ADR 0089).
    let mut selecting = create_agent_run_call(&store, /*base*/ 0x4600).await;
    selecting.input.skill_selections = vec![storyos_core::SkillPackageReference {
        name: "internal-comms".to_owned(),
        package_digest: format!("sha256:{}", "3c".repeat(32)),
    }];
    let selection_refused = store
        .create_agent_run(&selecting.envelope, &selecting.input)
        .await;
    let call_without_run = create_agent_run_call(&store, /*base*/ 0xb310).await;
    let missing_run = damaged_replay(&store, &admin, &call_without_run, |receipt_id| {
        format!("DELETE FROM storyos.agent_runs WHERE receipt_id = '{receipt_id}'::uuid")
    })
    .await;
    assert!(matches!(
        refused,
        Err(RefusableCommandError::RefusedBeforeAdmission(
            CreateAgentRunRefusal::InvalidChapterJoin
        ))
    ));
    assert_eq!(request_rows(&admin, key).await, [0, 0, 0]);
    assert!(matches!(
        selection_refused,
        Err(RefusableCommandError::RefusedBeforeAdmission(
            CreateAgentRunRefusal::SkillSelectionUnavailable
        ))
    ));
    let selecting_key = &selecting.envelope.command_binding.idempotency_key;
    assert_eq!(request_rows(&admin, selecting_key).await, [0, 0, 0]);
    assert_eq!(missing_run, ReplayError::Unavailable);
}

/// The round trips of each control of a Run on a warm connection (#2700). The Run of the
/// cancellation has two Subruns that work.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_control_of_a_run_has_a_fixed_number_of_round_trips() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // The first pass prepares each statement on the connection.
    for base in [0x29c0_u16, 0x29d0] {
        observed.clear();
        let scope = seed_project(&store, &format!("{base:04x}")).await;
        let runs = [(); 4].map(|()| Uuid::now_v7().to_string());
        for (run_id, status) in runs.iter().zip(["waiting", "paused", "queued", "queued"]) {
            seed_run(&admin, &scope, run_id, status).await;
        }
        for subrun in &runs[2..] {
            let request = "INSERT INTO storyos.subrun_requests
               SELECT owner_user_id, project_id, run_id, '{parent}', gen_random_uuid(), 'a', 'b'
                 FROM storyos.agent_runs WHERE run_id = '{subrun}'; COMMIT";
            let request = request
                .replace("{parent}", &runs[0])
                .replace("{subrun}", subrun);
            let begin = "BEGIN; SET LOCAL session_replication_role = replica;";
            admin
                .batch_execute(&format!("{begin}{request}"))
                .await
                .unwrap();
        }
        let plain = steering(&admin, &runs[0], /*characters*/ 4).await;
        let mut selected = steering(&admin, &runs[1], /*characters*/ 4).await;
        selected.selection_references = Some(vec![chapter_reference(0)]);
        for (offset, name, input) in [
            (1, "message", plain),
            (2, "message with a selection", selected),
        ] {
            let call = issued(
                &store,
                &scope,
                block_suffix(base, offset),
                &STEER_AGENT_RUN,
                input,
            )
            .await;
            let (settled, waits) =
                counted_groups(store.steer_agent_run(&call.envelope, &call.input)).await;
            settled.unwrap();
            observed.push((name, waits));
        }
        let input = PauseAgentRunInput {
            run_id: runs[0].clone(),
        };
        let call = issued(
            &store,
            &scope,
            block_suffix(base, /*offset*/ 3),
            &PAUSE_AGENT_RUN,
            input,
        )
        .await;
        let (settled, waits) =
            counted_groups(store.pause_agent_run(&call.envelope, &call.input)).await;
        settled.unwrap();
        observed.push(("pause", waits));
        let input = CancelAgentRunInput {
            run_id: runs[0].clone(),
        };
        let call = issued(
            &store,
            &scope,
            block_suffix(base, /*offset*/ 4),
            &CANCEL_AGENT_RUN,
            input,
        )
        .await;
        let (settled, waits) =
            counted_groups(store.cancel_agent_run(&call.envelope, &call.input)).await;
        settled.unwrap();
        observed.push(("cancel", waits));
        let states: Vec<(String, i64)> = admin
            .query(
                "SELECT status, fence_token FROM storyos.agent_runs
                  WHERE run_id = ANY($1::text[]::uuid[]) ORDER BY run_id",
                &[&runs.as_slice()],
            )
            .await
            .unwrap()
            .iter()
            .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
            .collect();
        let state = |status: &str, fence| (status.to_owned(), fence);
        let subrun = state("cancelled", 1);
        assert_eq!(
            states,
            [
                state("cancelled", 2),
                state("queued", 0),
                subrun.clone(),
                subrun
            ]
        );
        // Later files drain all queued work.
        store_cancelled(&admin, &runs[1]).await;
    }

    assert_eq!(
        observed,
        [
            ("message", 3),
            ("message with a selection", 3),
            ("pause", 4),
            ("cancel", 4)
        ]
    );
}

async fn store_cancelled(admin: &Client, run_id: &str) {
    let cancel = "UPDATE storyos.agent_runs SET status = 'cancelled', wakeup_pending = false
                   WHERE run_id = $1::text::uuid";
    admin.execute(cancel, &[&run_id]).await.unwrap();
}
