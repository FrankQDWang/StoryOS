//! The shared test support from `command_sequence_tests/memory_entry_tests.rs`.

use crate::PostgresProjectReader;
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, issued, seed_project, stores,
};
use crate::statement_cache::Client;
use storyos_application::{DeleteMemoryEntryInput, ProjectScope, UpdateMemoryEntryInput};
use storyos_contracts::CommandKind;

pub(crate) const DELETE_MEMORY_ENTRY: Route = Route {
    kind: CommandKind::DeleteMemoryEntry,
    method: storyos_contracts::DELETE_MEMORY_ENTRY_METHOD,
    path: storyos_contracts::DELETE_MEMORY_ENTRY_PATH,
    schema: storyos_contracts::DELETE_MEMORY_ENTRY_REQUEST_SCHEMA_ID,
};

pub(crate) const UPDATE_MEMORY_ENTRY: Route = Route {
    kind: CommandKind::UpdateMemoryEntry,
    method: storyos_contracts::UPDATE_MEMORY_ENTRY_METHOD,
    path: storyos_contracts::UPDATE_MEMORY_ENTRY_PATH,
    schema: storyos_contracts::UPDATE_MEMORY_ENTRY_REQUEST_SCHEMA_ID,
};

/// Writes the character entry 1 of the Project of `scope` with SQL as version 1 at the Memory
/// revision 1, and moves the head. Gives the identity of the entry. The values are test constants.
pub(crate) async fn seed_memory_entry(admin: &Client, scope: &ProjectScope) -> String {
    seed_entry_of_type(admin, scope, "character").await
}

/// As `seed_memory_entry`, with the type `entry_type`.
pub(crate) async fn seed_entry_of_type(
    admin: &Client,
    scope: &ProjectScope,
    entry_type: &str,
) -> String {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    admin
        .execute(
            "INSERT INTO storyos.project_memory_heads VALUES ($1::text::uuid, $2::text::uuid, 1, 2)",
            &[&owner, &project],
        )
        .await
        .unwrap();
    admin
        .query_one(
            "INSERT INTO storyos.memory_entry_versions
                 (owner_user_id, project_id, memory_entry_id, entry_number, version,
                  memory_revision, state, entry_type, origin, title, description, text, cause,
                  source_references)
             VALUES ($1::text::uuid, $2::text::uuid, md5($2 || ':1')::uuid, 1, 1, 1, 'current',
                     $3, 'author_request', '阿青', '渡口的船夫。', '阿青在渡口撑船。',
                     '{\"kind\": \"author_request\"}', '[]')
             RETURNING memory_entry_id::text",
            &[&owner, &project, &entry_type],
        )
        .await
        .unwrap()
        .get(0)
}

/// One applicable delete of the only entry of a new Project.
pub(crate) async fn delete_memory_entry_call(
    store: &PostgresProjectReader,
    base: u16,
) -> CommandCall<DeleteMemoryEntryInput> {
    let scope = seed_project(store, &format!("{base:04x}")).await;
    let (_, admin) = stores().await;
    let input = DeleteMemoryEntryInput {
        memory_entry_id: seed_memory_entry(&admin, &scope).await,
        expected_version: 1,
    };
    issued(store, &scope, base + 9, &DELETE_MEMORY_ENTRY, input).await
}

/// As `delete_memory_entry_call`. The background work has an entry of the same character, so the
/// delete makes an intent pass due.
pub(crate) async fn delete_character_call(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> CommandCall<DeleteMemoryEntryInput> {
    let call = delete_memory_entry_call(store, base).await;
    let scope = &call.envelope.project_scope;
    add_background_part(admin, scope, &call.input.memory_entry_id).await;
    call
}

/// A new name for the part of the author of a character with an entry of the background work, so the
/// command writes a version of each part and makes an intent pass due.
pub(crate) async fn rename_character_call(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> CommandCall<UpdateMemoryEntryInput> {
    let scope = seed_project(store, &format!("{base:04x}")).await;
    let input = UpdateMemoryEntryInput {
        memory_entry_id: seed_memory_entry(admin, &scope).await,
        expected_version: 1,
        title: "阿青儿".to_owned(),
        text: "阿青在渡口撑船。".to_owned(),
    };
    add_background_part(admin, &scope, &input.memory_entry_id).await;
    issued(store, &scope, base + 9, &UPDATE_MEMORY_ENTRY, input).await
}

/// Writes the entry 2 of the Project, a part of the background work with the name of `entry`.
async fn add_background_part(admin: &Client, scope: &ProjectScope, entry: &str) {
    let copy = format!(
        "INSERT INTO storyos.memory_entry_versions
           (owner_user_id, project_id, memory_entry_id, entry_number, version,
            memory_revision, state, entry_type, origin, title, description, text, cause,
            source_references)
         SELECT owner_user_id, project_id, gen_random_uuid(), 2, 1, 2, state, entry_type,
                'conversation', title, description, text, cause, source_references
           FROM storyos.memory_entry_versions WHERE memory_entry_id = '{entry}';
         UPDATE storyos.project_memory_heads SET memory_revision = 2, next_entry_number = 3
          WHERE project_id = '{project}'",
        project = scope.project_id.as_ref(),
    );
    admin.batch_execute(&copy).await.unwrap();
}

/// Deletes the due intent pass of the Project, and gives the count of its rows.
pub(crate) async fn clear_intent_pass_due(admin: &Client, scope: &ProjectScope) -> u64 {
    let due = "DELETE FROM storyos.memory_work_schedules
                WHERE project_id = $1::text::uuid AND work_kind = 'intent_pass'";
    let project_id = scope.project_id.as_ref();
    admin.execute(due, &[&project_id]).await.unwrap()
}

/// One applicable change of the title and the text of the only entry of a new Project.
pub(crate) async fn update_memory_entry_call(
    store: &PostgresProjectReader,
    base: u16,
) -> CommandCall<UpdateMemoryEntryInput> {
    let scope = seed_project(store, &format!("{base:04x}")).await;
    let (_, admin) = stores().await;
    let input = UpdateMemoryEntryInput {
        memory_entry_id: seed_entry_of_type(&admin, &scope, "other").await,
        expected_version: 1,
        title: "渡口".to_owned(),
        text: "渡口在桥的上游。".to_owned(),
    };
    issued(store, &scope, base + 9, &UPDATE_MEMORY_ENTRY, input).await
}
