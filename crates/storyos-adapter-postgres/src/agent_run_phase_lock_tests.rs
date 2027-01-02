use storyos_core::DeploymentDestination;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{claim_run, queued_run};
use crate::shared_tests::stream_commit_contention::dispatched;

/// The request record of a long Conversation has tens of kilobytes, and a hosted database has a quota for
/// the bytes that it sends.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_lock_statement_sends_the_two_stored_records_only_with_its_flag() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) =
        queued_run(&store, "d00", DeploymentDestination::HostFakeToolLoop).await;
    let claim = claim_run(&admin, scope, run_id).await;
    let _dispatch = dispatched(&store, &claim).await;

    let mut sent = Vec::new();
    for with_records in [true, false] {
        let row = super::lock_row(&admin, &claim, with_records).await.unwrap();
        sent.push(
            ["assembly_payload", "attempt_payload"]
                .map(|column| row.get::<_, Option<&str>>(column).is_some()),
        );
    }
    assert_eq!(sent, [[true, true], [false, false]]);
}
