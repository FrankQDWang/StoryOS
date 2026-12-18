//! The Update Memory Entry command (ADR 0132): each row of the outcome table, the new version and
//! its origin, the Project Export Archive in a round trip, the flag of background work on a changed
//! entry, a Run that pinned its Index before the change, a use of the entry by an earlier Run, and
//! the closed lists of migration 0013. The leads of these tests are `ae` and `af`.

use std::convert::Infallible;

use serde_json::{Value, json};
use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, ConversationSelection, MemoryEntryChanged,
    MemoryEntryListOrigin, ProjectScope, RefusableCommandError, UpdateMemoryEntryInput,
    list_memory_entries,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{
    MemoryWriteRefusal, TransitionOutcome, UpdateMemoryEntryConflict, UpdateMemoryEntryNoEffect,
    UpdateMemoryEntryRefusal,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_load_skill::calls;
use crate::shared_tests::agent_run_read_chapter::finish;
use crate::shared_tests::agent_run_steering::queued;
use crate::shared_tests::agent_run_write_memory::{first_index, memory_head};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_memory_entry::UPDATE_MEMORY_ENTRY;
use crate::shared_tests::command_sequence_support::{issued, seed_project, stores};
use crate::shared_tests::delete_memory_entry::delete;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::project;
use crate::shared_tests::memory_consolidation::{capture, run_pass};
use crate::shared_tests::memory_consolidation_conflict::{conflict, entry_id};
use crate::shared_tests::memory_consolidation_merge::{flag_lines, seed};
use crate::shared_tests::memory_entries::{archived_rows, write_versions};
use crate::statement_cache::Client;

type Outcome = Result<
    TransitionOutcome<
        MemoryEntryChanged,
        UpdateMemoryEntryNoEffect,
        UpdateMemoryEntryConflict,
        Infallible,
    >,
    UpdateMemoryEntryRefusal,
>;

/// Changes `memory_entry_id` in the Project of `scope` with the Command Challenge `suffix`.
async fn update(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: u16,
    (memory_entry_id, expected_version): (&str, u64),
    (title, text): (&str, &str),
) -> Outcome {
    let input = UpdateMemoryEntryInput {
        memory_entry_id: memory_entry_id.to_owned(),
        expected_version,
        title: title.to_owned(),
        text: text.to_owned(),
    };
    let call = issued(store, scope, suffix, &UPDATE_MEMORY_ENTRY, input).await;
    match store.update_memory_entry(&call.envelope, &call.input).await {
        Ok(settlement) => Ok(settlement.outcome.map_applied(|applied| applied.effect)),
        Err(RefusableCommandError::RefusedBeforeAdmission(refusal)) => Err(refusal),
        Err(RefusableCommandError::Command(error)) => panic!("the change must settle: {error:?}"),
    }
}

/// The title, the description, and whether the origin is a change of the author, of each entry
/// that the memory page lists in the Project of `scope`.
async fn listed(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
) -> Vec<(String, String, bool)> {
    let entries = list_memory_entries(store, scope).await.unwrap().unwrap();
    entries
        .into_iter()
        .map(|entry| {
            let author_edit = entry.origin == MemoryEntryListOrigin::AuthorEdit;
            (entry.title, entry.description, author_edit)
        })
        .collect()
}

/// The Domain Receipt of the cause of each version that the command wrote, as its command kind
/// and its result.
async fn cause_receipts(admin: &Client, scope: &ProjectScope) -> Value {
    json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(receipt.command_kind, receipt.result_kind)
                                   ORDER BY version.memory_revision), '[]')::text
           FROM storyos.memory_entry_versions AS version
           JOIN storyos.domain_receipts AS receipt
             ON receipt.project_id = version.project_id
            AND receipt.receipt_id::text = version.cause ->> 'receipt_id'
          WHERE version.project_id = $1::text::uuid AND version.cause ->> 'kind' = 'author_edit'",
        &[&scope.project_id.as_ref()],
    )
    .await
}

fn applied(memory_entry_id: &str, version: u64, memory_revision: u64) -> Outcome {
    Ok(TransitionOutcome::Applied(MemoryEntryChanged {
        memory_entry_id: memory_entry_id.to_owned(),
        version,
        memory_revision,
    }))
}

/// A change of the title keeps the description, and a change of the text gives the description
/// from the start of the text. Each applied change writes the origin `author_request` and the cause
/// `author_edit` with its Domain Receipt, also for an entry that a Conversation wrote, and keeps
/// the source references of the version that it replaces. A deleted
/// entry conflicts, the same values give no effect, and a refusal of the
/// rules of `write_memory`, a character entry, and an entry of another Project are refused before
/// Admission. The Project Export Archive gives each version back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_row_of_the_outcome_table_settles_and_the_archive_gives_back_the_new_versions() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "ae80").await;
    let rows = [
        (1, "other", "conversation", "渡口"),
        (2, "foreshadowing", "author_request", "铜铃"),
        (3, "character", "author_request", "阿青"),
        (4, "other", "author_request", "桥"),
    ];
    seed(&admin, &scope, &rows).await;
    let other = seed_project(&store, "ae88").await;
    seed(&admin, &other, &rows[..1]).await;
    let (first, bell, character, foreign) = (
        entry_id(&admin, &scope, 1).await,
        entry_id(&admin, &scope, 2).await,
        entry_id(&admin, &scope, 3).await,
        entry_id(&admin, &other, 1).await,
    );
    let deleted = delete(&store, &scope, 0xae8b, &bell, 1).await;
    let outcomes = vec![
        update(&store, &scope, 0xae82, (&first, 1), ("渡口的桥", "文。")).await,
        update(&store, &scope, 0xae83, (&first, 2), (" 渡口的桥 ", "文。")).await,
        update(
            &store,
            &scope,
            0xae84,
            (&first, 2),
            ("渡口的桥", "桥在渡口  下游。"),
        )
        .await,
        update(&store, &scope, 0xae85, (&first, 3), ("桥", "文。")).await,
        update(
            &store,
            &scope,
            0xae87,
            (&first, 3),
            ("渡口", &"长".repeat(601)),
        )
        .await,
        update(&store, &scope, 0xae89, (&bell, 1), ("铜铃", "新文。")).await,
        update(&store, &scope, 0xae8a, (&character, 1), ("阿青", "新文。")).await,
        update(&store, &scope, 0xae8d, (&foreign, 1), ("渡口", "新文。")).await,
    ];
    let lines = flag_lines(&admin, &scope).await;
    let before = listed(&store, &scope).await;
    // Each version of the entry 1 keeps the Conversation of the seed version as its source.
    let sources: Vec<String> = admin
        .query(
            "SELECT source_references::text FROM storyos.memory_entry_versions
              WHERE memory_entry_id = $1::text::uuid ORDER BY version",
            &[&first],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();

    // The round trip: the store forgets each version, and the rows of the archive give them back.
    let [versions] = archived_rows(&store, &scope, "ae", ["memory_entry_versions"]).await;
    admin
        .batch_execute(&format!(
            "DELETE FROM storyos.memory_entry_versions WHERE project_id = '{project}'::uuid;
             INSERT INTO storyos.memory_entry_versions
             SELECT * FROM jsonb_populate_recordset(NULL::storyos.memory_entry_versions,
                                                    $archived${rows}$archived$);",
            project = scope.project_id.as_ref(),
            rows = Value::from(versions),
        ))
        .await
        .unwrap();

    let write = |refusal| Err(UpdateMemoryEntryRefusal::Write(refusal));
    assert_eq!(
        (
            deleted.is_ok(),
            outcomes,
            cause_receipts(&admin, &scope).await,
            memory_head(&admin, &scope).await,
            sources.len(),
            sources.iter().all(|source| *source == sources[0]),
            sources[0].contains(r#""kind": "conversation""#),
        ),
        (
            true,
            vec![
                applied(&first, 2, 6),
                Ok(TransitionOutcome::NoEffect(
                    UpdateMemoryEntryNoEffect::Unchanged
                )),
                applied(&first, 3, 7),
                write(MemoryWriteRefusal::Exists(4)),
                write(MemoryWriteRefusal::TooLong),
                Ok(TransitionOutcome::Conflicted(
                    UpdateMemoryEntryConflict::EntryDeleted
                )),
                Err(UpdateMemoryEntryRefusal::CharacterEntry),
                Err(UpdateMemoryEntryRefusal::EntryNotFound),
            ],
            json!([
                ["updateMemoryEntry", "authoritative_applied"],
                ["updateMemoryEntry", "authoritative_applied"],
            ]),
            Some((7, 5)),
            3,
            true,
            true,
        )
    );
    assert_eq!(
        (
            lines.clone(),
            before.clone(),
            flag_lines(&admin, &scope).await,
            listed(&store, &scope).await,
        ),
        (
            json!([
                "1 1 1 current conversation 渡口 述。 文。 seed null null",
                "1 2 6 current author_request 渡口的桥 述。 文。 author_edit null null",
                "1 3 7 current author_request 渡口的桥 桥在渡口 下游。 桥在渡口  下游。 author_edit null null",
                "2 1 2 current author_request 铜铃 述。 文。 seed null null",
                "2 2 5 deleted author_request 铜铃 述。  author_delete null null",
                "3 1 3 current author_request 阿青 述。 文。 seed null null",
                "4 1 4 current author_request 桥 述。 文。 seed null null",
            ]),
            vec![
                ("阿青".to_owned(), "述。".to_owned(), false),
                ("渡口的桥".to_owned(), "桥在渡口 下游。".to_owned(), true),
                ("桥".to_owned(), "述。".to_owned(), false),
            ],
            lines,
            before,
        )
    );
}

/// A changed entry has the origin of the author, so a pass of background work only flags it, as
/// each other entry of the author. The flag version does not change the mark of the change of the
/// author in the list. A later change with the flagged version removes the flag.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn background_work_flags_a_changed_entry_and_a_later_change_removes_the_flag() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, source) = project(&store, &admin, "aea").await;
    seed(&admin, &scope, &[(1, "other", "conversation", "渡口")]).await;
    let id = entry_id(&admin, &scope, 1).await;
    let changed = update(&store, &scope, 0xaeb1, (&id, 1), ("渡口", "桥在渡口下游。")).await;
    let fact = json!({ "type": "other", "title": "雨", "text": "那天下雨。" });
    capture(
        &store,
        &admin,
        &scope,
        &source,
        json!([fact, conflict(1, "第二章说桥在上游。")]),
    )
    .await;
    run_pass(&store, &admin, &scope).await;
    let flagged = listed(&store, &scope).await;
    let stale = update(&store, &scope, 0xaeb2, (&id, 2), ("渡口", "桥在渡口上游。")).await;
    let cleared = update(&store, &scope, 0xaeb3, (&id, 3), ("渡口", "桥在渡口上游。")).await;

    assert_eq!(
        (
            changed.is_ok(),
            flagged,
            stale,
            cleared.is_ok(),
            flag_lines(&admin, &scope).await
        ),
        (
            true,
            vec![("渡口".to_owned(), "桥在渡口下游。".to_owned(), true)],
            Ok(TransitionOutcome::Conflicted(
                UpdateMemoryEntryConflict::EntryChanged
            )),
            true,
            json!([
                "1 1 1 current conversation 渡口 述。 文。 seed null null",
                "1 2 2 current author_request 渡口 桥在渡口下游。 桥在渡口下游。 author_edit null null",
                "1 3 3 current author_request 渡口 桥在渡口下游。 桥在渡口下游。 conflict_flag 第二章说桥在上游。 conversation",
                "1 4 4 current author_request 渡口 桥在渡口上游。 桥在渡口上游。 author_edit null null",
            ]),
        )
    );
}

/// The author changes the entry 1 after the Run pinned an Index that lists it and before the Run
/// reads it. The pinned Index of the Run keeps the old line, and the read gives the new version,
/// by the rule of each changed entry.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_that_pinned_its_index_before_the_change_reads_the_new_version() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "aec").await;
    complete(&store, &admin, &scope, &first).await;
    seed(&admin, &scope, &[(1, "other", "author_request", "渡口")]).await;
    let message = "SCRIPT:read_memory_entry 1";
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_id, "aed", message, new).await;
    let id = entry_id(&admin, &scope, 1).await;
    let changed = update(
        &store,
        &scope,
        0xaee1,
        (&id, 1),
        ("渡口的桥", "桥在渡口下游。"),
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    let read = calls(&admin, &run_id).await;
    let result = read[1][0][3].as_str().unwrap().to_owned();

    assert_eq!(
        (
            changed.is_ok(),
            first_index(&admin, &run_id).await,
            result.contains("渡口的桥"),
            result.ends_with("\n\n桥在渡口下游。"),
            read[1][1].clone(),
        ),
        (
            true,
            json!([r#"{"type":"other"}
{"description":"述。","id":1,"title":"渡口"}"#]),
            true,
            true,
            finish(),
        )
    );
}

/// A Run read the entry 1 and used its second sentence before the author changed the entry. After
/// the change, the use keeps the title and the sentence of the version that the Run read, and the
/// entry is still current, although its text has no such sentence now.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_use_of_the_entry_keeps_the_sentence_of_the_version_that_the_run_read() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "af1").await;
    complete(&store, &admin, &scope, &first).await;
    let text = "桥在渡口下游。船在桥下。";
    write_versions(
        &admin,
        &scope,
        &[(1, 1, 1, "current", "other", "渡口", text)],
    )
    .await;
    let message = "SCRIPT:read_memory_entry 1\n\
                   SCRIPT:used_memory [{\"entry\": 1, \"sentence\": \"船在桥下。\"}]";
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_id, "af2", message, new).await;
    complete(&store, &admin, &scope, &run_id).await;
    let id = entry_id(&admin, &scope, 1).await;
    let changed = update(
        &store,
        &scope,
        0xaf31,
        (&id, 1),
        ("渡口的桥", "桥在渡口上游。"),
    )
    .await;
    let run = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let used: Vec<Value> = run
        .results
        .unwrap_or_default()
        .into_iter()
        .filter_map(|result| match result {
            AgentRunResultInspect::MemoryUse {
                title,
                sentence,
                sentence_number,
                current,
                ..
            } => Some(json!([title, sentence, sentence_number, current])),
            _ => None,
        })
        .collect();

    assert_eq!(
        (changed.is_ok(), used, listed(&store, &scope).await),
        (
            true,
            vec![json!(["渡口", "船在桥下。", 2, true])],
            vec![("渡口的桥".to_owned(), "桥在渡口上游。".to_owned(), true)],
        )
    );
}

/// The SQLSTATE of `statement` in a transaction that it rolls back, or `ok`. The transaction
/// stops the triggers, so only the constraints check the rows.
async fn state_of(admin: &Client, statement: &str) -> String {
    let result = admin
        .batch_execute(&format!(
            "BEGIN; SET LOCAL session_replication_role = replica; {statement}; ROLLBACK;"
        ))
        .await;
    match result {
        Ok(()) => "ok".to_owned(),
        Err(error) => {
            admin.batch_execute("ROLLBACK").await.unwrap();
            error.code().map_or("none", |code| code.code()).to_owned()
        }
    }
}

/// Migration 0013 (ADR 0132): each closed list takes the new kinds, and it still refuses an
/// unknown kind. The result shape takes each result of the command and refuses another reason, and
/// the Activity shape refuses a payload with another key.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_closed_lists_take_the_new_kinds_and_refuse_an_unknown_kind() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "af40").await;
    seed(&admin, &scope, &[(1, "other", "author_request", "渡口")]).await;
    let id = entry_id(&admin, &scope, 1).await;
    let changed = update(&store, &scope, 0xaf41, (&id, 1), ("渡口", "桥在渡口下游。")).await;
    let receipt = format!(
        "receipt_id = (SELECT receipt_id FROM storyos.domain_receipts
                        WHERE project_id = '{}'::uuid AND command_kind = 'updateMemoryEntry')",
        scope.project_id.as_ref()
    );
    let receipt_to = |result: &str, payload: &str| {
        format!(
            "UPDATE storyos.domain_receipts SET result_kind = '{result}',
                    result_payload = '{payload}' WHERE {receipt}"
        )
    };
    let activity_to = |payload: &str| {
        format!(
            "UPDATE storyos.project_activity_event_payloads SET payload = payload || '{payload}'
              WHERE {receipt}"
        )
    };

    let statements = [
        "SELECT 'updateMemoryEntry'::storyos.command_kind".to_owned(),
        "SELECT 'memory_entry_changed'::storyos.event_kind".to_owned(),
        "SELECT 'updateMemoryEntries'::storyos.command_kind".to_owned(),
        "SELECT 'memory_entry_updated'::storyos.event_kind".to_owned(),
        receipt_to("no_effect", r#"{"reason": "unchanged"}"#),
        receipt_to("conflicted", r#"{"reason": "entry_deleted"}"#),
        receipt_to("conflicted", r#"{"reason": "already_deleted"}"#),
        activity_to("{}"),
        activity_to(r#"{"title": "渡口"}"#),
    ];
    let mut states = Vec::new();
    for statement in &statements {
        states.push(state_of(&admin, statement).await);
    }

    assert_eq!(
        (changed.is_ok(), states),
        (
            true,
            [
                "ok", "ok", "23514", "23514", "ok", "ok", "23514", "ok", "23514"
            ]
            .map(str::to_owned)
            .to_vec()
        ),
    );
}
