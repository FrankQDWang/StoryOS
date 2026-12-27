//! The IDs that the page gives to a new Volume, to a new Chapter, and to its first paragraph (#2676).

use storyos_application::{
    CreateChapterInput, CreateStructureError, CreateVolumeInput, NewChapterIdentity,
    NewIdentityInUse, ProjectCommandError, ProjectScope, RefusableCommandError,
};
use storyos_core::{CreateChapterPlacement, ReceiptResult};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, CREATE_VOLUME, create_chapter, create_volume,
};
use crate::shared_tests::command_sequence_support::{
    applied, issued, issued_with_bytes, seed_owned_project, seed_project, settlement_rows, stores,
    undo_named, with_new_request_ids,
};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::delete_structure::{settle_delete_chapter, settle_delete_volume};
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::shared_tests::update_structure::tree;
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted_groups;

const USER_A: &str = "018f0000-0000-7001-8000-000000000001";
const USER_B: &str = "018f0000-0000-7001-8000-000000000101";

/// An ID of the page. The name has two hex digits, and each test uses the same IDs in its Projects.
fn page_id(name: &str) -> String {
    format!("018f0000-0000-7002-8000-0000000000{name}")
}

fn identity(chapter: &str, block: &str) -> Option<NewChapterIdentity> {
    Some(NewChapterIdentity {
        chapter_id: page_id(chapter),
        first_block_id: page_id(block),
    })
}

fn volume_input(volume: &str, expected_tree_revision: u64) -> CreateVolumeInput {
    CreateVolumeInput {
        volume_id: Some(page_id(volume)),
        title: "Volume".to_owned(),
        expected_tree_revision,
    }
}

fn chapter_input(
    volume: &str,
    [chapter, block]: [&str; 2],
    expected_tree_revision: u64,
) -> CreateChapterInput {
    CreateChapterInput {
        identity: identity(chapter, block),
        volume_id: page_id(volume),
        title: "Chapter".to_owned(),
        placement: CreateChapterPlacement::Append,
        expected_tree_revision,
    }
}

/// Settles a create that applies, and gives the ID of the new item and its Author Action.
async fn new_volume(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    key: u16,
    input: CreateVolumeInput,
) -> (String, u64) {
    let call = issued(store, scope, key, &CREATE_VOLUME, input).await;
    let (created, authority) = applied(&create_volume(store, &call).await.unwrap());
    (created.volume_id, authority.author_action_sequence)
}

async fn new_chapter(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    key: u16,
    input: CreateChapterInput,
) -> (String, u64) {
    let call = issued(store, scope, key, &CREATE_CHAPTER, input).await;
    let (created, authority) = applied(&create_chapter(store, &call).await.unwrap());
    (created.chapter_id, authority.author_action_sequence)
}

/// The paragraphs of a Chapter.
async fn paragraphs(admin: &Client, scope: &ProjectScope, chapter_id: &str) -> Vec<String> {
    let rows = admin
        .query(
            "SELECT manuscript_block_id::text FROM storyos.manuscript_blocks
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
            ],
        )
        .await
        .unwrap();
    rows.iter().map(|row| row.get(/*idx*/ 0)).collect()
}

fn is_in_use<T>(result: &Result<T, CreateStructureError>) -> bool {
    matches!(
        result,
        Err(RefusableCommandError::RefusedBeforeAdmission(
            NewIdentityInUse
        ))
    )
}

/// Each Project takes the same IDs, also the Project of another User: the Server refuses only an ID
/// of the same Project. A create with no ID gets one from the Server.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_create_takes_the_ids_of_the_page_in_each_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for (base, owner) in [(0x24f0, USER_A), (0x2690, USER_A), (0x2800, USER_B)] {
        let scope = seed_owned_project(&store, owner, &format!("{base:04x}")).await;
        let key = |offset| block_suffix(base, offset);

        let (volume, _) = new_volume(&store, &scope, key(1), volume_input("a1", 1)).await;
        let input = chapter_input("a1", ["c1", "b1"], 2);
        let (chapter, _) = new_chapter(&store, &scope, key(2), input).await;
        assert_eq!([&volume, &chapter], [&page_id("a1"), &page_id("c1")]);
        assert_eq!(paragraphs(&admin, &scope, &chapter).await, [page_id("b1")]);

        let input = CreateVolumeInput {
            volume_id: None,
            ..volume_input("a1", 3)
        };
        let (volume, _) = new_volume(&store, &scope, key(3), input).await;
        let input = CreateChapterInput {
            identity: None,
            ..chapter_input("a1", ["c1", "b1"], 4)
        };
        let (chapter, _) = new_chapter(&store, &scope, key(4), input).await;
        let volumes = tree(&store, &scope).await.volumes;
        assert_eq!(volumes[1].volume_id.as_ref(), volume);
        assert_eq!(volumes[0].chapters[1].chapter_id.as_ref(), chapter);
        assert_eq!(paragraphs(&admin, &scope, &chapter).await.len(), 1);
    }
}

/// The Project keeps the row of a deleted item and of an item whose create the author undid, so
/// their IDs stay in use. The refusal comes before the check of the tree revision.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_create_with_an_id_of_the_project_is_refused_and_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = &seed_project(&store, "2890").await;
    let text = |key: u16| format!("{key:04x}");
    // `1`: live. `2`: deleted. `3`: the author undid the create.
    new_volume(&store, scope, 0x2891, volume_input("a1", 1)).await;
    new_volume(&store, scope, 0x2892, volume_input("a2", 2)).await;
    applied(&settle_delete_volume(&store, scope, &text(0x2893), &page_id("a2"), 3).await);
    let input = chapter_input("a1", ["c1", "b1"], 4);
    new_chapter(&store, scope, 0x2894, input).await;
    let input = chapter_input("a1", ["c2", "b2"], 5);
    new_chapter(&store, scope, 0x2895, input).await;
    applied(&settle_delete_chapter(&store, scope, &text(0x2896), &page_id("c2"), 6).await);
    let session = open_session(&store, scope, &text(0x2897)).await;
    let head = session_chapter_head(&admin, &session).await;
    let input = chapter_input("a1", ["c3", "b3"], 7);
    let (_, chapter) = new_chapter(&store, scope, 0x2898, input).await;
    let (_, volume) = new_volume(&store, scope, 0x2899, volume_input("a3", 8)).await;
    for (sequence, key) in [(volume, 0x289a), (chapter, 0x289b)] {
        let undone = undo_named(&store, scope, &session, sequence, &head, &text(key)).await;
        assert_eq!(
            undone.outcome.receipt_result(),
            ReceiptResult::AuthoritativeApplied
        );
    }

    let before = tree(&store, scope).await;
    let present = before.tree_revision;
    let used = ["a1", "a2", "a3", "c1", "c2", "c3"];
    // A refused create leaves its key free, so each one has the same key.
    let volume_key = 0x289c;
    let chapter_key = 0x289d;
    for revision in [present, 1] {
        for volume in used {
            let input = volume_input(volume, revision);
            let call = issued(&store, scope, volume_key, &CREATE_VOLUME, input).await;
            let refused = create_volume(&store, &call).await;
            assert!(is_in_use(&refused), "{volume} {revision}: {refused:?}");
            let receipt_id = &call.envelope.ids.receipt_id;
            assert_eq!(settlement_rows(&admin, receipt_id).await, [0; 5]);
        }
        let chapters = used.map(|chapter| [chapter, "b4"]);
        let blocks = ["b1", "b2", "b3"].map(|block| ["c4", block]);
        for ids in chapters.into_iter().chain(blocks) {
            let input = chapter_input("a1", ids, revision);
            let call = issued(&store, scope, chapter_key, &CREATE_CHAPTER, input).await;
            let refused = create_chapter(&store, &call).await;
            assert!(is_in_use(&refused), "{ids:?} {revision}: {refused:?}");
            let receipt_id = &call.envelope.ids.receipt_id;
            assert_eq!(settlement_rows(&admin, receipt_id).await, [0; 5]);
        }
    }
    assert_eq!(tree(&store, scope).await, before);

    new_volume(&store, scope, volume_key, volume_input("a4", present)).await;
    let input = chapter_input("a1", ["c4", "b4"], present + 1);
    new_chapter(&store, scope, chapter_key, input).await;
}

/// A repeat with its key gives the stored answer. The key with another ID is another command. After
/// a conflict and after a refusal no item has the ID, so a new key takes it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_repeat_of_a_create_with_an_id_gives_its_first_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let scope = &seed_project(&store, "29e0").await;
    let not_applied = [
        (0x29e1, volume_input("a1", 2), ReceiptResult::Conflicted),
        (
            0x29e2,
            CreateVolumeInput {
                title: String::new(),
                ..volume_input("a1", 1)
            },
            ReceiptResult::Refused,
        ),
    ];
    for (key, input, expected) in not_applied {
        let call = issued(&store, scope, key, &CREATE_VOLUME, input).await;
        let settled = create_volume(&store, &call).await.unwrap();
        assert_eq!(settled.outcome.receipt_result(), expected);
    }
    let input = volume_input("a1", 1);
    let volume = issued(&store, scope, /*suffix*/ 0x29e3, &CREATE_VOLUME, input).await;
    let first = create_volume(&store, &volume).await.unwrap();
    let again = create_volume(&store, &with_new_request_ids(&volume)).await;
    assert_eq!(applied(&again.unwrap()), applied(&first));

    let missing = CreateChapterPlacement::After {
        chapter_id: page_id("c9"),
    };
    let not_applied = [
        (
            0x29e4,
            CreateChapterPlacement::Append,
            1,
            ReceiptResult::Conflicted,
        ),
        (0x29e5, missing, 2, ReceiptResult::Refused),
    ];
    for (key, placement, revision, expected) in not_applied {
        let input = CreateChapterInput {
            placement,
            ..chapter_input("a1", ["c1", "b1"], revision)
        };
        let call = issued(&store, scope, key, &CREATE_CHAPTER, input).await;
        let settled = create_chapter(&store, &call).await.unwrap();
        assert_eq!(settled.outcome.receipt_result(), expected);
    }
    let input = chapter_input("a1", ["c1", "b1"], 2);
    let chapter = issued(
        &store,
        scope,
        /*suffix*/ 0x29e6,
        &CREATE_CHAPTER,
        input,
    )
    .await;
    let first = create_chapter(&store, &chapter).await.unwrap();
    let again = create_chapter(&store, &with_new_request_ids(&chapter)).await;
    assert_eq!(applied(&again.unwrap()), applied(&first));

    // The digest of a command covers its body.
    let digest = "sha256:another body".to_owned();
    let input = volume_input("a5", 3);
    let call = issued_with_bytes(
        &store,
        scope,
        /*suffix*/ 0x29e3,
        &CREATE_VOLUME,
        input,
        b"{}",
        digest.clone(),
    );
    let other = create_volume(&store, &call.await).await;
    assert!(is_another_command(&other), "{other:?}");
    let input = chapter_input("a1", ["c5", "b5"], 3);
    let call = issued_with_bytes(
        &store,
        scope,
        /*suffix*/ 0x29e6,
        &CREATE_CHAPTER,
        input,
        b"{}",
        digest,
    );
    let other = create_chapter(&store, &call.await).await;
    assert!(is_another_command(&other), "{other:?}");
}

fn is_another_command<T>(result: &Result<T, CreateStructureError>) -> bool {
    matches!(
        result,
        Err(RefusableCommandError::Command(
            ProjectCommandError::BindingConflict
        ))
    )
}

/// The look at the used IDs goes in the read group of the create, also when it refuses.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_create_with_an_id_has_the_waits_of_a_create_with_no_id() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let mut waits = Vec::new();
    // The first pass prepares each statement on the connection.
    for base in [0x29f0, 0x2a00] {
        waits.clear();
        let scope = seed_project(&store, &format!("{base:04x}")).await;
        let key = |offset| block_suffix(base, offset);
        let no_id = CreateVolumeInput {
            volume_id: None,
            ..volume_input("a1", 2)
        };
        for (offset, input) in [(1, volume_input("a1", 1)), (2, no_id)] {
            let call = issued(&store, &scope, key(offset), &CREATE_VOLUME, input).await;
            let (settled, count) = counted_groups(create_volume(&store, &call)).await;
            applied(&settled.unwrap());
            waits.push(count);
        }
        let no_id = CreateChapterInput {
            identity: None,
            ..chapter_input("a1", ["c1", "b1"], 4)
        };
        for (offset, input) in [(3, chapter_input("a1", ["c1", "b1"], 3)), (4, no_id)] {
            let call = issued(&store, &scope, key(offset), &CREATE_CHAPTER, input).await;
            let (settled, count) = counted_groups(create_chapter(&store, &call)).await;
            applied(&settled.unwrap());
            waits.push(count);
        }
        let used = issued(
            &store,
            &scope,
            key(5),
            &CREATE_VOLUME,
            volume_input("a1", 5),
        )
        .await;
        let (refused, count) = counted_groups(create_volume(&store, &used)).await;
        assert!(is_in_use(&refused), "{refused:?}");
        waits.push(count);
        let input = chapter_input("a1", ["c1", "b2"], 5);
        let used = issued(&store, &scope, key(6), &CREATE_CHAPTER, input).await;
        let (refused, count) = counted_groups(create_chapter(&store, &used)).await;
        assert!(is_in_use(&refused), "{refused:?}");
        waits.push(count);
    }
    assert_eq!(waits, [3, 3, 3, 3, 2, 2]);
}
