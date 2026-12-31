//! The upgrade edge of the Storage Activation on a real database (ADR 0104). The roles of
//! `0000_roles.sql` are of the cluster, so the test needs a new cluster: the container of the
//! controlled image, or the cluster of `STORYOS_TEST_UPGRADE_ADMIN_URL`, which the lane
//! `provider-activation` gives on the image of the hosted provider.

use sha2::{Digest, Sha256};
use storyos_core::TransitionOutcome;
use tokio_postgres::NoTls;
use tokio_postgres::error::SqlState;

use crate::statement_cache::Client;

use super::{
    EMBEDDED_SOURCES, EmbeddedSource, PackagedIdentity, ROUTE_CATALOG_JSON, StorageActivation,
    StorageActivationError, StorageActivationRefusal, activate_sources, identity, lf_sha256,
    packaged_identity, read_proof,
};
use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_proposal_decision::pending_proposal;
use crate::shared_tests::command_sequence_structure::{titled_chapter, titled_volume};
use crate::shared_tests::command_sequence_support::{
    run_without_foreign_keys, seed_owned_project, undo_named,
};
use crate::shared_tests::command_sequence_undo::{latest_forward, session_chapter_head};
use crate::shared_tests::postgres_container::PostgresContainer;
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::storage_ledger::write_proof;

const ADMIN_URL: &str = "STORYOS_TEST_UPGRADE_ADMIN_URL";
const OWNER: &str = "018f0000-0000-7001-8000-000000000001";
/// The first file after the last release with the Command Challenge.
const FIRST_NEW_FILE: &str = "/0022_drop_tables_that_nothing_reads.sql";
/// A new file that fails at its second statement.
const FAILING_FILE: &str =
    "CREATE TABLE storyos.upgrade_probe (probe_id integer);\nSELECT 1 / 0;\n";

#[tokio::test]
#[ignore = "run through make check"]
async fn an_active_database_of_an_earlier_package_takes_the_upgrade_edge() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let container = std::env::var(ADMIN_URL)
        .is_err()
        .then(|| PostgresContainer::start("storyos-upgrade-test"));
    let admin_url = container.as_ref().map_or_else(
        || std::env::var(ADMIN_URL).unwrap(),
        PostgresContainer::admin_url,
    );
    let first_new = EMBEDDED_SOURCES
        .iter()
        .position(|source| source.path.ends_with(FIRST_NEW_FILE))
        .unwrap();
    let earlier_files = &EMBEDDED_SOURCES[..first_new];
    let earlier = package_identity(earlier_files, ROUTE_CATALOG_JSON);
    assert_eq!(
        activate_sources(&admin_url, &earlier, earlier_files)
            .await
            .unwrap(),
        StorageActivation::Active
    );
    let admin = connect(&admin_url).await;
    let (project_id, chapter_id) = write_as_earlier_package(&admin, &admin_url, &earlier).await;
    let kept_rows = kept_rows(&admin).await;
    // One applied Undo and one conflicted Undo, each with its Admission and its Receipt, and one refusal.
    assert_eq!(kept_rows.len(), 5);
    let shape = admission_shape(&admin).await;

    refusals_keep_the_proof_and_the_ledger(&admin, &admin_url, earlier_files).await;
    a_failing_new_file_keeps_the_earlier_state(&admin, &admin_url, &earlier, earlier_files).await;

    let full = EMBEDDED_SOURCES.len();
    assert_eq!(
        activate_sources(&admin_url, &packaged_identity(), EMBEDDED_SOURCES)
            .await
            .unwrap(),
        StorageActivation::Upgraded {
            from_files: first_new,
            to_files: full
        }
    );
    assert_eq!(read_proof(&admin).await.unwrap(), Some(packaged_identity()));
    let titles: (String, String) = admin
        .query_one(
            "SELECT project.title, chapter.title
               FROM storyos.projects AS project
               JOIN storyos.manuscript_objects AS chapter USING (owner_user_id, project_id)
              WHERE project.project_id = $1::text::uuid
                AND chapter.manuscript_object_id = $2::text::uuid",
            &[&project_id, &chapter_id],
        )
        .await
        .map(|row| (row.get(0), row.get(1)))
        .unwrap();
    assert_eq!(titles, ("Empty Novel".to_owned(), "Chapter A".to_owned()));
    assert_eq!(self::kept_rows(&admin).await, kept_rows);
    the_command_challenge_is_gone(&admin, &shape).await;
    let save_key: String = admin
        .query_one(
            "SELECT outcome_kind FROM storyos.command_idempotency WHERE command_kind = 'applyAuthorEdit'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(save_key, "closed");
    let runtime = connect(&runtime_url(&admin_url)).await;
    runtime.simple_query("SELECT 1").await.unwrap();
    let (_, later_files) = EMBEDDED_SOURCES.split_at(earlier_files.len());
    let expected_files: Vec<(i64, String)> = [(1, earlier_files), (2, later_files)]
        .into_iter()
        .flat_map(|(attempt_id, files)| {
            files
                .iter()
                .map(move |source| (attempt_id, source.path.to_owned()))
        })
        .collect();
    assert_eq!(attempts_of_files(&admin).await, expected_files);
    assert_eq!(attempt_count(&admin).await, 2);
    let upgrade_phases: i64 = admin
        .query_one(
            "SELECT count(*) FROM storyos.migration_phases WHERE attempt_id = 2",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(upgrade_phases, 4);

    // A second run accepts the new identity and records no attempt.
    assert_eq!(
        activate_sources(&admin_url, &packaged_identity(), EMBEDDED_SOURCES)
            .await
            .unwrap(),
        StorageActivation::AlreadyActive
    );
    assert_eq!(attempt_count(&admin).await, 2);

    // The package of the earlier release does not have each recorded file.
    let state = ledger_state(&admin).await;
    assert_identity_mismatch(
        activate_sources(&admin_url, &earlier, earlier_files).await,
        "a recorded file that the package does not have",
    );
    assert_eq!(ledger_state(&admin).await, state);

    // The same files with another route catalog: a new attempt and a new proof, and no file row.
    let other_catalog = ROUTE_CATALOG_JSON.replacen(
        "\"operation_id\": \"getProtocolProfile\"",
        "\"operation_id\": \"getAnotherProfile\"",
        1,
    );
    assert_ne!(other_catalog, ROUTE_CATALOG_JSON);
    let other = package_identity(EMBEDDED_SOURCES, &other_catalog);
    assert_eq!(
        activate_sources(&admin_url, &other, EMBEDDED_SOURCES)
            .await
            .unwrap(),
        StorageActivation::Upgraded {
            from_files: full,
            to_files: full
        }
    );
    assert_eq!(read_proof(&admin).await.unwrap(), Some(other));
    assert_eq!(attempt_count(&admin).await, 3);
    assert_eq!(attempts_of_files(&admin).await.len(), full);
}

/// The edge of `0011` discards the Pinned Export Source of each settled export and keeps the source of each open
/// export, and the three tables that its statement reads force Row Level Security again.
#[tokio::test]
#[ignore = "run through make check"]
async fn the_edge_of_0011_discards_the_sources_of_settled_exports() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let container = std::env::var(ADMIN_URL)
        .is_err()
        .then(|| PostgresContainer::start("storyos-upgrade-test"));
    let admin_url = container.as_ref().map_or_else(
        || std::env::var(ADMIN_URL).unwrap(),
        PostgresContainer::admin_url,
    );
    let edge = EMBEDDED_SOURCES
        .iter()
        .position(|source| {
            source
                .path
                .ends_with("/0011_discard_settled_pinned_export_sources.sql")
        })
        .unwrap();
    let before = &EMBEDDED_SOURCES[..edge];
    let through = &EMBEDDED_SOURCES[..=edge];
    assert_eq!(
        activate_sources(
            &admin_url,
            &package_identity(before, ROUTE_CATALOG_JSON),
            before
        )
        .await
        .unwrap(),
        StorageActivation::Active
    );
    let admin = connect(&admin_url).await;
    let open_exports = write_settled_and_open_exports(&admin).await;

    assert_eq!(
        activate_sources(
            &admin_url,
            &package_identity(through, ROUTE_CATALOG_JSON),
            through
        )
        .await
        .unwrap(),
        StorageActivation::Upgraded {
            from_files: edge,
            to_files: edge + 1
        }
    );
    let sources: Vec<String> = admin
        .query(
            "SELECT export_id::text FROM storyos.pinned_export_sources ORDER BY export_id",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    let forced: Vec<(String, bool)> = admin
        .query(
            "SELECT relname::text, relforcerowsecurity FROM pg_catalog.pg_class
              WHERE relnamespace = 'storyos'::regnamespace
                AND relname IN ('pinned_export_sources', 'project_export_operations',
                                'human_readable_manuscript_export_operations')
              ORDER BY relname",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(0), row.get(1)))
        .collect();

    assert_eq!(sources, open_exports);
    assert_eq!(
        forced,
        [
            "human_readable_manuscript_export_operations",
            "pinned_export_sources",
            "project_export_operations",
        ]
        .map(|table| (table.to_owned(), true))
    );
}

/// Writes one Project with three archive exports and three readable exports, each with its Pinned Export Source,
/// as rows in the form of the schema before `0011`: the present store reads columns that later files add. Two of each
/// kind are settled, one ready and one failed, the two values of `settled_result`. Gives the identities of the two
/// exports that are not settled.
async fn write_settled_and_open_exports(admin: &Client) -> Vec<String> {
    let project_id = uuid::Uuid::now_v7().to_string();
    let snapshot_id = uuid::Uuid::now_v7().to_string();
    let mut statements = format!(
        "INSERT INTO storyos.users (user_id) VALUES ('{OWNER}');
         INSERT INTO storyos.projects (owner_user_id, project_id, title)
              VALUES ('{OWNER}', '{project_id}', 'Project A');"
    );
    let mut open = Vec::new();
    for (table, completeness, columns, values) in [
        (
            "project_export_operations",
            "project_export_archive",
            "command_kind, archive_profile, archive_path_profile",
            "'exportProjectArchive', 'storyos.project-export.v1',
             'storyos.archive-path.utf8-nfc-unicode-16.0.0.v1'",
        ),
        (
            "human_readable_manuscript_export_operations",
            "human_readable_manuscript",
            "command_kind, export_profile",
            "'exportHumanReadableManuscript', 'storyos.readable-export.utf8-lf.v1'",
        ),
    ] {
        for result in ["'ready'", "'failed'", "NULL"] {
            let export_id = uuid::Uuid::now_v7().to_string();
            let [admission, command, key] = [(); 3].map(|()| uuid::Uuid::now_v7());
            statements.push_str(&format!(
                "INSERT INTO storyos.{table}
                   (owner_user_id, project_id, export_id, author_command_admission_id, command_id,
                    idempotency_key, source_snapshot_id, source_activity_position, settled_result,
                    wakeup_pending, {columns})
                 VALUES ('{OWNER}', '{project_id}', '{export_id}', '{admission}', '{command}',
                         '{key}', '{snapshot_id}', 1, {result}, {result} IS NULL, {values});
                 INSERT INTO storyos.pinned_export_sources
                   (owner_user_id, project_id, export_id, source_snapshot_id, completeness_profile,
                    facts, facts_sha256)
                 VALUES ('{OWNER}', '{project_id}', '{export_id}', '{snapshot_id}', '{completeness}',
                         '{{}}', '{}');",
                "0".repeat(64)
            ));
            if result == "NULL" {
                open.push(export_id);
            }
        }
    }
    run_without_foreign_keys(admin, &statements).await;
    open.sort();
    open
}

/// Each refusal of the edge is `identity_mismatch` and changes no row of the ledger and the proof.
async fn refusals_keep_the_proof_and_the_ledger(
    admin: &Client,
    admin_url: &str,
    earlier_files: &[EmbeddedSource],
) {
    let baseline = earlier_files[1].path;
    let checksum = earlier_files[1].lf_sha256;
    let other_checksum = format!("sha256:{}", "1".repeat(64));
    let cases = [
        (
            "a recorded file with another checksum",
            format!(
                "UPDATE storyos.migration_phase_checksums SET checksum = '{other_checksum}'
                  WHERE source_path = '{baseline}'"
            ),
            format!(
                "UPDATE storyos.migration_phase_checksums SET checksum = '{checksum}'
                  WHERE source_path = '{baseline}'"
            ),
        ),
        (
            "another catalog identifier",
            "UPDATE storyos.storage_activation_proofs SET catalog_id = 'storyos.persistence.other'"
                .to_owned(),
            format!(
                "UPDATE storyos.storage_activation_proofs SET catalog_id = '{}'",
                super::CATALOG_ID
            ),
        ),
    ];
    for (case, change, restore) in cases {
        admin.batch_execute(&change).await.unwrap();
        let state = ledger_state(admin).await;
        assert_identity_mismatch(
            activate_sources(admin_url, &packaged_identity(), EMBEDDED_SOURCES).await,
            case,
        );
        assert_eq!(ledger_state(admin).await, state, "{case}");
        admin.batch_execute(&restore).await.unwrap();
    }
}

/// A failure inside a new file rolls the upgrade back, so the earlier package still starts.
async fn a_failing_new_file_keeps_the_earlier_state(
    admin: &Client,
    admin_url: &str,
    earlier: &PackagedIdentity,
    earlier_files: &[EmbeddedSource],
) {
    let mut files: Vec<EmbeddedSource> = earlier_files
        .iter()
        .map(|source| EmbeddedSource {
            path: source.path,
            lf_sha256: source.lf_sha256,
            sql: source.sql,
        })
        .collect();
    files.push(EmbeddedSource {
        path: "crates/storyos-adapter-postgres/migrations/0002_failing.sql",
        lf_sha256: Box::leak(lf_sha256(FAILING_FILE).into_boxed_str()),
        sql: FAILING_FILE,
    });
    let state = ledger_state(admin).await;
    let outcome = activate_sources(
        admin_url,
        &package_identity(&files, ROUTE_CATALOG_JSON),
        &files,
    )
    .await;
    assert!(
        matches!(
            &outcome,
            Err(StorageActivationError::Unavailable(source))
                if source
                    .downcast_ref::<tokio_postgres::Error>()
                    .and_then(tokio_postgres::Error::code)
                    == Some(&SqlState::DIVISION_BY_ZERO)
        ),
        "the second statement must fail: {outcome:?}"
    );
    assert_eq!(ledger_state(admin).await, state);
    assert_eq!(read_proof(admin).await.unwrap().as_ref(), Some(earlier));
    let probe: Option<String> = admin
        .query_one("SELECT to_regclass('storyos.upgrade_probe')::text", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(probe, None);
}

/// The shape of an Admission keeps each clause but the clauses of the Command Challenge, 0027 and 0029
/// add command kinds with the columns of a delete, and 0028 adds one alternative. No table, no index, no
/// function, and no column of an Admission names a Command Challenge.
async fn the_command_challenge_is_gone(admin: &Client, shape: &str) {
    let expected = ["IS NOT NULL", "IS NULL"]
        .iter()
        .fold(shape.to_owned(), |shape, null| {
            let clause =
                format!(" AND (challenge_consumed_at {null}) AND (challenge_expires_at {null})");
            assert!(shape.contains(&clause), "{null}");
            shape.replace(&clause, "")
        });
    let deletes = "'deleteVolume'::text";
    let expected = expected.replace(
        deletes,
        &format!(
            "{deletes}, 'refuseReplacement'::text, 'chooseReplacementPlace'::text, 'restoreManuscriptObject'::text"
        ),
    );
    let shape = admission_shape(admin).await;
    let (earlier, replacement) = shape
        .rsplit_once(" OR (((command_kind)::text = 'replaceAllMatches'::text)")
        .or_else(|| shape.split_once(" OR ((((command_kind)::text = 'replaceAllMatches'::text)"))
        .expect("0028 adds one alternative");
    assert!(
        expected.contains(earlier.trim_start_matches("CHECK (")),
        "{earlier}"
    );
    assert!(
        replacement.contains("(chapter_object_id IS NULL)"),
        "{replacement}"
    );
    let refused = admin
        .execute(
            "UPDATE storyos.author_command_admissions SET action_class = 'direct_editor_action'
              WHERE command_kind = 'createProject'",
            &[],
        )
        .await
        .unwrap_err();
    assert_eq!(refused.code(), Some(&SqlState::CHECK_VIOLATION));
    let names: Vec<String> = admin
        .query(
            "SELECT relname::text FROM pg_class
              WHERE relnamespace = 'storyos'::regnamespace AND relname ~ 'challenge'
             UNION ALL
             SELECT proname::text FROM pg_proc
              WHERE pronamespace = 'storyos'::regnamespace AND prosrc ~ 'challenge'
             UNION ALL
             SELECT attname::text FROM pg_attribute
              WHERE attrelid = 'storyos.author_command_admissions'::regclass
                AND attname ~ 'challenge'",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(names, Vec::<String>::new());
}

/// The check that gives each command kind its columns.
async fn admission_shape(admin: &Client) -> String {
    admin
        .query_one(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint
              WHERE conname = 'author_command_admissions_command_shape'",
            &[],
        )
        .await
        .unwrap()
        .get(0)
}

/// Writes the rows with the store of this package, so the database has its proof for that time. The
/// earlier schema requires a Command Challenge. It does not for that time, and then `CHALLENGE_ROWS` adds
/// the rows of that release.
async fn write_as_earlier_package(
    admin: &Client,
    admin_url: &str,
    earlier: &PackagedIdentity,
) -> (String, String) {
    const SHAPE: &str = "CONSTRAINT author_command_admissions_command_shape";
    const TRIGGER: &str = "TRIGGER author_command_admissions_create_project_challenge";
    let admissions = "ALTER TABLE storyos.author_command_admissions";
    let shape = admission_shape(admin).await;
    let relax = format!("{admissions} DROP {SHAPE}; {admissions} DISABLE {TRIGGER}");
    let restore = format!(
        "UPDATE storyos.author_command_admissions
            SET challenge_consumed_at = issued_at,
                challenge_expires_at = issued_at + interval '5 minutes'
          WHERE command_kind <> 'createProject';
         {admissions} ADD {SHAPE} {shape}; {admissions} ENABLE {TRIGGER};
         {CHALLENGE_ROWS}"
    );
    write_proof(admin, &packaged_identity()).await.unwrap();
    admin.batch_execute(&relax).await.unwrap();
    let written = write_project_with_chapter(admin, admin_url).await;
    run_without_foreign_keys(admin, &restore).await;
    write_proof(admin, earlier).await.unwrap();
    written
}

/// The Command Challenge of each Admission, one refusal of the Proposal with its unused Command Challenge, and one
/// save key with an expired one, which 0023 closes in the transaction of 0024.
const CHALLENGE_ROWS: &str = "
    INSERT INTO storyos.create_project_challenges
    SELECT owner_user_id, idempotency_key, project_id, client_session_binding_ref,
           client_session_generation, client_contract_revision, security_policy_revision, 'limit', method,
           route_template, command_schema, command_kind, canonical_command_digest,
           author_command_admission_id::text, issued_at, issued_at + interval '5 minutes', issued_at
      FROM storyos.author_command_admissions WHERE command_kind = 'createProject';
    INSERT INTO storyos.project_command_challenge_rate_guards
    SELECT DISTINCT owner_user_id, project_id, client_session_generation,
           'storyos.project-command-challenge-rate.fixed-window.v1'
      FROM storyos.author_command_admissions;
    INSERT INTO storyos.project_command_challenge_rate_windows
    SELECT owner_user_id, project_id, client_session_generation, policy_revision, '2026-12-01Z', 10
      FROM storyos.project_command_challenge_rate_guards;
    INSERT INTO storyos.command_idempotency
      (owner_user_id, project_id, command_kind, idempotency_key, canonical_command_digest)
    SELECT owner_user_id, project_id, unnest(ARRAY['acceptProposal', 'applyAuthorEdit']), gen_random_uuid(),
           'digest'
      FROM storyos.proposals;
    INSERT INTO storyos.project_command_challenges
    SELECT owner_user_id, project_id, command_kind, idempotency_key, 'binding', client_session_generation,
           'client', 'policy', 'limit', policy_revision, window_started_at, 'POST', 'route', 'schema',
           key.canonical_command_digest, idempotency_key::text, now(), now() - interval '1 hour', NULL
      FROM storyos.command_idempotency AS key
      JOIN storyos.project_command_challenge_rate_windows USING (owner_user_id, project_id)
     WHERE command_kind <> 'createProject';
    UPDATE storyos.project_command_challenges AS challenge
       SET consumed_at = challenge_consumed_at, expires_at = challenge_expires_at
      FROM storyos.author_command_admissions AS admission
     WHERE admission.idempotency_key = challenge.idempotency_key;
    INSERT INTO storyos.acceptance_refusals
      (owner_user_id, project_id, proposal_id, refusal_id, idempotency_key, correlation_id, boundary, reason,
       client_contract_revision, security_policy_revision, limit_profile_revision,
       challenge_rate_policy_revision)
    SELECT owner_user_id, project_id, proposal_id, gen_random_uuid(), idempotency_key,
           gen_random_uuid(), 'challenge', 'invalid_challenge', 'storyos.web-client.release-1.v3',
           'storyos.web-security-policy.release-1.v1', 'storyos.foundation.absolute.v1',
           challenge_rate_policy_revision
      FROM storyos.project_command_challenges JOIN storyos.proposals USING (owner_user_id, project_id)
     WHERE command_kind = 'acceptProposal'";

/// Sets the password of the runtime role and writes one Project with one Chapter through the store, and a second
/// one with a Proposal.
async fn write_project_with_chapter(admin: &Client, admin_url: &str) -> (String, String) {
    admin
        .batch_execute(&format!(
            "ALTER ROLE storyos_runtime PASSWORD 'runtime';
             INSERT INTO storyos.users (user_id) VALUES ('{OWNER}');"
        ))
        .await
        .unwrap();
    let store = PostgresProjectReader::new(runtime_url(admin_url));
    let scope = seed_owned_project(&store, OWNER, "0a01").await;
    let volume_id = titled_volume(&store, &scope, "0a02", "Volume A", 1).await;
    let chapter_id = titled_chapter(&store, &scope, "0a03", &volume_id, "Chapter A", 2).await;
    titled_chapter(&store, &scope, "0a04", &volume_id, "Chapter B", 3).await;
    let session = open_session(&store, &scope, "0a05").await;
    let head = session_chapter_head(admin, &session).await;
    let frontier = latest_forward(admin, &scope).await;
    let applied = undo_named(&store, &scope, &session, frontier, &head, "0a06").await;
    let stale = undo_named(&store, &scope, &session, frontier, &head, "0a07").await;
    assert!(matches!(applied.outcome, TransitionOutcome::Applied(_)));
    assert!(matches!(stale.outcome, TransitionOutcome::Conflicted(_)));
    pending_proposal(&store, admin, 0x0b00).await;
    (scope.project_id.as_ref().to_owned(), chapter_id)
}

/// Each Admission of an Author Undo with no Command Challenge, each of its Receipts, and each refusal of an
/// Acceptance.
async fn kept_rows(admin: &Client) -> Vec<String> {
    admin
        .query(
            "SELECT (to_jsonb(admission) - '{challenge_consumed_at,challenge_expires_at}'::text[])::text
               FROM storyos.author_command_admissions AS admission
              WHERE command_kind = 'undoLatestAuthorAction'
             UNION ALL
             SELECT to_jsonb(receipt)::text FROM storyos.domain_receipts AS receipt
              WHERE command_kind = 'undoLatestAuthorAction'
             UNION ALL
             SELECT to_jsonb(refusal)::text FROM storyos.acceptance_refusals AS refusal
             ORDER BY 1",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect()
}

/// The identity of a package with `files` and the route catalog `route_catalog`, as `build.rs`
/// derives it.
fn package_identity(files: &[EmbeddedSource], route_catalog: &str) -> PackagedIdentity {
    let chain: String = files
        .iter()
        .map(|source| format!("{}\n{}\n", source.path, source.lf_sha256))
        .collect();
    let digest = Sha256::digest(chain.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    identity(&format!("sha256:{digest}"), route_catalog)
}

/// Each row of the proof and of the three ledger tables, as one text.
async fn ledger_state(admin: &Client) -> String {
    admin
        .query_one(
            "SELECT jsonb_build_array(
                      (SELECT jsonb_agg(row_to_json(proof)) FROM storyos.storage_activation_proofs AS proof),
                      (SELECT jsonb_agg(row_to_json(attempt) ORDER BY attempt.attempt_id)
                         FROM storyos.schema_migrations AS attempt),
                      (SELECT jsonb_agg(row_to_json(phase) ORDER BY phase.attempt_id, phase.phase_id)
                         FROM storyos.migration_phases AS phase),
                      (SELECT jsonb_agg(row_to_json(file) ORDER BY file.source_path)
                         FROM storyos.migration_phase_checksums AS file)
                    )::text",
            &[],
        )
        .await
        .unwrap()
        .get(0)
}

async fn attempts_of_files(admin: &Client) -> Vec<(i64, String)> {
    admin
        .query(
            "SELECT attempt_id, source_path FROM storyos.migration_phase_checksums
              ORDER BY attempt_id, source_path",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(0), row.get(1)))
        .collect()
}

async fn attempt_count(admin: &Client) -> i64 {
    admin
        .query_one("SELECT count(*) FROM storyos.schema_migrations", &[])
        .await
        .unwrap()
        .get(0)
}

fn assert_identity_mismatch(
    outcome: Result<StorageActivation, StorageActivationError>,
    case: &str,
) {
    assert!(
        matches!(
            outcome,
            Err(StorageActivationError::Refused {
                reason: StorageActivationRefusal::IdentityMismatch
            })
        ),
        "{case}: {outcome:?}"
    );
}

/// The runtime login of the cluster, with the password that the test sets.
fn runtime_url(admin_url: &str) -> String {
    let runtime_url = admin_url.replacen("postgres:admin@", "storyos_runtime:runtime@", 1);
    assert_ne!(runtime_url, admin_url, "the form of postgres_admin_url");
    runtime_url
}

async fn connect(url: &str) -> Client {
    let (client, connection) = tokio_postgres::connect(url, NoTls).await.unwrap();
    let client = crate::statement_cache::Client::new(client);
    tokio::spawn(async move {
        let _connection_result = connection.await;
    });
    client
}
