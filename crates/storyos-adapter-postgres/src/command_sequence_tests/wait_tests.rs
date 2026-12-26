//! The waits of the command record of the sequence, the error of each group of its statements
//! that starts with a write, and the keys that the claim of a command meets (#2065).

use storyos_application::{
    AuthorEditSettlementEffect, ChapterId, CreateProjectError, EditorSessionError, Project,
    ProjectCommandError, ProjectId, UpdateChapterInput, create_editor_session, create_project,
};
use storyos_core::TransitionOutcome;

use crate::create_agent_run_tests::{named_store, wait_for_row_lock_of};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{ACCEPT_PROPOSAL, acceptable_proposal};
use crate::shared_tests::command_sequence_proposal_decision::reject_proposal_operations_call;
use crate::shared_tests::command_sequence_structure::{
    UPDATE_CHAPTER, create_volume_call, set_current_chapter_call, update_chapter_call,
};
use crate::shared_tests::command_sequence_support::{
    create_project_command, create_project_issue, issued, seed_project, stores, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::create_volume_authority::{NamedEdit, named_edit_command};
use crate::shared_tests::failing_write::{FAILED_WRITE, sqlstate, with_failing_write};
use crate::shared_tests::set_current_chapter_authority::open_session_request;
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted;

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_on_a_warm_connection_has_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The first command of each kind prepares each statement on the connection.
    let mut waits = [0; 4];
    for (at, base) in [0x7e40, 0x7e60].into_iter().enumerate() {
        let call = set_current_chapter_call(&store, base).await;
        let (settled, count) =
            counted(store.set_current_chapter(&call.envelope, &call.input)).await;
        settled.unwrap();
        waits[0] = count;
        let base = [0x1360, 0x14a0][at];
        let (scope, input, _) = acceptable_proposal(&store, &admin, base).await;
        let call = issued(&store, &scope, base + 9, &ACCEPT_PROPOSAL, input).await;
        let (settled, count) = counted(store.accept_proposal(&call.envelope, &call.input)).await;
        settled.unwrap();
        waits[1] = count;
        let base = [0x1380, 0x14c0][at];
        let call = reject_proposal_operations_call(&store, &admin, base).await;
        let (settled, count) =
            counted(store.reject_proposal_operations(&call.envelope, &call.input)).await;
        settled.unwrap();
        waits[2] = count;
        let call = update_chapter_call(&store, [0x13e0, 0x14e0][at]).await;
        let (settled, count) = counted(store.update_chapter(&call.envelope, &call.input)).await;
        settled.unwrap();
        waits[3] = count;
    }

    // The change of the Current Chapter, the Acceptance, the Rejection, and the rename.
    assert_eq!(waits, [11, 13, 11, 13]);
}

/// A rename and a save of one Project run at the same time, in each order. The first one holds the
/// Project at its write of the counters, and the second one waits there. Each one applies.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_and_a_save_of_one_project_at_the_same_time_both_apply() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL").unwrap();
    for (base, save_is_first) in [(0x16e0, true), (0x17e0, false)] {
        let (scope, chapter, _, _, session) = two_chapter_writer(&store, base).await;
        let head = session_chapter_head(&admin, &session).await;
        let suffix = format!("{:04x}", base + 9);
        let edit = NamedEdit {
            editor_session_id: &session,
            chapter_id: &chapter,
            expected_revision_id: &head,
            suffix: &suffix,
            local_intent_sequence: 1,
            text: "x",
            proposal_target: None,
        };
        let save = named_edit_command(&store, &scope, edit).await;
        let input = UpdateChapterInput {
            chapter_id: ChapterId::new(&chapter),
            title: "Renamed".to_owned(),
            order: 1,
            expected_tree_revision: 4,
        };
        let rename = issued(&store, &scope, base + 10, &UPDATE_CHAPTER, input).await;
        let (_, gate) = stores().await;
        let project_id = scope.project_id.as_ref();
        let counters = format!("storyos.scope_counters WHERE project_id = '{project_id}'");
        gate.batch_execute(&format!("BEGIN; SELECT 1 FROM {counters} FOR UPDATE"))
            .await
            .unwrap();
        let gate_pid = gate
            .query_one("SELECT pg_backend_pid()", &[])
            .await
            .unwrap();
        let names = ["storyos_one_save", "storyos_one_rename"];
        let [save_store, rename_store] = names.map(|name| named_store(&runtime_url, name));
        let [first, second] = if save_is_first {
            names
        } else {
            [names[1], names[0]]
        };
        let (second_starts, start) = tokio::sync::watch::channel(false);
        let turn = async |is_first: bool| {
            if !is_first {
                start.clone().wait_for(|starts| *starts).await.unwrap();
            }
        };

        let (saved, renamed, ()) = tokio::join!(
            async {
                turn(save_is_first).await;
                save_store.apply_author_edit(&save).await
            },
            async {
                turn(!save_is_first).await;
                rename_store
                    .update_chapter(&rename.envelope, &rename.input)
                    .await
            },
            async {
                let counters = "storyos.scope_counters";
                let holder = gate_pid.get(/*idx*/ 0);
                let first_pid = wait_for_row_lock_of(&admin, first, holder, counters).await;
                second_starts.send(true).unwrap();
                wait_for_row_lock_of(&admin, second, first_pid, "storyos.projects").await;
                gate.batch_execute("ROLLBACK").await.unwrap();
            },
        );

        assert!(
            matches!(
                saved.unwrap().effect,
                AuthorEditSettlementEffect::AuthoritativeApplied { .. }
            ),
            "the save, first: {save_is_first}"
        );
        assert!(
            matches!(renamed.unwrap().outcome, TransitionOutcome::Applied(_)),
            "the rename, save first: {save_is_first}"
        );
    }
}

/// A pending key of an old page had a Command Challenge and has no effect, so its command applies.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_applies_with_the_pending_key_of_an_old_challenge() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = set_current_chapter_call(&store, /*base*/ 0x7e80).await;
    let binding = &call.envelope.challenge_binding;
    admin
        .execute(
            "INSERT INTO storyos.command_idempotency
               (owner_user_id, project_id, command_kind, idempotency_key, canonical_command_digest)
             VALUES ($1::text::uuid, $2::text::uuid, $3, $4::text::uuid, $5)",
            &[
                &binding.project_scope.owner_user_id.as_ref(),
                &binding.project_scope.project_id.as_ref(),
                &binding.command_kind,
                &binding.idempotency_key,
                &binding.canonical_command_digest,
            ],
        )
        .await
        .unwrap();
    let mut missing = set_current_chapter_call(&store, /*base*/ 0x7ea0).await;
    missing.envelope.project_scope.project_id =
        ProjectId::new("018f0000-0000-7001-8000-00000000ffff");

    let settled = store.set_current_chapter(&call.envelope, &call.input).await;
    let refused = store
        .set_current_chapter(&missing.envelope, &missing.input)
        .await;

    assert!(settled.is_ok());
    assert!(matches!(refused, Err(ProjectCommandError::MissingProject)));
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
            "storyos.command_idempotency",
            "INSERT",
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

/// The claims of `createProject` and `createEditorSession` have statements of their own.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_claim_of_a_project_or_of_an_editor_session_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let binding = create_project_issue(
        "018f0000-0000-7001-8000-000000000001",
        "018f0000-0000-7001-8000-0000000015e0",
        "15e0",
    );
    let project = create_project_command(binding.clone(), "15e1");
    let scope = seed_project(&store, "16c0").await;
    let session = open_session_request(&store, &scope, "16c1").await;
    let when = format!("NEW.idempotency_key = '{}'::uuid", binding.idempotency_key);
    let refused_project = with_failing_write(
        &admin,
        "storyos.create_project_idempotency",
        "INSERT",
        &when,
        create_project(&store, &project),
    )
    .await;
    let key = &session.challenge_binding.idempotency_key;
    let refused_session = with_failing_write(
        &admin,
        "storyos.command_idempotency",
        "INSERT",
        &format!("NEW.idempotency_key = '{key}'::uuid"),
        create_editor_session(&store, &session),
    )
    .await;
    let rows = admin
        .query_one(
            "SELECT (SELECT count(*) FROM storyos.projects WHERE project_id = $1::text::uuid),
                    (SELECT count(*) FROM storyos.editor_sessions
                      WHERE project_id = $2::text::uuid)",
            &[
                &project.project_scope.project_id.as_ref(),
                &scope.project_id.as_ref(),
            ],
        )
        .await
        .unwrap();

    let failures = [
        match refused_project {
            Err(CreateProjectError::Unavailable(source)) => sqlstate(source.as_ref()),
            other => panic!("the claim must fail with a database error, got {other:?}"),
        },
        match refused_session {
            Err(EditorSessionError::Unavailable(source)) => sqlstate(source.as_ref()),
            other => panic!("the claim must fail with a database error, got {other:?}"),
        },
    ];
    assert_eq!(failures, [Some(FAILED_WRITE), Some(FAILED_WRITE)]);
    assert_eq!((rows.get::<_, i64>(0), rows.get::<_, i64>(1)), (0, 0));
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
    let selection = set_current_chapter_call(&store, /*base*/ 0x1220).await;
    let volume = create_volume_call(&store, /*base*/ 0x1240).await;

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
