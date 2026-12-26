use serde_json::json;
use storyos_core::{
    ContractDifference, EXA_TOOL_REGISTRATION, ToolCallRefusal, ToolRegistration,
    ToolRegistrationLifecycle,
};

use super::quarantine_revision;
use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;

const PINNED: ToolRegistration = ToolRegistration {
    revision: "018f0000-0000-7001-8000-0000000e0f01",
    ..EXA_TOOL_REGISTRATION
};
const SUCCESSOR: ToolRegistration = ToolRegistration {
    revision: "018f0000-0000-7001-8000-0000000e0f02",
    ..EXA_TOOL_REGISTRATION
};

/// Inserts the revision in one transaction, as the binding of a research offer does.
async fn insert(store: &PostgresProjectReader, registration: &ToolRegistration) {
    let client = store.connect().await.unwrap();
    client.batch_execute("BEGIN").await.unwrap();
    super::insert_registration_rows(&client, registration)
        .await
        .unwrap();
    client.batch_execute("COMMIT").await.unwrap();
}

/// The quarantine of the Tool Gateway on Tool Contract Drift. The result is the number of changed
/// rows.
async fn quarantine(
    store: &PostgresProjectReader,
    revision: &str,
    differences: &[ContractDifference],
) -> u64 {
    let client = store.connect().await.unwrap();
    let differences = serde_json::to_value(differences).unwrap();
    quarantine_revision(&client, revision, &differences)
        .await
        .unwrap()
}

/// The lifecycle of a stored revision. `None` is an unknown revision.
async fn lifecycle(
    store: &PostgresProjectReader,
    revision: &str,
) -> Option<ToolRegistrationLifecycle> {
    store
        .connect()
        .await
        .unwrap()
        .query_opt(
            "SELECT lifecycle FROM storyos.tool_registration_revisions
              WHERE tool_registration_revision = $1::text::uuid",
            &[&revision],
        )
        .await
        .unwrap()
        .map(|row| ToolRegistrationLifecycle::parse(row.get(/*idx*/ 0)).unwrap())
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn drift_quarantines_one_revision_once_and_a_new_revision_carries_no_authority_from_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    insert(&store, &PINNED).await;
    insert(&store, &PINNED).await;
    let drift = [ContractDifference::ToolRemoved {
        tool: "web_fetch_exa".to_owned(),
    }];
    let later = [ContractDifference::ServerName {
        pinned: "exa-search-server".to_owned(),
        observed: "other-server".to_owned(),
    }];

    let first = quarantine(&store, PINNED.revision, &drift).await;
    let second = quarantine(&store, PINNED.revision, &later).await;
    insert(&store, &SUCCESSOR).await;
    let pinned = lifecycle(&store, PINNED.revision).await.unwrap();
    let record = json_of(
        &admin,
        "SELECT quarantine_differences::text FROM storyos.tool_registration_revisions
              WHERE tool_registration_revision = $1::text::uuid",
        &[&PINNED.revision],
    )
    .await;

    // The first drift quarantines the revision. A later drift does not change it.
    assert_eq!((first, second), (1, 0));
    assert_eq!(
        record,
        json!([{"kind": "tool_removed", "tool": "web_fetch_exa"}])
    );
    assert_eq!(
        pinned.admit_new_tool_call().map_err(ToolCallRefusal::code),
        Err("tool_registration_unavailable")
    );
    assert_eq!(
        lifecycle(&store, SUCCESSOR.revision).await,
        Some(ToolRegistrationLifecycle::Active)
    );
    assert_eq!(
        quarantine(&store, "018f0000-0000-7001-8000-0000000e0f03", &drift).await,
        0
    );
    assert_eq!(
        lifecycle(&store, "018f0000-0000-7001-8000-0000000e0f03").await,
        None
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_runtime_role_never_reactivates_or_edits_a_registration_revision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    const REVISION: ToolRegistration = ToolRegistration {
        revision: "018f0000-0000-7001-8000-0000000e0f04",
        ..EXA_TOOL_REGISTRATION
    };
    insert(&store, &REVISION).await;
    let drift = [ContractDifference::ProtocolRevision {
        pinned: "2025-11-25".to_owned(),
        observed: "2026-06-18".to_owned(),
    }];
    quarantine(&store, REVISION.revision, &drift).await;
    let client = store.connect().await.unwrap();

    let reactivated = client
        .execute(
            "UPDATE storyos.tool_registration_revisions
                SET lifecycle = 'active', quarantine_differences = NULL, quarantined_at = NULL
              WHERE tool_registration_revision = $1::text::uuid",
            &[&REVISION.revision],
        )
        .await
        .unwrap();
    let identity_edit = client
        .execute(
            "UPDATE storyos.tool_registration_revisions SET server_name = 'other-server'
              WHERE tool_registration_revision = $1::text::uuid",
            &[&REVISION.revision],
        )
        .await
        .map_err(|error| crate::sql_state(&error));

    assert_eq!(reactivated, 0);
    assert_eq!(identity_edit, Err(Some("42501".to_owned())));
    assert_eq!(
        lifecycle(&store, REVISION.revision).await,
        Some(ToolRegistrationLifecycle::Quarantined)
    );
}
