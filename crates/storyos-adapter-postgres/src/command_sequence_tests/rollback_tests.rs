use super::sequence_rows::sequence_rows;
use storyos_core::ReceiptResult;
use uuid::Uuid;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::invalid_acceptance_call;
use crate::shared_tests::command_sequence_agent_run::{create_agent_run_call, park_run};
use crate::shared_tests::command_sequence_proposal_decision::reject_proposal_operations_call;
use crate::shared_tests::command_sequence_rollback::failed_then_settled;
use crate::shared_tests::command_sequence_support::stores;

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_failing_step_rolls_back_every_row_and_keeps_the_key_unused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let create = create_agent_run_call(&store, /*base*/ 0xb340).await;
    let mut observed = sequence_rows!(failed_then_settled(&store, &admin), &store, &admin;
        create_volume: 0x5f00, update_volume: 0x5f10, delete_volume: 0x5f20,
        create_chapter: 0x5f30, update_chapter: 0x5f40, delete_chapter: 0x5f50,
        update_project: 0x5f60, set_current_chapter: 0x5f80,
        update_project_assistance: 0x5f90, update_project_instruction: 0xef10,
        delete_memory_entry: 0xad10, update_memory_entry: 0xae30, reject_proposal_operations: 0x7b30,
        withdraw_proposal: 0x7480, pause_agent_run: 0xb230, cancel_agent_run: 0xd530,
        create_agent_run: call create, steer_agent_run: 0xc730, accept_proposal: 0xa830,
        restore_manuscript_object: 0x5ee0, replace_all_matches: 0x2c20,
        refuse_replacement: 0x57b0, choose_replacement_place: 0x57c0,
    );
    observed.extend([
        failed_then_settled(&store, &admin, &{
            let mut stale = reject_proposal_operations_call(&store, &admin, /*base*/ 0x7b40).await;
            stale.input.proposal_revision_id = Uuid::now_v7().to_string();
            stale
        })
        .await,
        failed_then_settled(
            &store,
            &admin,
            &invalid_acceptance_call(&store, &admin, /*base*/ 0xa840).await,
        )
        .await,
    ]);
    park_run(&admin, &create).await;
    let rolled_back = |result| {
        let after_classify = match result {
            ReceiptResult::AuthoritativeApplied => ["apply", "after authority"],
            ReceiptResult::NoEffect | ReceiptResult::Conflicted | ReceiptResult::Refused => {
                ["zero-authority write"; 2]
            }
        };
        let failures = std::iter::once("classify")
            .chain(after_classify)
            .map(|step| (Some(step), [0; 5]))
            .collect::<Vec<_>>();
        (failures, result)
    };
    let mut expected = vec![rolled_back(ReceiptResult::AuthoritativeApplied); 17];
    expected.push(rolled_back(ReceiptResult::NoEffect));
    expected.extend(vec![rolled_back(ReceiptResult::AuthoritativeApplied); 5]);
    expected.push(rolled_back(ReceiptResult::Refused));
    expected.push(rolled_back(ReceiptResult::NoEffect));
    assert_eq!(observed, expected);
}
