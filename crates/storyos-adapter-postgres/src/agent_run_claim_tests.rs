use std::time::Duration;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_background_run::claim_in_project;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::memory_capture::{project, start};
use crate::shared_tests::model_gateway::Admission;
use storyos_application::{AgentRunWorkStore, BackgroundWork};

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_lock_wait_keeps_the_capture_queued_but_permits_the_author_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, gate) = stores().await;
    let (scope, chapter, source) = project(&store, &gate, "a98").await;
    let capture = start(&store, &scope, &source, "A capture.").await.unwrap();
    let author = Admission::default()
        .admit(&store, &scope, &chapter, "a99")
        .await;
    let command = Admission::default()
        .issued(&store, &scope, &chapter, "a9a")
        .await;

    gate.batch_execute("BEGIN").await.unwrap();
    gate.query_one(
        "SELECT 1 FROM storyos.project_command_challenges
          WHERE project_id = $1::text::uuid AND idempotency_key = $2::text::uuid FOR UPDATE",
        &[
            &scope.project_id.as_ref(),
            &command.envelope.challenge_binding.idempotency_key,
        ],
    )
    .await
    .unwrap();
    let (result, ()) = tokio::join!(
        store.create_agent_run(&command.envelope, &command.input),
        async {
            tokio::time::timeout(Duration::from_secs(10), async {
                while store.background_work().await.unwrap() == BackgroundWork::Ready {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the command must wait for the Challenge row");
            assert_eq!(
                claim_in_project(&store, &scope).await.unwrap().run_id,
                author
            );
            assert!(claim_in_project(&store, &scope).await.is_none());
            gate.batch_execute("ROLLBACK").await.unwrap();
        }
    );
    result.unwrap();
    assert_eq!(
        store.background_work().await.unwrap(),
        BackgroundWork::Ready
    );
    assert_eq!(
        claim_in_project(&store, &scope).await.unwrap().run_id,
        command.input.run_id
    );
    assert_eq!(
        claim_in_project(&store, &scope).await.unwrap().run_id,
        capture.run_id
    );
}
