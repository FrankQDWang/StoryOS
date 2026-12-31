//! The edit of a character entry by the Update Memory Entry command (ADR 0171): the text of the
//! author and the additions of the background work, the name of the two parts of a character file,
//! and the flag of an edited part. The leads of these tests are `9e7` to `9ed`,
//! `2bc` to `2c0`, and `2c8`.

use serde_json::{Value, json};
use storyos_application::{MemoryEntryListOrigin, ProjectScope};
use storyos_core::{MemoryWriteRefusal, TransitionOutcome, UpdateMemoryEntryRefusal};

use super::tests::{applied, update};
use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{seed_project, stores};
use crate::shared_tests::delete_memory_entry::delete;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::project;
use crate::shared_tests::memory_consolidation::update as addition;
use crate::shared_tests::memory_consolidation::{capture, create, run_pass, scripted, settled};
use crate::shared_tests::memory_consolidation_conflict::{conflict, entry_id};
use crate::shared_tests::memory_consolidation_merge::{flag_lines, pass_on, seed};
use crate::statement_cache::Client;

/// Each entry of the memory page as its number, its name, its text, its origin, whether it is the
/// part of the author, the reason of its flag, and whether its time is the time of its version 1.
async fn listed(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
) -> Vec<String> {
    let first = json_of(
        admin,
        "SELECT jsonb_object_agg(entry_number, to_char(recorded_at AT TIME ZONE 'UTC',
                                 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))::text
           FROM storyos.memory_entry_versions
          WHERE project_id = $1::text::uuid AND version = 1",
        &[&scope.project_id.as_ref()],
    )
    .await;
    let entries = store.read_memory_entries(scope).await.unwrap().unwrap();
    entries
        .into_iter()
        .map(|entry| {
            let origin = match entry.origin {
                MemoryEntryListOrigin::AuthorRequest => "request",
                MemoryEntryListOrigin::AuthorEdit => "edit",
                MemoryEntryListOrigin::Conversation => "conversation",
                MemoryEntryListOrigin::Chapter => "chapter",
            };
            let class = if entry.author_part {
                "author"
            } else {
                "background"
            };
            let flag = entry.flag.map_or("-".to_owned(), |flag| flag.reason);
            let time = match first[entry.number.to_string()] == json!(entry.changed_at) {
                true => "first",
                false => "later",
            };
            let text = entry.text.replace('\n', "|");
            format!(
                "{} {} {text} {origin} {class} {flag} {time}",
                entry.number, entry.title
            )
        })
        .collect()
}

/// Cases 2, 3, 5, 10, and 15 of issue 2642. The author edits the part of the background work of
/// 林舟, which keeps its class, and the part of the author stays. A pass adds a new fact after the
/// text of the author. A conflict is a flag, and a later addition keeps it. An edit takes an
/// addition and the flag away, and a pass with another fact does not bring the addition back. After
/// a delete, the mark stops a new part of the background work with that name.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn background_work_writes_only_after_the_text_of_the_author() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, source) = project(&store, &admin, "9e7").await;
    let rows = [
        (1, "character", "chapter", "林舟"),
        (2, "character", "author_request", "林舟"),
    ];
    seed(&admin, &scope, &rows).await;
    let id = entry_id(&admin, &scope, 1).await;
    let mut shown = Vec::new();
    let outcome = update(&store, &scope, 0x9e81, (&id, 1), ("林舟", "他怕水。")).await;
    shown.push(listed(&store, &admin, &scope).await.remove(0));
    pass_on(
        (&store, &admin),
        &scope,
        &source,
        &[addition(1, "他买了船。")],
    )
    .await;
    shown.push(listed(&store, &admin, &scope).await.remove(0));
    let conflicts = json!([conflict(1, "第三章说他会游泳。")]);
    capture(&store, &admin, &scope, &source, conflicts).await;
    run_pass(&store, &admin, &scope).await;
    pass_on(
        (&store, &admin),
        &scope,
        &source,
        &[addition(1, "他买了船。他去过对岸。")],
    )
    .await;
    shown.push(listed(&store, &admin, &scope).await.remove(0));
    // The author keeps only one of the two additions.
    let again = update(
        &store,
        &scope,
        0x9e82,
        (&id, 5),
        ("林舟", "他怕水。\n\n他买了船。"),
    )
    .await;
    let other = create("other", "桥", json!([1]));
    pass_on((&store, &admin), &scope, &source, &[other]).await;
    shown.push(listed(&store, &admin, &scope).await.remove(0));
    let deleted = delete(&store, &scope, 0x9e83, &id, 6).await;
    let back = create("character", "林舟", json!([1]));
    let refused = pass_on((&store, &admin), &scope, &source, &[back]).await;

    assert_eq!(
        (outcome, again, deleted.is_ok()),
        (applied(&id, 2, 3), applied(&id, 6, 7), true)
    );
    assert_eq!(
        shown,
        [
            "1 林舟 他怕水。 edit background - later",
            "1 林舟 他怕水。||他买了船。 edit background - later",
            "1 林舟 他怕水。||他买了船。他去过对岸。 edit background 第三章说他会游泳。 later",
            "1 林舟 他怕水。||他买了船。 edit background - later",
        ]
    );
    assert_eq!(
        (
            settled(&admin, &refused.run_id).await[3].clone(),
            listed(&store, &admin, &scope).await,
        ),
        (
            json!([["refused", "deleted_by_author", null]]),
            vec![
                "2 林舟 文。 request author - first".to_owned(),
                "3 桥 文。 conversation background - first".to_owned(),
            ],
        )
    );
}

/// ADR 0171: a text of the author of 4,000 characters has no room for an addition, so a pass adds
/// nothing and the text stays complete.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_full_text_of_the_author_stays_complete() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, source) = project(&store, &admin, "9e9").await;
    seed(&admin, &scope, &[(1, "character", "chapter", "林舟")]).await;
    let id = entry_id(&admin, &scope, 1).await;
    let full = "字".repeat(4000);
    let outcome = update(&store, &scope, 0x9ea1, (&id, 1), ("林舟", &full)).await;
    let pass = pass_on(
        (&store, &admin),
        &scope,
        &source,
        &[addition(1, "他买了船。")],
    )
    .await;

    assert_eq!(
        (
            outcome,
            settled(&admin, &pass.run_id).await[3].clone(),
            listed(&store, &admin, &scope).await,
        ),
        (
            applied(&id, 2, 2),
            json!([["refused", "memory_entry_too_long", null]]),
            vec![format!("1 林舟 {full} edit background - later")],
        )
    );
}

/// The command kind and the count of the versions of each Domain Receipt that a cause names.
async fn receipts(admin: &Client, scope: &ProjectScope) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(command_kind, versions) ORDER BY first)::text
           FROM (SELECT receipt.command_kind, count(*) AS versions,
                        min(version.memory_revision) AS first
                   FROM storyos.memory_entry_versions AS version
                   JOIN storyos.domain_receipts AS receipt
                     ON receipt.project_id = version.project_id
                    AND receipt.receipt_id::text = version.cause ->> 'receipt_id'
                  WHERE version.project_id = $1::text::uuid
                  GROUP BY receipt.receipt_id, receipt.command_kind) AS named",
        &[&scope.project_id.as_ref()],
    )
    .await
}

/// Cases 1, 4, 6, and 7 of issue 2642. A new name goes to the two parts of 林舟 with one Receipt,
/// and each part keeps its text, its origin line, its time, and the flag of the other part. A pass
/// does not give the old name back. The name of another character is refused in each class. An edit
/// of the part of the author keeps its class and changes no other part.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_new_name_goes_to_each_part_with_one_receipt() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, source) = project(&store, &admin, "9eb").await;
    let rows = [
        (1, "character", "chapter", "林舟"),
        (2, "character", "author_request", "林舟"),
        (3, "character", "chapter", "老周"),
    ];
    seed(&admin, &scope, &rows).await;
    let (background, author) = (
        entry_id(&admin, &scope, 1).await,
        entry_id(&admin, &scope, 2).await,
    );
    let refused = update(&store, &scope, 0x9ec1, (&author, 1), ("老周", "文。")).await;
    let renamed = update(&store, &scope, 0x9ec2, (&author, 1), ("林渡", "文。")).await;
    let after_name = listed(&store, &admin, &scope).await;
    pass_on(
        (&store, &admin),
        &scope,
        &source,
        &[addition(1, "他买了船。")],
    )
    .await;
    let after_pass = listed(&store, &admin, &scope).await;
    // The flag of the part of the background work stays when the other part gets a new name.
    let edited = update(
        &store,
        &scope,
        0x9ec3,
        (&background, 3),
        ("林渡", "他怕水。"),
    )
    .await;
    let conflicts = json!([conflict(1, "第三章说他会游泳。")]);
    capture(&store, &admin, &scope, &source, conflicts).await;
    run_pass(&store, &admin, &scope).await;
    let both = update(&store, &scope, 0x9ec4, (&author, 2), ("林川", "他会撑船。")).await;

    assert_eq!(
        [refused, renamed, edited, both],
        [
            Err(UpdateMemoryEntryRefusal::Write(MemoryWriteRefusal::Exists(
                3
            ))),
            applied(&author, 2, 5),
            applied(&background, 4, 7),
            applied(&author, 3, 10),
        ]
    );
    assert_eq!(
        (after_name, after_pass, listed(&store, &admin, &scope).await),
        (
            vec![
                "1 林渡 文。 chapter background - first".to_owned(),
                "2 林渡 文。 request author - first".to_owned(),
                "3 老周 文。 chapter background - first".to_owned(),
            ],
            vec![
                "1 林渡 他买了船。 chapter background - later".to_owned(),
                "2 林渡 文。 request author - first".to_owned(),
                "3 老周 文。 chapter background - first".to_owned(),
            ],
            vec![
                "1 林川 他怕水。 edit background 第三章说他会游泳。 later".to_owned(),
                "2 林川 他会撑船。 edit author - later".to_owned(),
                "3 老周 文。 chapter background - first".to_owned(),
            ],
        )
    );
    assert_eq!(
        receipts(&admin, &scope).await,
        json!([
            ["updateMemoryEntry", 2],
            ["updateMemoryEntry", 1],
            ["updateMemoryEntry", 2]
        ])
    );
}

/// The titles of the delete marks of the Project, which a capture and a pass get.
async fn marks(admin: &Client, scope: &ProjectScope) -> Vec<String> {
    let marks = crate::memory_delete_marks::read_delete_marks(admin, scope).await;
    marks.unwrap().into_iter().map(|mark| mark.title).collect()
}

/// ADR 0171: the author deletes 杭小满 and later gives 小满 that name. The mark of the delete then
/// does not apply, so a pass can update the part. The mark of a part of the background work stays
/// when only the part of the author has its name.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_mark_does_not_apply_to_the_name_of_a_current_part() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, source) = project(&store, &admin, "32f").await;
    let rows = [
        (1, "character", "chapter", "杭小满"),
        (2, "character", "chapter", "小满"),
        (3, "character", "chapter", "沈渡"),
        (4, "character", "author_request", "沈渡"),
    ];
    seed(&admin, &scope, &rows).await;
    for (suffix, number) in [(0x3381, 1), (0x3382, 3)] {
        let id = entry_id(&admin, &scope, number).await;
        delete(&store, &scope, suffix, &id, 1).await.unwrap();
    }
    let before = marks(&admin, &scope).await;
    let id = entry_id(&admin, &scope, 2).await;
    let renamed = update(&store, &scope, 0x3383, (&id, 1), ("杭小满", "文。")).await;
    let after = marks(&admin, &scope).await;
    let addition = [addition(2, "他买了船。")];
    let pass = pass_on((&store, &admin), &scope, &source, &addition).await;

    assert!(renamed.is_ok());
    assert_eq!(
        (
            before,
            after,
            settled(&admin, &pass.run_id).await[3].clone()
        ),
        (
            vec!["沈渡".to_owned(), "杭小满".to_owned()],
            vec!["沈渡".to_owned()],
            json!([["applied", null, 2]]),
        )
    );
}

/// ADR 0171: a pass adds a fact to an edited part, and a conflict of the same input gives the part a
/// flag. The flag version keeps the sources of the version before it, with the source of the fact.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_flag_after_an_addition_keeps_the_source_of_the_addition() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, source) = project(&store, &admin, "33a").await;
    seed(&admin, &scope, &[(1, "character", "chapter", "林舟")]).await;
    let id = entry_id(&admin, &scope, 1).await;
    let edited = update(&store, &scope, 0x33b1, (&id, 1), ("林舟", "他怕水。")).await;
    let items = json!([
        scripted("脚本", &[addition(1, "他买了船。")]),
        conflict(1, "第三章说他会游泳。"),
    ]);
    capture(&store, &admin, &scope, &source, items).await;
    run_pass(&store, &admin, &scope).await;

    assert!(edited.is_ok());
    assert_eq!(
        json_of(
            &admin,
            "SELECT jsonb_agg(jsonb_build_array(cause ->> 'kind',
                      jsonb_array_length(source_references)) ORDER BY version)::text
               FROM storyos.memory_entry_versions WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await,
        json!([
            ["seed", 1],
            ["author_edit", 1],
            ["consolidation", 2],
            ["conflict_flag", 2]
        ])
    );
}

/// Case 11 of issue 2642: an edit against an earlier version of a character entry conflicts, and it
/// writes no version.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_edit_of_an_earlier_version_of_a_character_conflicts() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "9ed0").await;
    seed(&admin, &scope, &[(1, "character", "chapter", "林舟")]).await;
    let id = entry_id(&admin, &scope, 1).await;
    let first = update(&store, &scope, 0x9ed1, (&id, 1), ("林舟", "他怕水。")).await;
    let stale = update(&store, &scope, 0x9ed2, (&id, 1), ("林渡", "他会水。")).await;

    assert_eq!(
        (first, stale, flag_lines(&admin, &scope).await),
        (
            applied(&id, 2, 2),
            Ok(TransitionOutcome::Conflicted(
                storyos_core::UpdateMemoryEntryConflict::EntryChanged
            )),
            json!([
                "1 1 1 current chapter 林舟 述。 文。 seed null null",
                "1 2 2 current chapter 林舟 他怕水。 他怕水。 author_edit null null",
            ]),
        )
    );
}
