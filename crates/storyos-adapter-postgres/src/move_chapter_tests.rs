//! The move of a Chapter to another Volume: its classification, its effect rows, and its Author Undo.
//! `command_sequence_tests/` owns replay, rollback, and evidence.

use std::cell::Cell;

use storyos_application::{
    ChapterId, CreateChapterInput, ProjectCommandError, ProjectScope, StructureAuthority,
    UpdateChapterInput, UpdateChapterSettlement, VolumeId,
};
use storyos_core::{CreateChapterPlacement, ReceiptResult, TransitionOutcome};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, UPDATE_CHAPTER, create_chapter, named_call, outcome_code, titled_chapter,
    titled_volume, update_chapter,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, applied, replayed_outcome, seed_project, stores, undo_named,
};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::delete_structure::{settle_delete_chapter, settle_delete_volume};
use crate::shared_tests::failing_write::with_skipped_update;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::lead_suffix;
use crate::shared_tests::update_structure::tree;

const MISSING: &str = "018f0000-0000-7001-8000-00000000ffff";

/// A Project whose commands go one after the other, each on the tree revision of the last one.
struct Page<'a> {
    store: &'a PostgresProjectReader,
    scope: ProjectScope,
    lead: u16,
    used: Cell<u16>,
}

impl<'a> Page<'a> {
    /// `first` is the first index of the IDs of the Project in the Fixture lead.
    async fn new(store: &'a PostgresProjectReader, lead: u16, first: u16) -> Self {
        let scope = seed_project(store, &format!("{:04x}", lead_suffix(lead, first))).await;
        Self {
            store,
            scope,
            lead,
            used: Cell::new(first + 1),
        }
    }

    fn suffix(&self) -> String {
        let index = self.used.replace(self.used.get() + 1);
        format!("{:04x}", lead_suffix(self.lead, index))
    }

    async fn revision(&self) -> u64 {
        tree(self.store, &self.scope).await.tree_revision
    }

    async fn volume(&self, title: &str) -> String {
        let revision = self.revision().await;
        titled_volume(self.store, &self.scope, &self.suffix(), title, revision).await
    }

    async fn chapter(&self, volume: &str, title: &str) -> String {
        let revision = self.revision().await;
        let suffix = self.suffix();
        titled_chapter(self.store, &self.scope, &suffix, volume, title, revision).await
    }

    async fn update_call(
        &self,
        (chapter, title): (&str, &str),
        volume: Option<&str>,
        order: u64,
    ) -> CommandCall<UpdateChapterInput> {
        let input = UpdateChapterInput {
            chapter_id: ChapterId::new(chapter),
            volume_id: volume.map(VolumeId::new),
            title: title.to_owned(),
            order,
            expected_tree_revision: self.revision().await,
        };
        let suffix = self.suffix();
        named_call(self.store, &self.scope, &suffix, &UPDATE_CHAPTER, input).await
    }

    async fn update(
        &self,
        chapter: (&str, &str),
        volume: Option<&str>,
        order: u64,
    ) -> UpdateChapterSettlement {
        let call = self.update_call(chapter, volume, order).await;
        update_chapter(self.store, &call).await.unwrap()
    }

    async fn create_before(&self, volume: &str, next: &str) -> StructureAuthority {
        let input = CreateChapterInput {
            identity: None,
            volume_id: volume.to_owned(),
            title: "new".to_owned(),
            placement: CreateChapterPlacement::Before {
                chapter_id: next.to_owned(),
            },
            expected_tree_revision: self.revision().await,
        };
        let suffix = self.suffix();
        let call = named_call(self.store, &self.scope, &suffix, &CREATE_CHAPTER, input).await;
        applied(&create_chapter(self.store, &call).await.unwrap()).1
    }

    async fn delete(&self, chapter: &str) -> StructureAuthority {
        let revision = self.revision().await;
        let suffix = self.suffix();
        applied(&settle_delete_chapter(self.store, &self.scope, &suffix, chapter, revision).await).1
    }

    /// Each Volume with its Chapters, for example `A: a1 a2`.
    async fn outline(&self) -> Vec<String> {
        let tree = tree(self.store, &self.scope).await;
        let volumes = tree.volumes.iter().map(|volume| {
            let chapters = volume.chapters.iter().map(|chapter| chapter.title.as_str());
            let titles: Vec<&str> = chapters.collect();
            format!("{}: {}", volume.title, titles.join(" "))
        });
        volumes.collect()
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_move_puts_the_chapter_at_its_place_of_the_other_volume_or_changes_nothing() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let page = Page::new(&store, 0xc19, 0).await;
    let volume_a = page.volume("A").await;
    let volume_b = page.volume("B").await;
    let deleted = page.volume("C").await;
    let a1 = page.chapter(&volume_a, "a1").await;
    let a2 = page.chapter(&volume_a, "a2").await;
    let a3 = page.chapter(&volume_a, "a3").await;
    page.chapter(&volume_b, "b1").await;
    let revision = page.revision().await;
    let removed =
        settle_delete_volume(&store, &page.scope, &page.suffix(), &deleted, revision).await;
    applied(&removed);
    let other = Page::new(&store, 0xc19, 0x60).await;
    let foreign = other.volume("Foreign").await;

    // The end of the other Volume, with the record that the Author Undo reads.
    let call = page.update_call((&a2, "a2"), Some(&volume_b), 2).await;
    let (result, _) = replayed_outcome(&store, &admin, &call, update_chapter).await;
    assert_eq!(result, "authoritative_applied");
    assert_eq!(page.outline().await, ["A: a1 a3", "B: b1 a2"]);
    let payload = json_of(
        &admin,
        "SELECT payload::text FROM storyos.project_activity_event_payloads
          WHERE receipt_id = $1::text::uuid",
        &[&call.envelope.ids.receipt_id],
    )
    .await;
    assert_eq!(
        payload,
        serde_json::json!({
            "kind": "chapter_updated",
            "chapter_id": a2,
            "title": "a2",
            "tree_revision": page.revision().await.to_string(),
            "order": "2",
            "volume_id": volume_b,
            "prior_title": "a2",
            "prior_order": "2",
            "prior_volume_id": volume_a,
            "prior_next_chapter_id": a3,
        })
    );
    // A place between the Chapters of the other Volume, with a new title.
    page.update((&a3, "A3"), Some(&volume_b), 2).await;
    assert_eq!(page.outline().await, ["A: a1", "B: b1 A3 a2"]);
    // The last Chapter of a Volume, to the first place.
    page.update((&a1, "a1"), Some(&volume_b), 1).await;
    assert_eq!(page.outline().await, ["A: ", "B: a1 b1 A3 a2"]);
    // An empty Volume, and the Volume that has the Chapter already.
    page.update((&a1, "a1"), Some(&volume_a), 1).await;
    page.update((&a2, "a2"), Some(&volume_b), 1).await;
    let last = ["A: a1", "B: a2 b1 A3"];
    assert_eq!(page.outline().await, last);

    let revision = page.revision().await;
    let mut codes = Vec::new();
    for (chapter, volume, order) in [
        ((a1.as_str(), "a1"), MISSING, 1),
        ((a1.as_str(), "a1"), deleted.as_str(), 1),
        ((a1.as_str(), "a1"), foreign.as_str(), 1),
        // A Chapter is no Volume.
        ((a1.as_str(), "a1"), a2.as_str(), 1),
        ((a1.as_str(), "a1"), volume_b.as_str(), 5),
        ((a2.as_str(), "a2"), volume_b.as_str(), 4),
        ((a2.as_str(), "a2"), volume_b.as_str(), 1),
    ] {
        let settled = page.update(chapter, Some(volume), order).await;
        codes.push(outcome_code(&settled.outcome));
    }
    let refused = |reason| (ReceiptResult::Refused, Some(reason));
    assert_eq!(
        codes,
        [
            refused("invalid_volume_join"),
            refused("invalid_volume_join"),
            refused("invalid_volume_join"),
            refused("invalid_volume_join"),
            refused("invalid_order"),
            refused("invalid_order"),
            (ReceiptResult::NoEffect, Some("unchanged")),
        ]
    );
    // A move whose write changes no row stops.
    let call = page.update_call((&a1, "a1"), Some(&volume_b), 1).await;
    let moved = with_skipped_update(
        &admin,
        "storyos.manuscript_objects",
        "NEW.parent_volume_id <> OLD.parent_volume_id",
        update_chapter(&store, &call),
    )
    .await;
    let Err(ProjectCommandError::Unavailable(fault)) = moved else {
        panic!("the move must stop: {moved:?}");
    };
    assert_eq!(
        fault.to_string(),
        "the moved Chapter changed under FOR UPDATE"
    );
    assert_eq!(
        (page.outline().await, page.revision().await),
        (last.map(str::to_owned).to_vec(), revision)
    );
}

/// Each command goes on the tree of the earlier ones. Its Author Undo gives the tree from before it, so a
/// removed Chapter comes back at its place, also when a Chapter beside it moved away and came back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_each_command_around_a_move_restores_the_tree_from_before_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let page = Page::new(&store, 0x949, 0).await;
    let volume_a = page.volume("A").await;
    let volume_b = page.volume("B").await;
    let mut chapters = Vec::new();
    for title in ["a1", "a2", "a3", "a4"] {
        chapters.push(page.chapter(&volume_a, title).await);
    }
    let [a1, a2, a3, a4] = [0, 1, 2, 3].map(|index| chapters[index].as_str());
    let b1 = page.chapter(&volume_b, "b1").await;
    let b2 = page.chapter(&volume_b, "b2").await;
    let session = open_session(&store, &page.scope, &page.suffix()).await;
    let head = session_chapter_head(&admin, &session).await;

    let mut outlines = vec![page.outline().await];
    let mut sequences = Vec::new();
    macro_rules! step {
        ($authority:expr) => {{
            let authority: StructureAuthority = $authority;
            sequences.push(authority.author_action_sequence);
            outlines.push(page.outline().await);
        }};
    }
    macro_rules! moved {
        ($chapter:expr, $title:literal, $volume:expr, $order:literal) => {
            step!(applied(&page.update(($chapter, $title), Some($volume), $order).await).1)
        };
    }
    step!(page.delete(a2).await);
    // The next one of a1 is the removed a2.
    moved!(a1, "a1", &volume_b, 3);
    moved!(a4, "a4", &volume_b, 1);
    step!(page.create_before(&volume_a, a3).await);
    step!(page.delete(&b1).await);
    moved!(a3, "a3", &volume_b, 2);
    // A reorder in the Volume that got the Chapter.
    step!(applied(&page.update((a1, "a1"), None, 1).await).1);
    moved!(a4, "A4", &volume_a, 1);
    step!(page.delete(a4).await);
    moved!(&b2, "b2", &volume_a, 2);
    step!(page.create_before(&volume_b, a1).await);
    assert_eq!(
        outlines,
        [
            ["A: a1 a2 a3 a4", "B: b1 b2"],
            ["A: a1 a3 a4", "B: b1 b2"],
            ["A: a3 a4", "B: b1 b2 a1"],
            ["A: a3", "B: a4 b1 b2 a1"],
            ["A: new a3", "B: a4 b1 b2 a1"],
            ["A: new a3", "B: a4 b2 a1"],
            ["A: new", "B: a4 a3 b2 a1"],
            ["A: new", "B: a1 a4 a3 b2"],
            ["A: A4 new", "B: a1 a3 b2"],
            ["A: new", "B: a1 a3 b2"],
            ["A: new b2", "B: a1 a3"],
            ["A: new b2", "B: new a1 a3"],
        ]
    );

    outlines.pop();
    for (sequence, outline) in sequences.into_iter().zip(outlines).rev() {
        let suffix = page.suffix();
        let undone = undo_named(&store, &page.scope, &session, sequence, &head, &suffix).await;
        assert!(matches!(undone.outcome, TransitionOutcome::Applied(_)));
        assert_eq!(page.outline().await, outline);
    }
}
