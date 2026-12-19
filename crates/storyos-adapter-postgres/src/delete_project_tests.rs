//! The Project delete (ADR 0120): the function names each Project table in a child-first order, and one delete
//! removes each row of its Project and changes no row of another Project.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde_json::Value;
use storyos_application::{
    DeleteProjectInput, DeleteProjectOutcome, ProjectCommandError, ProjectScope,
    UndoLatestAuthorActionInput,
};
use storyos_contracts::CommandKind;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::seed_run;
use crate::shared_tests::command_sequence_memory_entry::seed_memory_entry;
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, issued, seed_owned_project, stores,
};
use crate::shared_tests::command_sequence_undo::{Case, undo, undo_call};
use crate::statement_cache::Client;

const DELETE_PROJECT: Route = Route {
    kind: CommandKind::DeleteProject,
    method: storyos_contracts::DELETE_PROJECT_METHOD,
    path: storyos_contracts::DELETE_PROJECT_PATH,
    schema: storyos_contracts::DELETE_PROJECT_REQUEST_SCHEMA_ID,
};

/// A User of `tests/fixture.sql` other than the owner of the Projects of the undo cases.
const OTHER_USER: &str = "018f0000-0000-7001-8000-000000000101";

/// The two user-scoped tables that keep the creation of a Project by its identity.
const CREATION_TABLES: [&str; 2] = ["create_project_challenges", "create_project_idempotency"];

fn repository_file(path: &str) -> String {
    std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(path),
    )
    .unwrap()
}

/// The tables of the persistence catalog with a `project_id` column, and for each one the Project tables that its
/// foreign keys reference.
fn project_tables() -> BTreeMap<String, Vec<String>> {
    let catalog: Value = serde_json::from_str(&repository_file(
        "generated/persistence-catalog/release-1-schema.json",
    ))
    .unwrap();
    let tables = catalog["tables"].as_object().unwrap();
    let project = |name: &str| tables[name]["columns"].get("project_id").is_some();
    tables
        .iter()
        .filter(|(name, _)| project(name))
        .map(|(name, table)| {
            let references = table["constraints"]
                .as_object()
                .unwrap()
                .values()
                .filter_map(|definition| {
                    let definition = definition.as_str()?.strip_prefix("FOREIGN KEY")?;
                    let target = definition
                        .split("REFERENCES storyos.")
                        .nth(1)?
                        .split('(')
                        .next()?;
                    (target != name && project(target)).then(|| target.to_owned())
                })
                .collect();
            (name.clone(), references)
        })
        .collect()
}

/// The tables of each `DELETE FROM` of the newest definition of `storyos.delete_project()`, in their order.
fn deleted_tables() -> Vec<String> {
    let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let mut migrations = std::fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect::<Vec<_>>();
    migrations.sort();
    let text = migrations
        .iter()
        .rev()
        .map(|path| std::fs::read_to_string(path).unwrap())
        .find(|text| text.contains("FUNCTION storyos.delete_project()"))
        .unwrap();
    let body = text
        .split("FUNCTION storyos.delete_project()")
        .nth(1)
        .unwrap();
    let body = body.split("$$;").next().unwrap();
    body.split("DELETE FROM storyos.")
        .skip(1)
        .map(|statement| statement.split_whitespace().next().unwrap().to_owned())
        .collect()
}

#[test]
fn the_delete_names_each_project_table_once_and_each_child_before_its_parent() {
    let tables = project_tables();
    let deleted = deleted_tables();
    let position = |name: &str| deleted.iter().position(|each| each == name);
    let mut expected = tables
        .keys()
        .map(String::as_str)
        .chain(CREATION_TABLES)
        .collect::<Vec<_>>();
    expected.sort_unstable();
    let mut named = deleted.iter().map(String::as_str).collect::<Vec<_>>();
    named.sort_unstable();
    assert_eq!(named, expected);
    // The current Chapter of a Project references its Chapter with a deferred foreign key, so the Project row
    // goes last, after its Chapters.
    let late_parents = tables
        .iter()
        .flat_map(|(child, parents)| {
            parents
                .iter()
                .map(move |parent| (child.as_str(), parent.as_str()))
        })
        .filter(|(child, parent)| position(child) > position(parent))
        .collect::<Vec<_>>();
    assert_eq!(late_parents, [("projects", "manuscript_objects")]);
}

/// The rows of `scope` in each Project table and each creation table.
async fn rows(admin: &Client, scope: &ProjectScope) -> BTreeMap<String, i64> {
    let mut counts = BTreeMap::new();
    let tables = project_tables()
        .into_keys()
        .map(|table| (table, "project_id"));
    let creation = CREATION_TABLES
        .into_iter()
        .map(|table| (table.to_owned(), "prospective_project_id"));
    for (table, column) in tables.chain(creation) {
        let count: i64 = admin
            .query_one(
                &format!("SELECT count(*) FROM storyos.{table} WHERE {column} = $1::text::uuid"),
                &[&scope.project_id.as_ref()],
            )
            .await
            .unwrap()
            .get(0);
        counts.insert(table, count);
    }
    counts
}

/// A DELETE of the Undo Acceptance Receipts of `scope` by the runtime role in the exact Project Scope, with the
/// setting that the delete function sets.
async fn runtime_undo_receipt_delete(
    scope: &ProjectScope,
) -> Result<u64, Option<tokio_postgres::error::SqlState>> {
    let url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    client.batch_execute("BEGIN").await.unwrap();
    client
        .execute(
            "SELECT set_config('storyos.user_id', $1, true), set_config('storyos.owner_user_id', $1, true),
                    set_config('storyos.project_id', $2, true), set_config('storyos.deleting_project', $2, true)",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let deleted = client
        .execute(
            "DELETE FROM storyos.undo_acceptance_receipts WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .map_err(|error| error.code().cloned());
    client.batch_execute("ROLLBACK").await.unwrap();
    deleted
}

async fn revision(admin: &Client, scope: &ProjectScope) -> u64 {
    let revision: i64 = admin
        .query_one(
            "SELECT revision FROM storyos.projects WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(0);
    revision.try_into().unwrap()
}

/// One Project after an Acceptance and its Author Undo, with a Run, a branch at that Run (a Run of
/// another Conversation after it, ADR 0140), and a Memory Entry.
async fn full_project(
    store: &crate::PostgresProjectReader,
    admin: &Client,
    base: u16,
    run: &str,
) -> ProjectScope {
    let call = undo_call(store, admin, Case::AcceptProposal, base).await;
    undo(
        store,
        &CommandCall::<UndoLatestAuthorActionInput> {
            envelope: call.envelope.clone(),
            input: call.input.input.clone(),
        },
    )
    .await
    .unwrap();
    let scope = call.envelope.project_scope;
    seed_run(admin, &scope, run, "paused").await;
    let branch = uuid::Uuid::now_v7().to_string();
    seed_run(admin, &scope, &branch, "completed").await;
    admin
        .execute(
            "UPDATE storyos.agent_runs SET predecessor_run_id = $1::text::uuid
              WHERE run_id = $2::text::uuid",
            &[&run, &branch],
        )
        .await
        .unwrap();
    seed_memory_entry(admin, &scope).await;
    scope
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_delete_removes_each_row_of_its_project_and_no_row_of_another_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let deleted = full_project(
        &store,
        &admin,
        0x1d80,
        "018f0000-0000-7001-8000-000000001d9f",
    )
    .await;
    let kept = full_project(
        &store,
        &admin,
        0x1da0,
        "018f0000-0000-7001-8000-000000001dbf",
    )
    .await;
    let before = rows(&admin, &deleted).await;

    let foreign = seed_owned_project(&store, OTHER_USER, "1de0").await;

    // An Undo Acceptance Receipt stays immutable outside the delete of its Project: the trigger refuses a general
    // DELETE, and the runtime role has no DELETE right, also with the setting of a delete.
    let immutable = admin
        .execute(
            "DELETE FROM storyos.undo_acceptance_receipts WHERE project_id = $1::text::uuid",
            &[&kept.project_id.as_ref()],
        )
        .await
        .map_err(|error| error.code().cloned());
    let runtime_delete = runtime_undo_receipt_delete(&kept).await;
    // A delete for a revision that the Project does not have changes nothing.
    let stale = issued(
        &store,
        &kept,
        0x1dc0,
        &DELETE_PROJECT,
        DeleteProjectInput {
            expected_revision: revision(&admin, &kept).await + 1,
        },
    )
    .await;
    let stale = store
        .delete_project(&stale.envelope, &stale.input)
        .await
        .unwrap();
    let kept_before = rows(&admin, &kept).await;
    let foreign_before = rows(&admin, &foreign).await;
    let delete = issued(
        &store,
        &deleted,
        0x1dd0,
        &DELETE_PROJECT,
        DeleteProjectInput {
            expected_revision: revision(&admin, &deleted).await,
        },
    )
    .await;
    let outcome = store
        .delete_project(&delete.envelope, &delete.input)
        .await
        .unwrap();
    let retry = store.delete_project(&delete.envelope, &delete.input).await;

    let filled = before
        .iter()
        .filter(|(_, count)| **count > 0)
        .map(|(table, _)| table.as_str())
        .collect::<Vec<_>>();
    for table in [
        "undo_acceptance_receipts",
        "acceptance_receipts",
        "agent_runs",
        "memory_entry_versions",
        "projects",
    ] {
        assert!(
            filled.contains(&table),
            "{table} has no row before the delete: {filled:?}"
        );
    }
    assert_eq!(
        (
            immutable,
            runtime_delete,
            stale,
            outcome,
            matches!(retry, Err(ProjectCommandError::MissingProject))
        ),
        (
            Err(Some(tokio_postgres::error::SqlState::CHECK_VIOLATION)),
            Err(Some(
                tokio_postgres::error::SqlState::INSUFFICIENT_PRIVILEGE
            )),
            DeleteProjectOutcome::StaleProjectRevision,
            DeleteProjectOutcome::Deleted,
            true,
        )
    );
    assert_eq!(
        rows(&admin, &deleted).await,
        before.keys().map(|table| (table.clone(), 0)).collect()
    );
    assert_eq!(rows(&admin, &kept).await, kept_before);
    assert!(foreign_before["projects"] == 1);
    assert_eq!(rows(&admin, &foreign).await, foreign_before);
}
