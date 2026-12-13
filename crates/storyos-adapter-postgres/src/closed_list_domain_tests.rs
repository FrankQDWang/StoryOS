//! The command kind and event kind domains of the baseline hold the kinds of the embedded Route
//! Catalog (ADR 0079).

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::storage_activation::ROUTE_CATALOG_JSON;
use serde_json::Value;
use std::collections::BTreeSet;
use tokio_postgres::NoTls;

use crate::statement_cache::Client;

/// The command kinds that the domain keeps for the rows of the past, although no route sends them
/// now. ADR 0107 removed the takeover command, and its past Admissions and Receipts stay.
const HISTORY_COMMAND_KINDS: &[&str] = &["takeOverProjectWriter"];

async fn domain_members(client: &Client, domain: &str) -> BTreeSet<String> {
    let definition: String = client
        .query_one(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE contypid = $1::text::regtype",
            &[&format!("storyos.{domain}")],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    // The definition is CHECK ((VALUE = ANY (ARRAY['a'::text, ...]))), so each odd part is a member.
    definition
        .split('\'')
        .skip(1)
        .step_by(2)
        .map(str::to_owned)
        .collect()
}

fn catalog_strings<'a>(entries: impl Iterator<Item = &'a Value>, field: &str) -> BTreeSet<String> {
    entries
        .map(|entry| entry[field].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/dev-postgres.sh with"]
async fn the_command_and_event_kind_domains_equal_the_route_catalog() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (client, connection) = tokio_postgres::connect(
        &std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
            .expect("run through scripts/dev-postgres.sh with"),
        NoTls,
    )
    .await
    .unwrap();
    let client = crate::statement_cache::Client::new(client);
    tokio::spawn(connection);
    let catalog: Value = serde_json::from_str(ROUTE_CATALOG_JSON).unwrap();

    assert_eq!(
        (
            domain_members(&client, "command_kind").await,
            domain_members(&client, "event_kind").await,
        ),
        (
            catalog_strings(
                catalog["operations"]
                    .as_array()
                    .unwrap()
                    .iter()
                    // The Project delete stores no Admission or Receipt, so the domain does not hold its kind (ADR 0120).
                    .filter(|operation| {
                        operation["kind"] == "command"
                            && operation["admission"] != "challenge_without_record"
                    }),
                "operation_id",
            )
            .into_iter()
            .chain(HISTORY_COMMAND_KINDS.iter().map(|kind| (*kind).to_owned()))
            .collect::<BTreeSet<_>>(),
            catalog_strings(catalog["events"].as_array().unwrap().iter(), "event_kind"),
        )
    );
}
