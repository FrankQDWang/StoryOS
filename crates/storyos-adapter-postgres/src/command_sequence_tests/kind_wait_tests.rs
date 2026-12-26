//! The waits of a Rejection and of each kind of tree command on a warm connection (#2672).

use storyos_application::{
    ChapterId, CreateChapterInput, CreateVolumeInput, DeleteChapterInput, DeleteVolumeInput,
    ProjectScope, UpdateChapterInput, UpdateVolumeInput, VolumeId, create_editor_session,
};
use storyos_core::{CreateChapterPlacement, ReceiptResult};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_proposal_decision::{
    REJECT_PROPOSAL_OPERATIONS, reject_proposal_operations_call, select_a_later_operation_first,
};
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, CREATE_VOLUME, DELETE_CHAPTER, DELETE_VOLUME, UPDATE_CHAPTER, UPDATE_VOLUME,
};
use crate::shared_tests::command_sequence_support::{applied, issued, seed_project, stores};
use crate::shared_tests::set_current_chapter_authority::open_session_request;
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::waits::counted;

/// One Project whose tree each command changes, with the count of the waits of each command.
struct Tree<'s> {
    store: &'s PostgresProjectReader,
    scope: ProjectScope,
    base: u16,
    revision: u64,
    waits: Vec<(&'static str, usize)>,
}

/// Settles one applied command, counts its waits under `name`, and gives its effect.
macro_rules! settle {
    ($tree:ident, $name:literal, $method:ident, $route:ident, $input:ident { $($field:tt)* }) => {{
        let input = $input { expected_tree_revision: $tree.revision, $($field)* };
        let key = block_suffix($tree.base, $tree.revision as u16);
        let call = issued($tree.store, &$tree.scope, key, &$route, input).await;
        let (settled, count) = counted($tree.store.$method(&call.envelope, &call.input)).await;
        $tree.revision += 1;
        $tree.waits.push(($name, count));
        applied(&settled.unwrap()).0
    }};
}

async fn waits_of_each_kind(
    store: &PostgresProjectReader,
    base: u16,
) -> Vec<(&'static str, usize)> {
    let mut tree = Tree {
        store,
        scope: seed_project(store, &format!("{base:04x}")).await,
        base,
        revision: 1,
        waits: Vec::new(),
    };
    let title = |title: &str| title.to_owned();
    let volume = settle!(
        tree,
        "create a Volume",
        create_volume,
        CREATE_VOLUME,
        CreateVolumeInput { title: title("A") }
    )
    .volume_id;
    let empty = settle!(
        tree,
        "create a second Volume",
        create_volume,
        CREATE_VOLUME,
        CreateVolumeInput { title: title("B") }
    )
    .volume_id;
    let first = settle!(
        tree,
        "create the first Chapter",
        create_chapter,
        CREATE_CHAPTER,
        CreateChapterInput {
            volume_id: volume.clone(),
            title: title("1"),
            placement: CreateChapterPlacement::Append,
        }
    )
    .chapter_id;
    let second = settle!(
        tree,
        "create a Chapter at the end",
        create_chapter,
        CREATE_CHAPTER,
        CreateChapterInput {
            volume_id: volume.clone(),
            title: title("2"),
            placement: CreateChapterPlacement::Append,
        }
    )
    .chapter_id;
    settle!(
        tree,
        "create a Chapter in the middle",
        create_chapter,
        CREATE_CHAPTER,
        CreateChapterInput {
            volume_id: volume.clone(),
            title: title("3"),
            placement: CreateChapterPlacement::After {
                chapter_id: first.clone()
            },
        }
    );
    settle!(
        tree,
        "rename a Chapter",
        update_chapter,
        UPDATE_CHAPTER,
        UpdateChapterInput {
            chapter_id: ChapterId::new(&first),
            title: title("4"),
            order: 1
        }
    );
    settle!(
        tree,
        "move a Chapter",
        update_chapter,
        UPDATE_CHAPTER,
        UpdateChapterInput {
            chapter_id: ChapterId::new(&first),
            title: title("4"),
            order: 2
        }
    );
    settle!(
        tree,
        "rename a Volume",
        update_volume,
        UPDATE_VOLUME,
        UpdateVolumeInput {
            volume_id: VolumeId::new(&volume),
            title: title("C"),
            order: 1
        }
    );
    settle!(
        tree,
        "move a Volume",
        update_volume,
        UPDATE_VOLUME,
        UpdateVolumeInput {
            volume_id: VolumeId::new(&volume),
            title: title("C"),
            order: 2
        }
    );
    settle!(
        tree,
        "delete a Chapter",
        delete_chapter,
        DELETE_CHAPTER,
        DeleteChapterInput {
            chapter_id: ChapterId::new(&second)
        }
    );
    for session in [0xd, 0xe] {
        let request = open_session_request(
            store,
            &tree.scope,
            &format!("{:04x}", block_suffix(base, session)),
        )
        .await;
        create_editor_session(store, &request).await.unwrap();
    }
    settle!(
        tree,
        "delete the open Chapter of two Editor Sessions",
        delete_chapter,
        DELETE_CHAPTER,
        DeleteChapterInput {
            chapter_id: ChapterId::new(&first)
        }
    );
    settle!(
        tree,
        "delete a Volume",
        delete_volume,
        DELETE_VOLUME,
        DeleteVolumeInput {
            volume_id: VolumeId::new(&empty)
        }
    );
    tree.waits
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_kind_of_tree_command_on_a_warm_connection_has_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    // The first command of each kind prepares each statement on the connection.
    waits_of_each_kind(&store, /*base*/ 0x21e0).await;

    assert_eq!(
        waits_of_each_kind(&store, /*base*/ 0x23c0).await,
        [
            ("create a Volume", 13),
            ("create a second Volume", 13),
            ("create the first Chapter", 19),
            ("create a Chapter at the end", 19),
            ("create a Chapter in the middle", 21),
            ("rename a Chapter", 13),
            ("move a Chapter", 15),
            ("rename a Volume", 13),
            ("move a Volume", 15),
            ("delete a Chapter", 16),
            ("delete the open Chapter of two Editor Sessions", 20),
            ("delete a Volume", 14),
        ]
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_rejection_on_a_warm_connection_has_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // The first pass prepares each statement on the connection.
    for [one, three] in [[0x1e40, 0x1e50], [0x1e60, 0x1e70]] {
        observed.clear();
        for (base, selected) in [(one, 1), (three, 3)] {
            let mut call = reject_proposal_operations_call(&store, &admin, base).await;
            for _ in 1..selected {
                select_a_later_operation_first(&admin, &mut call).await;
            }
            let scope = &call.envelope.project_scope;
            // The second Rejection of the same Operations is refused.
            for key in [
                block_suffix(base, /*offset*/ 10),
                block_suffix(base, /*offset*/ 11),
            ] {
                let input = call.input.clone();
                let call = issued(&store, scope, key, &REJECT_PROPOSAL_OPERATIONS, input).await;
                let (settled, waits) =
                    counted(store.reject_proposal_operations(&call.envelope, &call.input)).await;
                observed.push((selected, settled.unwrap().outcome.receipt_result(), waits));
            }
        }
    }

    assert_eq!(
        observed,
        [
            (1, ReceiptResult::AuthoritativeApplied, 11),
            (1, ReceiptResult::Refused, 8),
            (3, ReceiptResult::AuthoritativeApplied, 13),
            (3, ReceiptResult::Refused, 8),
        ]
    );
}
