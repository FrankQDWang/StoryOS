//! The place of a deleted Volume or Chapter after later commands and their Author Undo, newest first.

use storyos_application::{
    ChapterId, CreateChapterInput, GetManuscriptTree, OpenChapter, ProjectCommandError,
    UndoApplied, UndoRecords, UpdateChapterInput,
};
use storyos_core::{CreateChapterPlacement, TransitionOutcome};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, UPDATE_CHAPTER, create_chapter, named_call, titled_chapter, titled_volume,
    update_chapter,
};
use crate::shared_tests::command_sequence_support::{applied, seed_project, stores, undo_named};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::delete_structure::{settle_delete_chapter, settle_delete_volume};
use crate::shared_tests::failing_write::with_skipped_update;
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::shared_tests::update_structure::{settle_update_chapter, settle_update_volume, tree};

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_volume_reorders_then_delete_restores_the_original_tree() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let scope = seed_project(&store, "7060").await;
    let mut volumes = Vec::new();
    for index in 0..4 {
        let suffix = format!(
            "{:04x}",
            block_suffix(0x7061, u16::try_from(index).unwrap())
        );
        let title = format!("Volume {}", index + 1);
        volumes.push(titled_volume(&store, &scope, &suffix, &title, index + 1).await);
    }
    let chapter_id = titled_chapter(
        &store,
        &scope,
        "7065",
        &volumes[0],
        "Chapter A",
        /*expected_tree_revision*/ 5,
    )
    .await;
    let GetManuscriptTree::Found(original) = store.get_manuscript_tree(&scope).await.unwrap()
    else {
        panic!("the original tree must exist");
    };
    let deleted = settle_delete_volume(
        &store,
        &scope,
        "7066",
        &volumes[1],
        /*expected_tree_revision*/ 6,
    )
    .await;
    let mut prior_trees = vec![original];
    let mut forward_sequences = vec![applied(&deleted).1.author_action_sequence];
    for (index, order, title) in [(0, 1, "First move"), (1, 3, "Second move")] {
        let GetManuscriptTree::Found(prior) = store.get_manuscript_tree(&scope).await.unwrap()
        else {
            panic!("the live tree must exist");
        };
        prior_trees.push(prior);
        let revision = 7 + index;
        let suffix = format!(
            "{:04x}",
            block_suffix(0x7067, u16::try_from(index).unwrap())
        );
        let updated =
            settle_update_volume(&store, &scope, &suffix, &volumes[3], title, order, revision)
                .await;
        forward_sequences.push(applied(&updated).1.author_action_sequence);
    }
    let editor_session_id = open_session(&store, &scope, "7069").await;
    let OpenChapter::Found(opened) = store
        .open_chapter(&scope, &ChapterId::new(chapter_id))
        .await
        .unwrap()
    else {
        panic!("the retained Chapter must open");
    };
    for (index, (sequence, prior)) in forward_sequences
        .into_iter()
        .zip(prior_trees)
        .rev()
        .enumerate()
    {
        let suffix = format!(
            "{:04x}",
            block_suffix(0x706a, u16::try_from(index).unwrap())
        );
        let undone = undo_named(
            &store,
            &scope,
            &editor_session_id,
            sequence,
            opened.revision_id.as_ref(),
            &suffix,
        )
        .await;
        let TransitionOutcome::Applied(UndoApplied {
            source_sequence,
            records: UndoRecords::Structure { snapshot_id, .. },
            ..
        }) = undone.outcome
        else {
            panic!("Undo must compensate the structural action");
        };
        let GetManuscriptTree::Found(restored) = store.get_manuscript_tree(&scope).await.unwrap()
        else {
            panic!("the compensated tree must exist");
        };
        assert_eq!(source_sequence, sequence);
        assert_eq!(restored.volumes, prior.volumes);
        assert_eq!(restored.tree_revision, prior.tree_revision);
        assert_eq!(restored.snapshot.snapshot_id, snapshot_id);
    }
}

/// A command after the deletion of Chapter 2 of a Volume with four Chapters.
#[derive(Clone, Copy)]
enum AfterDeletion {
    /// Moves Chapter 4 to this place.
    MoveTheLast(u64),
    /// Creates a Chapter before the Chapter with this number.
    CreateBefore(usize),
}

/// Deletes Chapter 2, settles `steps`, and takes back each command. Each Author Undo restores the
/// tree before its command, so Chapter 2 comes back at its place.
async fn undo_restores_each_tree(base: u16, steps: &[AfterDeletion]) {
    let (store, admin) = stores().await;
    let mut offset = 0;
    let mut suffix = || {
        offset += 1;
        format!("{:04x}", block_suffix(base, offset))
    };
    let scope = seed_project(&store, &format!("{base:04x}")).await;
    let volume = titled_volume(&store, &scope, &suffix(), "Volume", 1).await;
    let mut chapters = Vec::new();
    for revision in 2..6 {
        let title = format!("Chapter {}", revision - 1);
        let chapter = titled_chapter(&store, &scope, &suffix(), &volume, &title, revision).await;
        chapters.push(chapter);
    }
    let session = open_session(&store, &scope, &suffix()).await;
    let head = session_chapter_head(&admin, &session).await;

    let mut prior = vec![tree(&store, &scope).await.volumes];
    let deleted = settle_delete_chapter(&store, &scope, &suffix(), &chapters[1], 6).await;
    let mut sequences = vec![applied(&deleted).1.author_action_sequence];
    for (step, revision) in steps.iter().zip(7..) {
        prior.push(tree(&store, &scope).await.volumes);
        let key = suffix();
        sequences.push(match *step {
            AfterDeletion::MoveTheLast(order) => {
                let title = "Chapter 4";
                let moved = settle_update_chapter(
                    &store,
                    &scope,
                    &key,
                    &chapters[3],
                    title,
                    order,
                    revision,
                );
                applied(&moved.await).1.author_action_sequence
            }
            AfterDeletion::CreateBefore(next) => {
                let input = CreateChapterInput {
                    identity: None,
                    volume_id: volume.clone(),
                    title: "New".to_owned(),
                    placement: CreateChapterPlacement::Before {
                        chapter_id: chapters[next - 1].clone(),
                    },
                    expected_tree_revision: revision,
                };
                let call = named_call(&store, &scope, &key, &CREATE_CHAPTER, input).await;
                let created = create_chapter(&store, &call).await.unwrap();
                applied(&created).1.author_action_sequence
            }
        });
    }
    for (sequence, prior) in sequences.into_iter().zip(prior).rev() {
        let undone = undo_named(&store, &scope, &session, sequence, &head, &suffix()).await;
        assert!(matches!(undone.outcome, TransitionOutcome::Applied(_)));
        assert_eq!(tree(&store, &scope).await.volumes, prior);
    }
}

/// Each of the two statements of a reorder changes each live sibling, or the reorder stops.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_chapter_reorder_with_a_skipped_row_gives_its_fault() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "1390").await;
    let volume = titled_volume(&store, &scope, "1391", "Volume", 1).await;
    titled_chapter(&store, &scope, "1392", &volume, "Chapter 1", 2).await;
    let chapter = titled_chapter(&store, &scope, "1393", &volume, "Chapter 2", 3).await;
    let input = UpdateChapterInput {
        volume_id: None,
        chapter_id: ChapterId::new(chapter),
        title: "Chapter 2".to_owned(),
        order: 1,
        expected_tree_revision: 4,
    };
    let call = named_call(&store, &scope, "1394", &UPDATE_CHAPTER, input).await;
    let table = "storyos.manuscript_objects";
    for skipped in [
        "NEW.tree_order > OLD.tree_order",
        "NEW.tree_order < OLD.tree_order",
    ] {
        let moved =
            with_skipped_update(&admin, table, skipped, update_chapter(&store, &call)).await;
        let Err(ProjectCommandError::Unavailable(fault)) = moved else {
            panic!("the reorder must stop: {moved:?}");
        };
        assert_eq!(
            fault.to_string(),
            "the live siblings changed under FOR UPDATE"
        );
    }
    assert!(update_chapter(&store, &call).await.is_ok());
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_chapter_reorders_then_delete_restores_the_original_tree() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    undo_restores_each_tree(
        /*base*/ 0x7070,
        &[AfterDeletion::MoveTheLast(1), AfterDeletion::MoveTheLast(3)],
    )
    .await;
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_a_chapter_create_then_delete_restores_the_original_tree() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    undo_restores_each_tree(/*base*/ 0x7000, &[AfterDeletion::CreateBefore(3)]).await;
}

/// The create gives a new key to the Chapter before the removed one too.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_a_create_at_the_start_then_delete_restores_the_original_tree() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    undo_restores_each_tree(/*base*/ 0x38f0, &[AfterDeletion::CreateBefore(1)]).await;
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_second_chapter_create_after_a_deletion_applies() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    undo_restores_each_tree(/*base*/ 0x1190, &[AfterDeletion::CreateBefore(3); 2]).await;
}
