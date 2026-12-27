use storyos_application::{EditorSessionError, EditorSessionId, OpenEditorSession, ProjectId};
use tokio_postgres::NoTls;

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};
use crate::shared_tests::set_current_chapter_authority::{open_session_request, seed_two_chapters};

const OWNER: &str = "018f0000-0000-7001-8000-000000000001";

fn store() -> PostgresProjectReader {
    PostgresProjectReader::new(
        std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
    )
}

/// The request of an exact retry: the same idempotency key with new Server identities.
fn exact_retry(request: &OpenEditorSession, suffix: &str) -> OpenEditorSession {
    OpenEditorSession {
        editor_session_id: EditorSessionId::new(format!(
            "018f0000-0000-7001-8000-00000001{suffix}"
        )),
        snapshot_id: format!("018f0000-0000-7001-8000-00000002{suffix}"),
        ..request.clone()
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_after_an_author_edit_returns_the_first_editor_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let store = store();
    let (scope, _volume_id, chapter_a, _chapter_b) =
        seed_two_chapters(&store, OWNER, "e120", "e121", "e122", "e123").await;
    let request = open_session_request(&store, &scope, "e124").await;
    let first = store.create_editor_session(&request).await.unwrap();
    apply_named_edit(
        &store,
        &scope,
        NamedEdit {
            editor_session_id: request.editor_session_id.as_ref(),
            chapter_id: &chapter_a,
            expected_revision_id: &first.base_snapshot.authoritative_revision_id,
            suffix: "e125",
            local_intent_sequence: 1,
            text: "Keep this sentence.",
            proposal_target: None,
        },
    )
    .await;
    assert_eq!(
        store
            .create_editor_session(&exact_retry(&request, "e126"))
            .await
            .unwrap(),
        first
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_separates_a_pre_capture_fence_from_a_damaged_acknowledgement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let store = store();
    let (admin, connection) = tokio_postgres::connect(
        &std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
        NoTls,
    )
    .await
    .unwrap();
    let admin = crate::statement_cache::Client::new(admin);
    tokio::spawn(connection);
    let (scope, ..) = seed_two_chapters(&store, OWNER, "e130", "e131", "e132", "e133").await;
    let request = open_session_request(&store, &scope, "e134").await;
    store.create_editor_session(&request).await.unwrap();
    let key = &request.command_binding.idempotency_key;
    let mut observed = Vec::new();
    for (evidence, suffix) in [("NULL", "e135"), ("'{}'::jsonb", "e136")] {
        admin
            .batch_execute(&format!(
                "UPDATE storyos.command_idempotency SET response_editor_session = {evidence}
                  WHERE idempotency_key = '{key}'"
            ))
            .await
            .unwrap();
        observed.push(
            match store
                .create_editor_session(&exact_retry(&request, suffix))
                .await
            {
                Err(EditorSessionError::HistoricalAcknowledgementUnavailable) => "pre-capture",
                Err(EditorSessionError::Unavailable(_)) => "damaged",
                other => panic!("the replay must fail on this evidence, got {other:?}"),
            },
        );
    }
    assert_eq!(observed, vec!["pre-capture", "damaged"]);
}

/// The store refuses each request that its command binding does not describe, and it opens nothing.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_binding_of_another_client_opens_no_editor_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let store = store();
    let (scope, ..) = seed_two_chapters(&store, OWNER, "24e0", "24e1", "24e2", "24e3").await;
    let request = open_session_request(&store, &scope, "24e4").await;
    let faults: [fn(&mut OpenEditorSession); 5] = [
        |request| {
            request.command_binding.project_scope.project_id =
                ProjectId::new("018f0000-0000-7001-8000-0000000024e5");
        },
        |request| {
            request
                .command_binding
                .client_session_binding_digest
                .push('0')
        },
        |request| request.command_binding.client_session_generation += 1,
        |request| request.command_binding.client_contract_revision.push('0'),
        |request| request.command_binding.security_policy_revision.push('0'),
    ];
    for (index, fault) in faults.into_iter().enumerate() {
        let mut wrong = request.clone();
        fault(&mut wrong);
        let refused = store.create_editor_session(&wrong).await;
        assert!(
            matches!(refused, Err(EditorSessionError::BindingConflict)),
            "{index}: {refused:?}"
        );
    }
    let opened = store.create_editor_session(&request).await.unwrap();
    assert_eq!(opened.editor_session_id, request.editor_session_id);
}
