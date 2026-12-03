//! The waits of the command record of the sequence, the error of each group of its statements
//! that starts with a write, and the refusals of a Command Challenge whose Project read goes with
//! the read of the Challenge (#2065).

use storyos_application::{Project, ProjectCommandError, SetCurrentChapterInput};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    create_volume_call, set_current_chapter_call,
};
use crate::shared_tests::command_sequence_support::{CommandCall, stores};
use crate::shared_tests::failing_write::{FAILED_WRITE, sqlstate, with_failing_write};
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted;

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_set_current_chapter_on_a_warm_connection_waits_15_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    // The first command prepares each statement on the connection.
    let warm = set_current_chapter_call(&store, /*base*/ 0x7e40).await;
    store
        .set_current_chapter(&warm.envelope, &warm.input)
        .await
        .unwrap();
    let call = set_current_chapter_call(&store, /*base*/ 0x7e60).await;

    let (settled, waits) = counted(store.set_current_chapter(&call.envelope, &call.input)).await;

    settled.unwrap();
    assert_eq!(waits, 15);
}

/// The fence state, the use of the Command Challenge, and the Project row of `call`.
async fn command_rows(admin: &Client, call: &CommandCall<SetCurrentChapterInput>) -> String {
    admin
        .query_one(
            "SELECT idempotency.outcome_kind || ' ' || (challenge.consumed_at IS NULL)::text
                    || ' ' || row_to_json(project)::text
               FROM storyos.command_idempotency AS idempotency
               JOIN storyos.project_command_challenges AS challenge
                 USING (owner_user_id, project_id, command_kind, idempotency_key)
               JOIN storyos.projects AS project USING (owner_user_id, project_id)
              WHERE idempotency.idempotency_key = $1::text::uuid",
            &[&call.envelope.challenge_binding.idempotency_key],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_expired_or_mismatched_challenge_refuses_and_keeps_each_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut mismatched = set_current_chapter_call(&store, /*base*/ 0x7e80).await;
    mismatched.envelope.nonce_digest = "sha256:nonce-of-another-challenge".to_owned();
    let expired = set_current_chapter_call(&store, /*base*/ 0x7ea0).await;
    admin
        .execute(
            "UPDATE storyos.project_command_challenges
                SET expires_at = clock_timestamp() - interval '1 second'
              WHERE idempotency_key = $1::text::uuid",
            &[&expired.envelope.challenge_binding.idempotency_key],
        )
        .await
        .unwrap();
    let before = [
        command_rows(&admin, &mismatched).await,
        command_rows(&admin, &expired).await,
    ];

    let refusals = [
        store
            .set_current_chapter(&mismatched.envelope, &mismatched.input)
            .await,
        store
            .set_current_chapter(&expired.envelope, &expired.input)
            .await,
    ]
    .map(|settled| matches!(settled, Err(ProjectCommandError::InvalidChallenge)));
    let after = [
        command_rows(&admin, &mismatched).await,
        command_rows(&admin, &expired).await,
    ];

    assert_eq!(refusals, [true, true]);
    assert_eq!(after, before);
    assert!(before.iter().all(|rows| rows.starts_with("pending true ")));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_first_write_of_a_group_of_the_command_record_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut failures = Vec::new();
    for (base, table, event, column) in [
        (
            0x7ec0,
            "storyos.project_command_challenges",
            "UPDATE",
            "idempotency_key",
        ),
        (
            0x7ee0,
            "storyos.author_command_admissions",
            "INSERT",
            "author_command_admission_id",
        ),
        (0x7f00, "storyos.domain_receipts", "INSERT", "receipt_id"),
    ] {
        let call = set_current_chapter_call(&store, base).await;
        let ids = &call.envelope.ids;
        let value = match column {
            "idempotency_key" => &call.envelope.challenge_binding.idempotency_key,
            "author_command_admission_id" => &ids.author_command_admission_id,
            _ => &ids.receipt_id,
        };
        let when = format!("NEW.{column} = '{value}'::uuid");
        let settled = with_failing_write(&admin, table, event, &when, async {
            store.set_current_chapter(&call.envelope, &call.input).await
        })
        .await;
        failures.push(match settled {
            Err(ProjectCommandError::Unavailable(source)) => sqlstate(source.as_ref()),
            other => panic!("the command must fail with a database error, got {other:?}"),
        });
    }

    assert_eq!(failures, vec![Some(FAILED_WRITE); 3]);
}

/// The Command-response Project JSON object of `project`, in the form of the Rust encoding before
/// the fence statement built it.
fn response_project_json(project: &Project) -> serde_json::Value {
    let open = match &project.current_chapter_id {
        Some(chapter_id) => serde_json::json!({
            "kind": "current_chapter",
            "current_chapter_id": chapter_id.as_ref(),
        }),
        None => serde_json::json!({ "kind": "empty" }),
    };
    serde_json::json!({
        "project_id": project.project_id.as_ref(),
        "title": project.title,
        "open": open,
    })
}

/// Whether the fence of `idempotency_key` keeps `expected` as its `response_project`.
async fn fence_keeps(admin: &Client, idempotency_key: &str, expected: &serde_json::Value) -> bool {
    admin
        .query_one(
            "SELECT response_project = $2::text::jsonb
               FROM storyos.command_idempotency WHERE idempotency_key = $1::text::uuid",
            &[&idempotency_key, &expected.to_string()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_fence_keeps_the_command_response_project_of_the_rust_encoding() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let selection = set_current_chapter_call(&store, /*base*/ 0x7f20).await;
    let volume = create_volume_call(&store, /*base*/ 0x7f40).await;

    let selected = store
        .set_current_chapter(&selection.envelope, &selection.input)
        .await
        .unwrap()
        .response;
    let created = store
        .create_volume(&volume.envelope, &volume.input)
        .await
        .unwrap()
        .response;
    let expected = [
        response_project_json(&selected),
        response_project_json(&created),
    ];

    assert_eq!(
        expected.each_ref().map(|json| json["open"]["kind"].clone()),
        ["current_chapter", "empty"].map(serde_json::Value::from)
    );
    assert!(
        fence_keeps(
            &admin,
            &selection.envelope.challenge_binding.idempotency_key,
            &expected[0]
        )
        .await
    );
    assert!(
        fence_keeps(
            &admin,
            &volume.envelope.challenge_binding.idempotency_key,
            &expected[1]
        )
        .await
    );
}
