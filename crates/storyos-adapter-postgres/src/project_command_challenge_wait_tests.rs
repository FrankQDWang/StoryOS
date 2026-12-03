//! The waits of one Command Challenge issue on a warm connection, and the error of each group of
//! its statements that starts with a write (#2065).

use storyos_application::{
    IssueProjectCommandChallenge, ProjectCommandChallenge, UserId, issue_project_command_challenge,
};
use storyos_contracts::CommandKind;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::failing_write::{FAILED_WRITE, sqlstate, with_failing_write};
use crate::statement_cache::waits::counted;

const USER_A: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT_A: &str = "018f0000-0000-7001-8000-000000000002";

fn store() -> PostgresProjectReader {
    PostgresProjectReader {
        challenge_rate_clock_unix_seconds: Some(2_065_000),
        ..PostgresProjectReader::new(
            std::env::var("STORYOS_TEST_DATABASE_URL")
                .expect("run through scripts/verify-project-scope.sh"),
        )
    }
}

/// The request `index` of the client session generation `206_500 + index`.
fn request(index: u64) -> IssueProjectCommandChallenge {
    IssueProjectCommandChallenge {
        binding: ProjectCommandChallengeBinding {
            project_scope: ProjectScope::new(UserId::new(USER_A), ProjectId::new(PROJECT_A)),
            client_session_binding_digest: "sha256:session-a".to_owned(),
            client_session_generation: 206_500 + index,
            client_contract_revision: "storyos.web-client.release-1.v1".to_owned(),
            security_policy_revision: "storyos.web-security-policy.release-1.v1".to_owned(),
            limit_profile_revision: "storyos.foundation.absolute.v1".to_owned(),
            challenge_rate_policy_revision:
                "storyos.project-command-challenge-rate.fixed-window.v1".to_owned(),
            method: "PATCH".to_owned(),
            route_template: "/api/v1/projects/{project_id}".to_owned(),
            command_schema: "storyos.command.update-project.request.v1".to_owned(),
            command_kind: CommandKind::UpdateProject.as_str().to_owned(),
            canonical_command_digest: format!(
                "sha256:storyos.command.updateProject.jcs.v1:{}",
                "b".repeat(64)
            ),
            idempotency_key: idempotency_key(index),
        },
        nonce: format!("opaque-wait-nonce-{index}"),
        nonce_digest: format!("sha256:wait-nonce-{index}"),
        earlier_revision_nonces: Vec::new(),
    }
}

fn idempotency_key(index: u64) -> String {
    format!("018f0000-0000-7001-8000-0020650{index:05}")
}

/// The Storage Activation proof read and the issue of `request`: the store work of one Command
/// Challenge request.
async fn store_work(
    store: &PostgresProjectReader,
    request: &IssueProjectCommandChallenge,
) -> Result<ProjectCommandChallenge, ProjectCommandChallengeError> {
    store
        .require_release1_storage_activation_proof()
        .await
        .unwrap();
    issue_project_command_challenge(store, request).await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_store_work_of_one_challenge_on_a_warm_connection_waits_7_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let store = store();
    // The first request prepares each statement on the connection.
    store_work(&store, &request(1)).await.unwrap();

    let (first, first_waits) = counted(store_work(&store, &request(2))).await;
    let (repeated, repeated_waits) = counted(store_work(&store, &request(2))).await;

    assert_eq!(repeated.unwrap(), first.unwrap());
    assert_eq!((first_waits, repeated_waits), (7, 5));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_first_write_of_a_group_of_the_issue_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_runtime, admin) = stores().await;
    let store = store();
    // The repeated request of index 7 inserts its Challenge as the first statement of its group.
    store_work(&store, &request(7)).await.unwrap();
    let generation = |index: u64| format!("NEW.client_session_generation = {}", 206_500 + index);
    let key = |index: u64| format!("NEW.idempotency_key = '{}'::uuid", idempotency_key(index));
    let groups = [
        ("storyos.command_idempotency", "INSERT", key(3), 3),
        (
            "storyos.project_command_challenge_rate_guards",
            "INSERT",
            generation(4),
            4,
        ),
        (
            "storyos.project_command_challenge_rate_windows",
            "INSERT",
            generation(5),
            5,
        ),
        (
            "storyos.project_command_challenge_rate_windows",
            "UPDATE",
            generation(6),
            6,
        ),
        ("storyos.project_command_challenges", "INSERT", key(7), 7),
    ];

    let mut failures = Vec::new();
    for (table, event, when, index) in groups {
        let issued = with_failing_write(&admin, table, event, &when, async {
            issue_project_command_challenge(&store, &request(index)).await
        })
        .await;
        failures.push(match issued {
            Err(ProjectCommandChallengeError::Unavailable(source)) => sqlstate(source.as_ref()),
            other => panic!("the issue must fail with a database error, got {other:?}"),
        });
    }

    assert_eq!(failures, vec![Some(FAILED_WRITE); 5]);
}
