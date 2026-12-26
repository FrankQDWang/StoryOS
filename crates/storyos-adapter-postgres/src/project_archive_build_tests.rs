use storyos_application::{
    EditorClientBinding, EditorSessionId, IssueProjectCommandChallenge, OpenEditorSession,
    ProjectId, ProjectScope, UserId, VerifiedExportArchive, claim_next_archive_export,
    complete_archive_export, create_editor_session, get_verified_export_archive,
    issue_project_command_challenge,
};
use storyos_contracts::CommandKind;
use storyos_core::{PROJECT_EXPORT_TABLES, project_export_table_path};
use tokio_postgres::NoTls;

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::{
    AUTHOR_EDIT_TEST_LOCK, author_command, bind_canonical_payload, binding,
};
use crate::shared_tests::command_sequence_support::run_without_foreign_keys;
use crate::shared_tests::project_archive_build::{export_command, zip_store_files};

const USER: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT: &str = "018f0000-0000-7001-8000-000000000002";
const RECONFIRMATION_PATH: &str = "canonical/author_command_admission_reconfirmations.json";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_project_export_table_is_a_live_table() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (client, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    let client = crate::statement_cache::Client::new(client);
    tokio::spawn(async move {
        let _ = connection.await;
    });
    let live: std::collections::BTreeSet<String> = client
        .query(
            "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'storyos'",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();

    let missing: Vec<&str> = PROJECT_EXPORT_TABLES
        .iter()
        .map(|table| table.name)
        .filter(|name| !live.contains(*name))
        .collect();
    assert_eq!(missing, Vec::<&str>::new());

    let listed = |name: &str| PROJECT_EXPORT_TABLES.iter().any(|table| table.name == name);
    assert!(live.contains("tool_registration_revisions") && !listed("tool_registration_revisions"));
    // The archive does not hold the Embedding Attempts of the Project (ADR 0095).
    assert!(live.contains("embedding_attempts") && !listed("embedding_attempts"));
    // StoryOS builds the passage vectors again from the Chapters, so the archive does not hold
    // them or their index work (ADR 0095).
    for rebuilt in ["passage_index_work", "passage_vectors"] {
        assert!(live.contains(rebuilt) && !listed(rebuilt));
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn project_export_packs_and_reloads_requires_reconfirmation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let store = PostgresProjectReader::new(&runtime_url);
    let scope = ProjectScope::new(UserId::new(USER), ProjectId::new(PROJECT));
    let session_key = "018f0000-0000-7001-8000-000000000981";
    let session_nonce_digest = "sha256:session-export-reconfirm";
    let session_binding = binding(
        &scope,
        CommandKind::CreateEditorSession.as_str(),
        "/api/v1/projects/{project_id}/editor-sessions",
        "storyos.command.create-editor-session.request.v1",
        session_key,
    );
    issue_project_command_challenge(
        &store,
        &IssueProjectCommandChallenge {
            binding: session_binding.clone(),
            nonce: "session-nonce-export-reconfirm".to_owned(),
            nonce_digest: session_nonce_digest.to_owned(),
            earlier_revision_nonces: Vec::new(),
        },
    )
    .await
    .unwrap();
    let editor_session_id = "018f0000-0000-7001-8000-000000000982";
    let snapshot_id = "018f0000-0000-7001-8000-000000000983";
    create_editor_session(
        &store,
        &OpenEditorSession {
            project_scope: scope.clone(),
            editor_session_id: EditorSessionId::new(editor_session_id),
            snapshot_id: snapshot_id.to_owned(),
            client_binding: EditorClientBinding {
                binding_ref: "binding:author-edit".to_owned(),
                session_generation: 1,
                client_contract_revision: "storyos.web-client.release-1.v1".to_owned(),
                security_policy_revision: "storyos.web-security-policy.release-1.v1".to_owned(),
            },
            challenge_binding: session_binding,
            nonce_digest: session_nonce_digest.to_owned(),
        },
    )
    .await
    .unwrap();
    let mut command = author_command(
        &scope,
        editor_session_id,
        "018f0000-0000-7001-8000-000000000884",
        "88",
    );
    // The save has a conflict, so it writes only its Admission and its Receipt.
    command.expected_proposal_head_revision_ids = vec![uuid::Uuid::now_v7().to_string()];
    command.observed_ownership_partition = "mixed".to_owned();
    bind_canonical_payload(&mut command);
    store.apply_author_edit(&command).await.unwrap();
    let (admin, connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    let mut admin = crate::statement_cache::Client::new(admin);
    tokio::spawn(async move {
        let _ = connection.await;
    });
    // An Admission of an earlier release that had no Receipt has a reconfirmation in its place.
    run_without_foreign_keys(
        &admin,
        &format!(
            "INSERT INTO storyos.author_command_admission_reconfirmations
               (owner_user_id, project_id, author_command_admission_id, command_id,
                reconfirmation_reason)
             VALUES ('{USER}', '{PROJECT}', '{}', '{}', 'direct_edit_intent_unrecoverable');
             DELETE FROM storyos.author_command_admission_settlements
              WHERE author_command_admission_id = '{}'",
            command.ids.author_command_admission_id,
            command.ids.command_id,
            command.ids.author_command_admission_id
        ),
    )
    .await;

    let (export, input) = export_command(&scope, "9e");
    issue_project_command_challenge(
        &store,
        &IssueProjectCommandChallenge {
            binding: export.challenge_binding.clone(),
            nonce: "nonce-export-reconfirm".to_owned(),
            nonce_digest: export.nonce_digest.clone(),
            earlier_revision_nonces: Vec::new(),
        },
    )
    .await
    .unwrap();
    store.export_project_archive(&export, &input).await.unwrap();
    let claimed = claim_next_archive_export(&store)
        .await
        .unwrap()
        .expect("the admitted archive must be claimable");
    complete_archive_export(&store, &claimed).await.unwrap();
    let VerifiedExportArchive::Ready(zip_bytes) =
        get_verified_export_archive(&store, &scope, &input.export_id)
            .await
            .unwrap()
    else {
        panic!("Project Export must return verified ZIP bytes");
    };
    let files = zip_store_files(&zip_bytes);
    let paths: Vec<&str> = files.iter().map(|(path, _)| path.as_str()).collect();
    let mut table_paths: Vec<String> = PROJECT_EXPORT_TABLES
        .iter()
        .map(|table| project_export_table_path(table.name))
        .collect();
    table_paths.sort_by(|left, right| left.as_bytes().cmp(right.as_bytes()));
    assert_eq!(paths, table_paths);
    assert!(
        !paths.iter().any(|path| path.contains("challenge")),
        "challenge secrets must stay out of the archive: {paths:?}"
    );
    let packed = files
        .iter()
        .find(|(path, _)| path == RECONFIRMATION_PATH)
        .map(|(_, bytes)| bytes.clone())
        .expect("the archive must pack Reconfirmation evidence");
    let rows: Vec<serde_json::Value> = serde_json::from_slice(&packed).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["owner_user_id"], USER);
    assert_eq!(rows[0]["project_id"], PROJECT);
    assert_eq!(
        rows[0]["author_command_admission_id"],
        command.ids.author_command_admission_id
    );
    assert_eq!(rows[0]["command_id"], command.ids.command_id);
    assert_eq!(
        rows[0]["reconfirmation_reason"],
        "direct_edit_intent_unrecoverable"
    );
    assert!(rows[0]["settled_at"].is_string());

    admin
        .execute(
            "DELETE FROM storyos.author_command_admission_reconfirmations
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND author_command_admission_id = $3::text::uuid",
            &[&USER, &PROJECT, &command.ids.author_command_admission_id],
        )
        .await
        .unwrap();
    admin
        .execute(
            "INSERT INTO storyos.author_command_admission_reconfirmations
             SELECT *
               FROM jsonb_populate_recordset(
                      NULL::storyos.author_command_admission_reconfirmations,
                      $1::text::jsonb
                    )",
            &[&std::str::from_utf8(&packed).unwrap()],
        )
        .await
        .unwrap();
    let reloaded: String = admin
        .query_one(
            "SELECT reconfirmation_reason FROM storyos.author_command_admission_reconfirmations
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND author_command_admission_id = $3::text::uuid",
            &[&USER, &PROJECT, &command.ids.author_command_admission_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    assert_eq!(reloaded, "direct_edit_intent_unrecoverable");

    let cleanup = admin.transaction().await.unwrap();
    cleanup
        .batch_execute("SET CONSTRAINTS ALL DEFERRED")
        .await
        .unwrap();
    for table in [
        "project_export_entries",
        "project_export_manifests",
        "project_export_operations",
        "pinned_export_sources",
        "project_activity_events",
        "project_activity_event_payloads",
        "author_command_admission_reconfirmations",
        "author_command_admission_settlements",
        "domain_receipts",
        "author_command_admissions",
    ] {
        cleanup
            .execute(
                &format!(
                    "DELETE FROM storyos.{table}
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid"
                ),
                &[&USER, &PROJECT],
            )
            .await
            .unwrap();
    }
    cleanup
        .execute(
            "DELETE FROM storyos.editor_session_base_snapshots
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND editor_session_id = $3::text::uuid",
            &[&USER, &PROJECT, &editor_session_id],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.editor_sessions
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND editor_session_id = $3::text::uuid",
            &[&USER, &PROJECT, &editor_session_id],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.project_snapshots
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND snapshot_id = $3::text::uuid",
            &[&USER, &PROJECT, &snapshot_id],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.project_command_challenges
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[&USER, &PROJECT],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.command_idempotency
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[&USER, &PROJECT],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.project_command_challenge_rate_windows
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND client_session_generation = 1",
            &[&USER, &PROJECT],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.project_command_challenge_rate_guards
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND client_session_generation = 1",
            &[&USER, &PROJECT],
        )
        .await
        .unwrap();
    cleanup
        .execute(
            "DELETE FROM storyos.scope_counters
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[&USER, &PROJECT],
        )
        .await
        .unwrap();
    cleanup.commit().await.unwrap();
}
