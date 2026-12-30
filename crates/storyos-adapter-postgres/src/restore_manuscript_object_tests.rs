//! The deleted Chapters and Volumes of the tree read, and the restore of one with its Author Undo: the
//! place, the time, the Current Chapter, the text, and the open Proposals. `command_sequence_tests/`
//! owns replay, rollback, and evidence.

use storyos_application::{
    ChapterId, DeletedChapter, EditorSessionId, OpenChapter, ProjectScope, UndoEditor,
    UndoLatestAuthorActionInput,
};
use storyos_core::{RestoreCurrent, TransitionOutcome};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_secondary_operation::{
    chapter_blocks, two_operation_proposal,
};
use crate::shared_tests::command_sequence_structure::{titled_chapter, titled_volume};
use crate::shared_tests::command_sequence_support::{applied, seed_project, stores};
use crate::shared_tests::command_sequence_undo::{
    issued_undo, latest_forward, session_chapter_head, undo,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};
use crate::shared_tests::delete_structure::{
    settle_delete_chapter, settle_delete_volume, settle_restore,
};
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::shared_tests::update_structure::{settle_update_chapter, tree};
use crate::statement_cache::Client;

/// One Project whose tree the author changes. Each command has the next suffix of the two bases.
struct Author<'s> {
    store: &'s PostgresProjectReader,
    admin: &'s Client,
    scope: ProjectScope,
    bases: [u16; 2],
    step: u8,
}

impl<'s> Author<'s> {
    async fn new(store: &'s PostgresProjectReader, admin: &'s Client, bases: [u16; 2]) -> Self {
        let scope = seed_project(store, &format!("{:04x}", bases[0])).await;
        Self::of(store, admin, scope, bases)
    }

    fn of(
        store: &'s PostgresProjectReader,
        admin: &'s Client,
        scope: ProjectScope,
        bases: [u16; 2],
    ) -> Self {
        Self {
            store,
            admin,
            scope,
            bases,
            step: 0,
        }
    }

    fn next_number(&mut self) -> u16 {
        self.step += 1;
        let base = self.bases[usize::from(self.step / 16)];
        block_suffix(base, (self.step % 16).into())
    }

    fn next(&mut self) -> String {
        format!("{:04x}", self.next_number())
    }

    async fn revision(&self) -> u64 {
        tree(self.store, &self.scope).await.tree_revision
    }

    async fn volume(&mut self, title: &str) -> String {
        let (suffix, revision) = (self.next(), self.revision().await);
        titled_volume(self.store, &self.scope, &suffix, title, revision).await
    }

    async fn chapter(&mut self, volume_id: &str, title: &str) -> String {
        let (suffix, revision) = (self.next(), self.revision().await);
        titled_chapter(self.store, &self.scope, &suffix, volume_id, title, revision).await
    }

    async fn delete_chapter(&mut self, chapter_id: &str) {
        let (suffix, revision) = (self.next(), self.revision().await);
        applied(
            &settle_delete_chapter(self.store, &self.scope, &suffix, chapter_id, revision).await,
        );
    }

    async fn delete_volume(&mut self, volume_id: &str) {
        let (suffix, revision) = (self.next(), self.revision().await);
        applied(&settle_delete_volume(self.store, &self.scope, &suffix, volume_id, revision).await);
    }

    async fn update_chapter(&mut self, chapter_id: &str, title: &str, order: u64) {
        let (suffix, revision) = (self.next(), self.revision().await);
        let scope = &self.scope;
        applied(
            &settle_update_chapter(
                self.store, scope, &suffix, chapter_id, title, order, revision,
            )
            .await,
        );
    }

    /// Whether the restore opened its Chapter.
    async fn restore(&mut self, id: &str) -> bool {
        let (suffix, revision) = (self.next(), self.revision().await);
        let settled = settle_restore(self.store, &self.scope, &suffix, id, revision).await;
        applied(&settled).0.current == RestoreCurrent::SelectRestored
    }

    /// The Author Undo of the latest action, with a new Editor Session when a Chapter is open.
    async fn undo(&mut self) {
        let editor = match self.open_chapter().await {
            Some(_) => {
                let session = self.next();
                let session = open_session(self.store, &self.scope, &session).await;
                Some(UndoEditor {
                    expected_authoritative_revision_id: session_chapter_head(self.admin, &session)
                        .await,
                    editor_session_id: EditorSessionId::new(session),
                })
            }
            None => None,
        };
        let input = UndoLatestAuthorActionInput {
            editor,
            expected_author_undo_frontier_sequence: latest_forward(self.admin, &self.scope).await,
        };
        let suffix = self.next_number();
        let call = issued_undo(self.store, &self.scope, suffix, input).await;
        let undone = undo(self.store, &call).await.unwrap();
        assert!(
            matches!(undone.outcome, TransitionOutcome::Applied(_)),
            "{undone:?}"
        );
    }

    async fn open_chapter(&self) -> Option<String> {
        let opened = self.store.read_project(&self.scope).await.unwrap().unwrap();
        (opened.project.current_chapter_id).map(|chapter| chapter.as_ref().to_owned())
    }

    /// The live tree, as `A: 1, 2 | B:`.
    async fn live(&self) -> String {
        let volumes = tree(self.store, &self.scope).await.volumes;
        let volumes = volumes.iter().map(|volume| {
            let chapters = volume.chapters.iter().map(|chapter| chapter.title.as_str());
            let chapters: Vec<_> = chapters.collect();
            format!("{}: {}", volume.title, chapters.join(", "))
        });
        volumes.collect::<Vec<_>>().join(" | ")
    }

    async fn deleted(&self) -> Vec<DeletedChapter> {
        tree(self.store, &self.scope).await.deleted.chapters
    }

    /// The titles of the deleted Chapters, and after `|` those of the deleted Volumes.
    async fn deleted_titles(&self) -> String {
        let deleted = tree(self.store, &self.scope).await.deleted;
        let chapters: Vec<_> = (deleted.chapters.iter())
            .map(|chapter| chapter.title.as_str())
            .collect();
        let volumes: Vec<_> = (deleted.volumes.iter())
            .map(|volume| volume.title.as_str())
            .collect();
        format!("{} | {}", chapters.join(", "), volumes.join(", "))
    }
}

/// The neighbours of a deleted Chapter get another title, move, and are deleted. A reorder keeps the key
/// of a deleted Chapter, so the third Chapter comes back as the third one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_restored_chapter_comes_back_at_its_place_after_changes_of_its_neighbours() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = Author::new(&store, &admin, [0x4e80, 0x4e90]).await;
    let volume = author.volume("A").await;
    let mut chapters = Vec::new();
    for title in ["1", "2", "3", "4", "5"] {
        chapters.push(author.chapter(&volume, title).await);
    }
    let [_, second, third, fourth, fifth] = &chapters[..] else {
        panic!("five Chapters");
    };
    author.delete_chapter(third).await;
    author.update_chapter(second, "two", /*order*/ 2).await;
    author.update_chapter(fifth, "5", /*order*/ 1).await;
    author.delete_chapter(fourth).await;
    assert_eq!(author.live().await, "A: 5, 1, two");
    assert_eq!(author.deleted_titles().await, "4, 3 | ");

    // The first of two deletes comes back first.
    assert!(!author.restore(third).await);
    assert_eq!(author.live().await, "A: 5, 1, 3, two");
    assert!(!author.restore(fourth).await);
    assert_eq!(author.live().await, "A: 5, 1, 3, two, 4");
    assert_eq!(author.deleted_titles().await, " | ");

    // ⌘Z of each restore, and then of the commands from before them.
    author.undo().await;
    assert_eq!(author.live().await, "A: 5, 1, 3, two");
    author.undo().await;
    assert_eq!(author.deleted_titles().await, "4, 3 | ");
    author.undo().await;
    assert_eq!(author.live().await, "A: 5, 1, two, 4");
    author.undo().await;
    assert_eq!(author.live().await, "A: 1, two, 4, 5");
    author.undo().await;
    author.undo().await;
    assert_eq!(author.live().await, "A: 1, 2, 3, 4, 5");
}

/// The list has the Chapters that the author deleted, the latest delete first, each with the time of the
/// delete, its character count, and the Chapter after it. A creation that ⌘Z took back is not in it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_tree_gives_each_deleted_chapter_with_its_time_its_count_and_its_place() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = Author::new(&store, &admin, [0x4eb0, 0x4ec0]).await;
    let volume = author.volume("A").await;
    let first = author.chapter(&volume, "1").await;
    let second = author.chapter(&volume, "2").await;
    let third = author.chapter(&volume, "3").await;
    author.chapter(&volume, "taken back").await;
    author.undo().await;
    assert_eq!(author.live().await, "A: 1, 2, 3");
    assert_eq!(author.deleted_titles().await, " | ");

    let session = author.next();
    let session = open_session(&store, &author.scope, &session).await;
    let head = session_chapter_head(&admin, &session).await;
    let suffix = author.next();
    let edit = NamedEdit {
        editor_session_id: &session,
        chapter_id: &first,
        expected_revision_id: &head,
        suffix: &suffix,
        local_intent_sequence: 1,
        text: "雨夜 来客。",
        proposal_target: None,
    };
    apply_named_edit(&store, &author.scope, edit).await;
    let text = chapter_blocks(&store, &author.scope, &first).await;

    author.delete_chapter(&second).await;
    author.delete_chapter(&first).await;
    author.delete_chapter(&third).await;
    let deleted = author.deleted().await;
    let observed: Vec<_> = (deleted.iter())
        .map(|chapter| {
            (
                chapter.title.as_str(),
                chapter.character_count,
                chapter.next_chapter_id.as_ref().map(ChapterId::as_ref),
                chapter.volume_id.as_ref(),
            )
        })
        .collect();
    let volume_id = volume.as_str();
    assert_eq!(
        observed,
        [
            ("3", 0, None, volume_id),
            ("1", 6, Some(second.as_str()), volume_id),
            ("2", 0, Some(third.as_str()), volume_id),
        ]
    );
    // The time is that of the Receipt of the delete, also after a restore and its ⌘Z.
    let receipts: Vec<String> = admin
        .query(
            "SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
               FROM storyos.domain_receipts
              WHERE project_id = $1::text::uuid AND command_kind = 'deleteChapter'
              ORDER BY created_at DESC",
            &[&author.scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
    let times: Vec<_> = (deleted.iter())
        .map(|chapter| chapter.deleted_at.clone())
        .collect();
    assert_eq!(times, receipts);
    assert!(author.restore(&first).await);
    assert_eq!(
        chapter_blocks(&store, &author.scope, &first).await,
        text,
        "the text comes back"
    );
    author.undo().await;
    assert_eq!(author.deleted().await, deleted);
}

/// Another Editor Session writes in a new Chapter. ⌘Z takes that text back before it can take the creation
/// back, so a Chapter that goes away with its creation is empty, and the list does not have it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_creation_goes_back_only_after_the_text_of_another_editor_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = Author::new(&store, &admin, [0x5140, 0x5150]).await;
    let volume = author.volume("A").await;
    let chapter = author.chapter(&volume, "new").await;
    let empty = chapter_blocks(&store, &author.scope, &chapter).await;
    let session = author.next();
    let session = open_session(&store, &author.scope, &session).await;
    let head = session_chapter_head(&admin, &session).await;
    let suffix = author.next();
    let edit = NamedEdit {
        editor_session_id: &session,
        chapter_id: &chapter,
        expected_revision_id: &head,
        suffix: &suffix,
        local_intent_sequence: 1,
        text: "另一个标签页的字。",
        proposal_target: None,
    };
    apply_named_edit(&store, &author.scope, edit).await;
    assert_ne!(chapter_blocks(&store, &author.scope, &chapter).await, empty);

    // `undo` opens its own Editor Session.
    author.undo().await;
    assert_eq!(author.live().await, "A: new");
    assert_eq!(chapter_blocks(&store, &author.scope, &chapter).await, empty);
    author.undo().await;
    assert_eq!(author.live().await, "A: ");
    assert_eq!(author.deleted_titles().await, " | ");
}

/// The Volume of the Chapter is deleted too. It comes back with the Chapter, and its other deleted Chapter
/// stays in the list.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_deleted_volume_comes_back_with_its_chapter_or_alone() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = Author::new(&store, &admin, [0x4ed0, 0x4ee0]).await;
    let first_volume = author.volume("A").await;
    let volume = author.volume("B").await;
    let last_volume = author.volume("C").await;
    author.chapter(&first_volume, "1").await;
    let second = author.chapter(&volume, "2").await;
    let third = author.chapter(&volume, "3").await;
    author.delete_chapter(&second).await;
    author.delete_chapter(&third).await;
    author.delete_volume(&volume).await;
    assert_eq!(author.live().await, "A: 1 | C: ");
    assert_eq!(author.deleted_titles().await, "3, 2 | B");
    let deleted = tree(&store, &author.scope).await.deleted;
    let next = deleted.volumes[0].next_volume_id.as_ref();
    assert_eq!(next.map(AsRef::as_ref), Some(last_volume.as_str()));

    assert!(!author.restore(&third).await);
    assert_eq!(author.live().await, "A: 1 | B: 3 | C: ");
    assert_eq!(author.deleted_titles().await, "2 | ");
    author.undo().await;
    assert_eq!(tree(&store, &author.scope).await.deleted, deleted);

    assert!(!author.restore(&volume).await);
    assert_eq!(author.live().await, "A: 1 | B:  | C: ");
    author.undo().await;
    assert_eq!(tree(&store, &author.scope).await.deleted, deleted);
}

/// In a Project with no Chapter, the restored Chapter opens, and the Undo closes it. In a Project with an
/// open Chapter, the restore keeps it, and an Undo that takes the open Chapter away opens the earlier one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_restore_opens_its_chapter_only_when_no_chapter_is_open() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = Author::new(&store, &admin, [0x4f10, 0x4f20]).await;
    let volume = author.volume("A").await;
    let first = author.chapter(&volume, "1").await;
    let second = author.chapter(&volume, "2").await;
    author.delete_chapter(&second).await;
    author.delete_chapter(&first).await;
    assert_eq!(author.open_chapter().await, None);

    assert!(author.restore(&first).await);
    assert_eq!(author.open_chapter().await, Some(first.clone()));
    author.undo().await;
    assert_eq!(author.open_chapter().await, None);
    assert!(author.restore(&first).await);
    assert!(!author.restore(&second).await);
    assert_eq!(author.open_chapter().await, Some(first.clone()));

    // The author opens the restored Chapter in one Editor Session, and ⌘Z removes it.
    let session = author.next();
    let session = open_session(&store, &author.scope, &session).await;
    let opened = "UPDATE storyos.projects SET current_chapter_id = $2::text::uuid
                   WHERE project_id = $1::text::uuid";
    let project_id = author.scope.project_id.as_ref().to_owned();
    admin
        .execute(opened, &[&project_id, &second])
        .await
        .unwrap();
    let OpenChapter::Found(chapter) = store
        .open_chapter(&author.scope, &ChapterId::new(second.clone()))
        .await
        .unwrap()
    else {
        panic!("the restored Chapter opens");
    };
    let head = chapter.revision_id.as_ref();
    crate::shared_tests::command_sequence_undo::edit_in_chapter_of(&admin, &session, head).await;
    author.undo().await;
    assert_eq!(author.open_chapter().await, Some(first.clone()));
    let base: String = admin
        .query_one(
            "SELECT chapter_object_id::text FROM storyos.editor_session_base_snapshots
              WHERE editor_session_id = $1::text::uuid",
            &[&session],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    assert_eq!(base, first);
}

/// The open Proposals of a deleted Chapter come back with it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_open_proposals_come_back_with_their_chapter() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = two_operation_proposal(&store, &admin, /*base*/ 0x5fe0).await;
    let chapter_id = proposal.chapter_id.as_str();
    let mut author = Author::of(&store, &admin, proposal.scope.clone(), [0x4f30, 0x4f40]);
    let open = async || {
        let listed = store.list_open_proposals(&proposal.scope, chapter_id);
        listed.await.unwrap().map(|list| list.items)
    };
    let before = open().await;
    assert_eq!(before.as_ref().map(Vec::len), Some(1));
    author.delete_chapter(chapter_id).await;
    assert_eq!(open().await, None);
    author.restore(chapter_id).await;
    assert_eq!(open().await, before);
}

/// The constraint or the message that refuses `statement` at the end of its transaction, or `ok`. No row
/// stays.
async fn refusal_of(admin: &Client, statement: &str) -> String {
    let checked = format!("BEGIN; {statement}; SET CONSTRAINTS ALL IMMEDIATE; ROLLBACK;");
    let Err(error) = admin.batch_execute(&checked).await else {
        return "ok".to_owned();
    };
    admin.batch_execute("ROLLBACK").await.unwrap();
    let error = error.as_db_error().unwrap();
    (error.constraint().unwrap_or_else(|| error.message())).to_owned()
}

/// Migration 0027: the Activity of a restore names a Chapter or the removal of a Volume, and its Receipt
/// has no Revision.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_store_refuses_a_restore_with_no_removal_and_one_with_a_revision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = Author::new(&store, &admin, [0x4f60, 0x4f70]).await;
    let volume = author.volume("A").await;
    let chapter = author.chapter(&volume, "1").await;
    author.delete_chapter(&chapter).await;
    author.restore(&chapter).await;
    let receipt = format!(
        "receipt_id = (SELECT receipt_id FROM storyos.domain_receipts
                        WHERE project_id = '{}'::uuid AND command_kind = 'restoreManuscriptObject')",
        author.scope.project_id.as_ref()
    );
    let activity_to = |payload: &str| {
        format!(
            "UPDATE storyos.project_activity_event_payloads SET payload = payload || '{payload}'
              WHERE {receipt}"
        )
    };
    let checked = format!(
        "UPDATE storyos.domain_receipts SET result_payload = result_payload WHERE {receipt}"
    );
    let with_a_revision = format!(
        "INSERT INTO storyos.authoritative_revision_envelopes
           (owner_user_id, project_id, manuscript_object_id, revision_id, parent_revision_id,
            schema_revision, creator_kind, creator_ref, receipt_id, receipt_result_kind,
            cause_kind, payload_digest)
         SELECT owner_user_id, project_id, head.manuscript_object_id, head.current_revision_id,
                head.current_revision_id, 'storyos.authoritative-revision-envelope.v1',
                'author_command_admission', author_command_admission_id, receipt_id, result_kind,
                'direct_author_action', 'sha256:test'
           FROM storyos.domain_receipts
           JOIN storyos.authoritative_heads AS head USING (owner_user_id, project_id)
          WHERE {receipt}; {checked}"
    );
    let no_removal = r#"{"chapter_id": null, "chapter_removal_receipt_id": null}"#;
    let of_a_volume = r#"{"chapter_id": null, "chapter_removal_receipt_id": null,
                          "volume_removal_receipt_id": "018f0000-0000-7001-8000-000000004f5f"}"#;
    let mut observed = Vec::new();
    for statement in [
        activity_to("{}"),
        activity_to(of_a_volume),
        activity_to(no_removal),
        checked,
        with_a_revision,
    ] {
        observed.push(refusal_of(&admin, &statement).await);
    }
    assert_eq!(
        observed,
        [
            "ok",
            "ok",
            "project_activity_event_payloads_shape",
            "ok",
            "restoreManuscriptObject applied requires one restore Activity and one structure Commit",
        ],
    );
}
