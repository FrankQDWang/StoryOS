//! The sources of a Memory Entry at the time of a read (issue 2801): the Revision that the capture
//! of a Chapter read after a move and an edit, the Runs of a Conversation, one source for repeated
//! captures and a merge, and the words of a source that the Project does not have.

use serde_json::{Value, json};
use storyos_application::{
    ChapterId, ConversationSelection, DeleteChapterInput, MemoryCaptureSource, ProjectScope,
    UpdateChapterInput,
};
use storyos_core::{MemoryEntrySource, MemorySourceText};

use super::{StoredSource, read_sources, stored_sources};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_load_skill::calls;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_capture_schedule::{Fixture, fixture};
use crate::shared_tests::chapter_list_context::{admitted, head};
use crate::shared_tests::command_sequence_structure::{
    DELETE_CHAPTER, UPDATE_CHAPTER, delete_chapter, update_chapter,
};
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::memory_capture::project;
use crate::shared_tests::memory_capture_tools::conversation_source;
use crate::shared_tests::memory_consolidation::{create, update};
use crate::shared_tests::memory_consolidation_merge::{merge, pass_on, seed};
use crate::statement_cache::Client;

/// The stored sources and the shown sources of the current entry `number`, as the runtime role
/// reads them.
async fn sources(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    number: i64,
) -> (Vec<StoredSource>, Vec<MemoryEntrySource>) {
    let id = "SELECT memory_entry_id::text FROM storyos.memory_entry_versions
               WHERE project_id = $1::text::uuid AND entry_number = $2::text::numeric";
    let project = scope.project_id.as_ref();
    let row = admin.query(id, &[&project, &number.to_string()]).await;
    let id: String = row.unwrap()[0].get(/*idx*/ 0);
    let transaction = store
        .begin_serializable_project_command_transaction(scope)
        .await
        .unwrap();
    let client = &transaction.client;
    let stored = stored_sources(client, scope, &id).await.unwrap();
    let shown = read_sources(client, scope, &id).await.unwrap();
    transaction.rollback().await.unwrap();
    (stored, shown)
}

/// The Chapter at its Authoritative Revision now, as the source of a capture.
async fn chapter_source(f: &Fixture, chapter_id: &str) -> MemoryCaptureSource {
    MemoryCaptureSource::Chapter {
        chapter_id: chapter_id.to_owned(),
        revision_id: head(&f.admin, chapter_id).await.0,
    }
}

/// The stored source of a Chapter whose last capture read `read`, with the head `head`.
fn chapter(chapter_id: &str, read: &str, head: &str) -> StoredSource {
    StoredSource::Chapter {
        chapter_id: chapter_id.to_owned(),
        revision_id: Some(read.to_owned()),
        head_revision_id: Some(head.to_owned()),
    }
}

/// An entry from a Chapter gives the Revision that its capture read. A move of the Chapter gives
/// its new number, and its text is the same. An edit makes the text changed, and the entry still
/// gives the Revision of the capture.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_entry_gives_the_revision_that_its_capture_read_after_a_move_and_an_edit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (f, chapter_a, _) = fixture("713", 0x7140, &["雨夜。"]).await;
    let source = chapter_source(&f, &chapter_a).await;
    let operations = [create("other", "渡口", json!([1]))];
    pass_on((&f.store, &f.admin), &f.scope, &source, &operations).await;
    let read = head(&f.admin, &chapter_a).await.0;
    let now = async || sources(&f.store, &f.admin, &f.scope, 1).await;
    let before = now().await;
    let input = UpdateChapterInput {
        volume_id: None,
        chapter_id: ChapterId::new(chapter_a.as_str()),
        title: "Chapter A".to_owned(),
        order: 2,
        expected_tree_revision: 4,
    };
    let call = issued(&f.store, &f.scope, 0x7143, &UPDATE_CHAPTER, input).await;
    update_chapter(&f.store, &call).await.unwrap();
    let moved = now().await;
    f.edit((2, 0x7144), &chapter_a, &["风。"]).await;
    let edited = now().await;
    let new = head(&f.admin, &chapter_a).await.0;
    let shown = |address, text| vec![MemoryEntrySource::Chapter { address, text }];

    assert_ne!(read, new);
    assert_eq!(
        [before, moved, edited],
        [
            (
                vec![chapter(&chapter_a, &read, &read)],
                shown(1, MemorySourceText::Same)
            ),
            (
                vec![chapter(&chapter_a, &read, &read)],
                shown(2, MemorySourceText::Same)
            ),
            (
                vec![chapter(&chapter_a, &read, &new)],
                shown(2, MemorySourceText::Changed)
            ),
        ]
    );
}

/// An entry of two captures of one Conversation names the Conversation one time, with the Runs of
/// each capture.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_entry_of_a_conversation_gives_the_runs_of_each_capture() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = project(&store, &admin, "715").await;
    let MemoryCaptureSource::Conversation {
        conversation_id,
        first_run_id,
        ..
    } = first.clone()
    else {
        panic!("the source is a Conversation");
    };
    let operations = [create("character", "林舟", json!([1]))];
    pass_on((&store, &admin), &scope, &first, &operations).await;
    let mut later = Vec::new();
    for prefix in ["716", "717"] {
        let conversation = ConversationSelection::Existing {
            conversation_id: conversation_id.clone(),
        };
        let run_id = admitted(&store, &scope, &chapter_id, prefix, "继续。", conversation).await;
        complete(&store, &admin, &scope, &run_id).await;
        later.push(run_id);
    }
    let second = MemoryCaptureSource::Conversation {
        conversation_id: conversation_id.clone(),
        first_run_id: later[0].clone(),
        last_run_id: later[1].clone(),
    };
    pass_on((&store, &admin), &scope, &second, &[update(1, "他怕水。")]).await;

    assert_eq!(
        sources(&store, &admin, &scope, 1).await.1,
        [MemoryEntrySource::Conversation {
            conversation_id,
            runs: vec![
                (first_run_id.clone(), first_run_id),
                (later[0].clone(), later[1].clone())
            ],
        }]
    );
}

/// Two captures of one Chapter give two entries, and a pass merges them with a fact of a
/// Conversation. The result names the Chapter one time, with the Revision of the last capture.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_captures_of_one_chapter_and_a_merge_give_one_source() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (f, chapter_a, _) = fixture("701", 0x7020, &["雨夜。"]).await;
    let stores = (&f.store, &f.admin);
    let old = chapter_source(&f, &chapter_a).await;
    let operations = [create("other", "渡口", json!([1]))];
    pass_on(stores, &f.scope, &old, &operations).await;
    f.edit((2, 0x7023), &chapter_a, &["风。"]).await;
    let new = chapter_source(&f, &chapter_a).await;
    let operations = [create("other", "渡船", json!([1]))];
    pass_on(stores, &f.scope, &new, &operations).await;
    let talk = conversation_source(&f.admin, &f.scope).await;
    let operations = [merge(json!([1, 2]), "渡口")];
    pass_on(stores, &f.scope, &talk, &operations).await;
    let number: i64 = f
        .admin
        .query_one(
            "SELECT entry_number::bigint FROM storyos.memory_entry_versions
              WHERE project_id = $1::text::uuid ORDER BY (state = 'current') DESC,
                    memory_revision DESC LIMIT 1",
            &[&f.scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let (stored, _) = sources(&f.store, &f.admin, &f.scope, number).await;
    let chapters: Vec<_> = (stored.into_iter())
        .filter(|source| matches!(source, StoredSource::Chapter { .. }))
        .collect();
    let head = head(&f.admin, &chapter_a).await.0;

    assert_eq!(chapters, [chapter(&chapter_a, &head, &head)]);
}

/// A Run reads entries whose sources the Project does not have now: a deleted Chapter, and a
/// Chapter and a Conversation of another Project, which give no ID and the words of a missing
/// source. An entry with a Chapter and no capture, and an entry with no reference, say that the
/// record is not there.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_deleted_chapter_another_project_and_an_entry_with_no_reference_give_their_own_words() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (f, chapter_a, fog) = fixture("740", 0x7410, &["雨夜。"]).await;
    let (_, other_chapter, other_talk) = project(&f.store, &f.admin, "742").await;
    let MemoryCaptureSource::Conversation {
        conversation_id: other_talk,
        ..
    } = other_talk
    else {
        panic!("the source is a Conversation");
    };
    let rows = [(1, "甲"), (2, "乙"), (3, "丙"), (4, "丁")]
        .map(|(number, title)| (number, "other", "author_request", title));
    seed(&f.admin, &f.scope, &rows).await;
    let source = chapter_source(&f, &fog).await;
    let operations = [create("other", "雾", json!([1]))];
    pass_on((&f.store, &f.admin), &f.scope, &source, &operations).await;
    let references = [
        (2, json!([{"kind": "chapter", "chapter_id": chapter_a}])),
        (3, json!([{"kind": "chapter", "chapter_id": other_chapter}])),
        (
            4,
            json!([{"kind": "conversation", "conversation_id": other_talk}]),
        ),
    ];
    for (number, references) in references {
        let write = "UPDATE storyos.memory_entry_versions SET source_references = $3::text::jsonb
                      WHERE project_id = $1::text::uuid AND entry_number = $2::text::numeric";
        let (project, number) = (f.scope.project_id.as_ref(), number.to_string());
        let values: [&(dyn tokio_postgres::types::ToSql + Sync); 3] =
            [&project, &number, &references.to_string()];
        f.admin.execute(write, &values).await.unwrap();
    }
    let input = DeleteChapterInput {
        chapter_id: ChapterId::new(fog.as_str()),
        expected_tree_revision: 4,
    };
    let call = issued(&f.store, &f.scope, 0x7413, &DELETE_CHAPTER, input).await;
    delete_chapter(&f.store, &call).await.unwrap();
    let message = "SCRIPT:read_memory_entry 1,2,3,4,5";
    let new = ConversationSelection::New;
    let run_id = admitted(&f.store, &f.scope, &chapter_a, "743", message, new).await;
    complete(&f.store, &f.admin, &f.scope, &run_id).await;
    let calls = calls(&f.admin, &run_id).await;
    let source_line = |call: &Value| {
        let text = call[3].as_str().unwrap();
        let (_, after) = text.split_once("\nchanged_at: ")?;
        Some(after.split("\n\n").next()?.split_once('\n')?.1.to_owned())
    };
    let lines: Vec<_> = calls[1]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(source_line)
        .collect();

    assert_eq!(
        lines,
        [
            "source: not recorded",
            "source_chapters_with_no_recorded_revision: 1",
            "missing_source_chapters: count 1",
            "missing_source_conversations: count 1",
            "missing_source_chapters: count 1",
        ]
    );
}
