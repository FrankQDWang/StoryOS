use super::sequence_rows::sequence_rows;
use crate::statement_cache::Client;
use storyos_core::ReceiptResult;

use crate::PostgresProjectReader;
use crate::command_sequence::{ProjectCommand, settle_project_command};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::{create_agent_run_call, park_run};
use crate::shared_tests::command_sequence_damaged_evidence::{
    ReplayError, evidence_replays, replay_past_checks,
};
use crate::shared_tests::command_sequence_proposal_decision::{
    reject_proposal_operations_call, withdraw_proposal_call,
};
use crate::shared_tests::command_sequence_structure::{create_chapter_call, create_volume_call};
use crate::shared_tests::command_sequence_support::{CommandCall, SequenceError, stores};

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_replay_separates_pre_capture_from_damaged_evidence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let create = create_agent_run_call(&store, /*base*/ 0xb350).await;
    let observed = sequence_rows!(evidence_replays(&store, &admin), &store, &admin;
        create_volume: 0x6a00, update_volume: 0x6a10, delete_volume: 0x6a20,
        create_chapter: 0x6a30, update_chapter: 0x6a40, delete_chapter: 0x6a50,
        update_project: 0x6a60, set_current_chapter: 0x6a80,
        update_project_assistance: 0x6a90, update_project_instruction: 0xef30,
        delete_memory_entry: 0xad30, update_memory_entry: 0xae50, reject_proposal_operations: 0x7b50,
        withdraw_proposal: 0x7490, pause_agent_run: 0xb240, cancel_agent_run: 0xd540,
        create_agent_run: call create, steer_agent_run: 0xc740, accept_proposal: 0xa850,
        restore_manuscript_object: 0x5ec0, replace_all_matches: 0x2bc0,
        refuse_replacement: 0x5630, choose_replacement_place: 0x5640,
    );
    park_run(&admin, &create).await;
    let separated = |result| {
        (
            result,
            [
                ReplayError::HistoricalAcknowledgementUnavailable,
                ReplayError::Unavailable,
            ],
        )
    };
    let mut expected = vec![separated(ReceiptResult::AuthoritativeApplied); 17];
    expected.push(separated(ReceiptResult::NoEffect));
    expected.extend(vec![separated(ReceiptResult::AuthoritativeApplied); 5]);
    assert_eq!(observed, expected);
}

/// Settles the call and replays it once with its Receipt payload set to `changed`, an SQL
/// expression over `result_payload`.
pub(super) async fn replay_with_receipt_payload<C: ProjectCommand<Error: SequenceError> + Clone>(
    store: &PostgresProjectReader,
    admin: &Client,
    call: &CommandCall<C>,
    changed: &str,
) -> ReplayError {
    let Ok(_) = settle_project_command(store, &call.envelope, &call.input).await else {
        panic!("the project command must settle");
    };
    let receipt_id = &call.envelope.ids.receipt_id;
    let payload: String = admin
        .query_one(
            "SELECT result_payload::text FROM storyos.domain_receipts
              WHERE receipt_id = $1::text::uuid",
            &[receipt_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    replay_past_checks(
        admin,
        store,
        call,
        "domain_receipts",
        "result_payload",
        &format!(
            "UPDATE storyos.domain_receipts SET result_payload = {changed}
              WHERE receipt_id = '{receipt_id}'"
        ),
        &format!(
            "UPDATE storyos.domain_receipts SET result_payload = '{payload}'::jsonb
              WHERE receipt_id = '{receipt_id}'"
        ),
    )
    .await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_applied_replay_requires_the_payload_field_of_its_receipt() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let observed = vec![
        replay_with_receipt_payload(
            &store,
            &admin,
            &reject_proposal_operations_call(&store, &admin, /*base*/ 0x9c00).await,
            "result_payload - 'rejection_reason'",
        )
        .await,
        replay_with_receipt_payload(
            &store,
            &admin,
            &withdraw_proposal_call(&store, &admin, /*base*/ 0x9c10).await,
            "result_payload - 'transition'",
        )
        .await,
    ];
    assert_eq!(observed, vec![ReplayError::Unavailable; 2]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_receipt_replay_refuses_a_null_or_zero_historical_order_and_a_zero_shape_value() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let observed = vec![
        replay_with_receipt_payload(
            &store,
            &admin,
            &create_volume_call(&store, /*base*/ 0xa200).await,
            "jsonb_set(result_payload, '{order}', 'null'::jsonb)",
        )
        .await,
        replay_with_receipt_payload(
            &store,
            &admin,
            &create_chapter_call(&store, /*base*/ 0xa210).await,
            "jsonb_set(result_payload, '{order}', '\"0\"'::jsonb)",
        )
        .await,
    ];
    assert_eq!(observed, vec![ReplayError::Unavailable; 2]);
}
