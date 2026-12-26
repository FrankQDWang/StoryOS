//! Migration 0023 on a database of the newest release before it: each save key whose save did not
//! apply and must not apply later is closed, and each other key stays (ADR 0163).

use crate::recovery_visibility_proof_tests::open_isolated_proof;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::run_without_foreign_keys;

const MIGRATION: &str = "0023_admit_with_no_command_challenge.sql";
const OWNER: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT: &str = "018f0000-0000-7001-8000-000000000002";
const RECEIPT: &str = "018f0000-0000-7001-8000-000000000009";

/// The command kind, the outcome kind, and the result reference of a key, the time to the end of its
/// unused Command Challenge, and the outcome kind and the result reference after the migration.
type Case = (
    &'static str,
    &'static str,
    Option<&'static str>,
    Option<&'static str>,
    (&'static str, Option<&'static str>),
);
const CASES: [Case; 6] = [
    // An open Admission of a save.
    (
        "applyAuthorEdit",
        "in_progress",
        None,
        None,
        ("closed", None),
    ),
    (
        "applyAuthorEdit",
        "settled",
        Some("requires_reconfirmation"),
        None,
        ("closed", None),
    ),
    // The close of before.
    (
        "applyAuthorEdit",
        "pending",
        None,
        Some("-1 hour"),
        ("closed", None),
    ),
    (
        "applyAuthorEdit",
        "pending",
        None,
        Some("5 minutes"),
        ("pending", None),
    ),
    (
        "applyAuthorEdit",
        "settled",
        Some(RECEIPT),
        None,
        ("settled", Some(RECEIPT)),
    ),
    (
        "updateProject",
        "pending",
        None,
        Some("-1 hour"),
        ("pending", None),
    ),
];

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn migration_0023_closes_the_save_keys_that_can_have_no_effect() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_isolated, _store, admin) =
        open_isolated_proof("storyos_no_command_challenge", Some(MIGRATION)).await;
    let text = |value: Option<&str>| value.map_or("NULL".to_owned(), |value| format!("'{value}'"));
    let mut statements = String::new();
    for (index, (command, outcome, reference, end, _)) in CASES.into_iter().enumerate() {
        let key = format!("018f0000-0000-7001-8000-0000000023{index:02}");
        statements.push_str(&format!(
            "INSERT INTO storyos.command_idempotency
               (owner_user_id, project_id, command_kind, idempotency_key,
                canonical_command_digest, outcome_kind, result_reference)
             VALUES ('{OWNER}', '{PROJECT}', '{command}', '{key}', 'digest', '{outcome}', {});",
            text(reference)
        ));
        if let Some(end) = end {
            statements.push_str(&format!(
                "INSERT INTO storyos.project_command_challenges
                   (owner_user_id, project_id, command_kind, idempotency_key,
                    client_session_binding_digest, client_session_generation,
                    client_contract_revision, security_policy_revision, limit_profile_revision,
                    challenge_rate_policy_revision, challenge_rate_window_started_at, method,
                    route_template, command_schema, canonical_command_digest, nonce_digest,
                    expires_at)
                 VALUES ('{OWNER}', '{PROJECT}', '{command}', '{key}', 'binding', 1, 'client',
                         'security', 'limit', 'rate', now(), 'POST', 'route', 'schema', 'digest',
                         'nonce {index}', now() + interval '{end}');"
            ));
        }
    }
    run_without_foreign_keys(&admin, &statements).await;
    for source in crate::storage_activation::EMBEDDED_SOURCES
        .iter()
        .skip_while(|source| !source.path.ends_with(MIGRATION))
    {
        admin
            .batch_execute(&format!("BEGIN;\n{}\nCOMMIT;", source.sql))
            .await
            .unwrap();
    }

    let keys: Vec<(String, Option<String>)> = admin
        .query(
            "SELECT outcome_kind, result_reference FROM storyos.command_idempotency
              WHERE canonical_command_digest = 'digest' ORDER BY idempotency_key",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect();
    let expected =
        CASES.map(|(.., (outcome, reference))| (outcome.to_owned(), reference.map(str::to_owned)));
    assert_eq!(keys, expected);
    let forced: Vec<bool> = admin
        .query(
            "SELECT relforcerowsecurity FROM pg_class
              WHERE relnamespace = 'storyos'::regnamespace
                AND relname IN ('command_idempotency', 'project_command_challenges')",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
    assert_eq!(forced, [true, true]);
}
