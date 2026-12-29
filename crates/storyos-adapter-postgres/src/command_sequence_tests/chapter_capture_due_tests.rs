//! The due write of the schedule row of a Chapter at each Authoritative Commit that changes its
//! text (ADR 0094), over the command kinds of the command sequence. The command sequence has no
//! Redo and no promoted Draft. A created Chapter has an empty text.

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{EditorSessionId, ProjectScope, UndoEditor, UndoLatestAuthorActionInput};

use crate::PostgresProjectReader;
use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal,
};
use crate::shared_tests::command_sequence_structure::{UPDATE_CHAPTER, update_chapter};
use crate::shared_tests::command_sequence_support::{
    issued, run_without_foreign_keys, stores, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::{
    issued_undo, latest_forward, session_chapter_head, undo,
};

/// The row of each Chapter of the Project: the Chapter, its due time, and whether the due time is
/// the time of the last commit of the Chapter and the quiet time of 1 hour. The write precedes
/// the commit row in the transaction, so the due time is at most that time.
async fn chapter_rows(admin: &Client, scope: &ProjectScope) -> Vec<(String, SystemTime, bool)> {
    admin
        .query(
            "SELECT work.source_id::text, work.due_at,
                    work.due_at > max(commit.committed_at) + interval '59 minutes'
                AND work.due_at <= max(commit.committed_at) + interval '1 hour'
               FROM storyos.memory_work_schedules AS work
               JOIN storyos.authoritative_commits AS commit
                 ON (commit.owner_user_id, commit.project_id, commit.manuscript_object_id) =
                    (work.owner_user_id, work.project_id, work.source_id)
              WHERE work.project_id = $1::text::uuid AND work.work_kind = 'chapter_capture'
              GROUP BY work.source_id, work.due_at
              ORDER BY work.source_id",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1), row.get(/*idx*/ 2)))
        .collect()
}

/// The Chapters whose row a step wrote or moved, named by `label`, and whether each new due time
/// is the time of the commit and 1 hour.
fn changed(
    before: &[(String, SystemTime, bool)],
    after: &[(String, SystemTime, bool)],
    label: impl Fn(&str) -> &'static str,
) -> Vec<(&'static str, bool)> {
    let moved = |row: &&(String, SystemTime, bool)| !before.iter().any(|earlier| earlier == *row);
    let rows = after.iter().filter(moved);
    rows.map(|row| (label(&row.0), row.2)).collect()
}

/// One Author Edit that inserts `text` at the start of the Chapter of the Editor Session.
async fn edit(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    session: &str,
    (suffix, text): (u16, &str),
) {
    let chapter = "SELECT chapter_object_id::text FROM storyos.editor_session_base_snapshots
                    WHERE editor_session_id = $1::text::uuid";
    let chapter_id: String = admin
        .query_one(chapter, &[&session])
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let head = session_chapter_head(admin, session).await;
    apply_named_edit(
        store,
        scope,
        NamedEdit {
            editor_session_id: session,
            chapter_id: &chapter_id,
            expected_revision_id: &head,
            suffix: &format!("{suffix:04x}"),
            local_intent_sequence: u64::from(suffix),
            text,
            proposal_target: None,
        },
    )
    .await;
}

/// Each command kind that changes the text of a Chapter writes the due time of the row of that
/// Chapter in its transaction: an accepted Proposal, an Author Edit, and the Author Undo of that
/// edit. A created Chapter and a new title write no row.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_commit_that_changes_the_text_of_a_chapter_writes_the_due_time_of_its_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, input, chapter_a_head) = acceptable_proposal(&store, &admin, 0x8300).await;
    let chapter_of = async |revision_id: &str| -> String {
        let chapter = "SELECT manuscript_object_id::text FROM storyos.authoritative_revisions
                        WHERE revision_id = $1::text::uuid";
        admin
            .query_one(chapter, &[&revision_id])
            .await
            .unwrap()
            .get(/*idx*/ 0)
    };
    let chapter_a = chapter_of(&chapter_a_head).await;
    let chapter_b = chapter_of(&input.expected_authoritative_revision_id).await;
    let label = |chapter_id: &str| match chapter_id {
        id if id == chapter_a => "A",
        id if id == chapter_b => "B",
        _ => "other",
    };
    let session = input.editor_session_id.as_ref().to_owned();
    let mut rows = chapter_rows(&admin, &scope).await;
    let mut steps = vec![(
        "createChapter",
        rows.iter().map(|row| (label(&row.0), row.2)).collect(),
    )];
    let mut step = async |kind: &'static str, rows: &mut Vec<(String, SystemTime, bool)>| {
        let after = chapter_rows(&admin, &scope).await;
        steps.push((kind, changed(rows, &after, label)));
        *rows = after;
    };

    let call = issued(&store, &scope, 0x8370, &ACCEPT_PROPOSAL, input).await;
    accept_proposal(&store, &call).await.unwrap();
    step("acceptProposal", &mut rows).await;
    let rename = storyos_application::UpdateChapterInput {
        volume_id: None,
        chapter_id: storyos_application::ChapterId::new(chapter_b.as_str()),
        title: "Renamed".to_owned(),
        order: 2,
        expected_tree_revision: 3,
    };
    let call = issued(&store, &scope, 0x8371, &UPDATE_CHAPTER, rename).await;
    update_chapter(&store, &call).await.unwrap();
    step("updateChapter", &mut rows).await;
    edit(&store, &admin, &scope, &session, (0x8372, "Rain. ")).await;
    step("applyAuthorEdit", &mut rows).await;
    let input = UndoLatestAuthorActionInput {
        editor: Some(UndoEditor {
            editor_session_id: EditorSessionId::new(session.as_str()),
            expected_authoritative_revision_id: session_chapter_head(&admin, &session).await,
        }),
        expected_author_undo_frontier_sequence: latest_forward(&admin, &scope).await,
    };
    let call = issued_undo(&store, &scope, 0x8373, input).await;
    undo(&store, &call).await.unwrap();
    step("undoLatestAuthorAction", &mut rows).await;

    assert_eq!(
        steps,
        [
            ("createChapter", vec![]),
            ("acceptProposal", vec![("B", true)]),
            ("updateChapter", vec![]),
            ("applyAuthorEdit", vec![("A", true)]),
            ("undoLatestAuthorAction", vec![("A", true)]),
        ]
    );
}

/// A later commit of the same Chapter before its due time moves the due time, so a Chapter that
/// the author edits again and again starts no capture.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_later_commit_of_the_chapter_moves_its_due_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, _, _, session) = two_chapter_writer(&store, 0x8310).await;
    edit(&store, &admin, &scope, &session, (0x8380, "Rain. ")).await;
    let first = chapter_rows(&admin, &scope).await;
    edit(&store, &admin, &scope, &session, (0x8381, "Wind. ")).await;
    let second = chapter_rows(&admin, &scope).await;

    assert_eq!(
        (
            first.iter().map(|row| row.2).collect::<Vec<_>>(),
            second.iter().map(|row| row.2).collect::<Vec<_>>(),
            first[0].0 == second[0].0,
            second[0].1 > first[0].1,
        ),
        (vec![true], vec![true], true, true)
    );
}

/// An Acceptance reads the last capture of its Chapter: the due time is 6 hours after the start of
/// that capture when this is later than the quiet time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_after_a_capture_waits_for_the_capture_interval() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, input, _) = acceptable_proposal(&store, &admin, 0x83e0).await;
    let capture = format!(
        "INSERT INTO storyos.memory_captures
           (owner_user_id, project_id, capture_id, run_id, source_kind, chapter_id,
            chapter_revision_id, started_at, state, outcome)
         SELECT owner_user_id, project_id, gen_random_uuid(), gen_random_uuid(), 'chapter',
                manuscript_object_id, revision_id, clock_timestamp() - interval '1 hour',
                'settled', 'no_observation'
           FROM storyos.authoritative_revisions WHERE revision_id = '{}'",
        input.expected_authoritative_revision_id
    );
    run_without_foreign_keys(&admin, &capture).await;
    let call = issued(&store, &scope, 0x83e9, &ACCEPT_PROPOSAL, input).await;
    accept_proposal(&store, &call).await.unwrap();

    let due = "SELECT work.due_at = capture.started_at + interval '6 hours'
                 FROM storyos.memory_work_schedules AS work
                 JOIN storyos.memory_captures AS capture
                   ON (capture.project_id, capture.chapter_id) = (work.project_id, work.source_id)
                WHERE work.project_id = $1::text::uuid AND work.work_kind = 'chapter_capture'";
    let due = admin.query_one(due, &[&scope.project_id.as_ref()]).await;
    assert!(due.unwrap().get::<_, bool>(/*idx*/ 0));
}
