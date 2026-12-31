//! The waits of a Rejection, of an Acceptance, and of each kind of tree command on a warm connection
//! (#2672, #2673).

use storyos_application::{
    ChapterId, CreateChapterInput, CreateVolumeInput, DeleteChapterInput, DeleteVolumeInput,
    GetManuscriptTree, ProjectScope, RestoreManuscriptObjectInput, UpdateChapterInput,
    UpdateVolumeInput, VolumeId,
};
use storyos_core::{CreateChapterPlacement, ReceiptResult, TransitionOutcome};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal,
};
use crate::shared_tests::command_sequence_proposal_decision::{
    REJECT_PROPOSAL_OPERATIONS, reject_proposal_operations_call, select_a_later_operation_first,
};
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, CREATE_VOLUME, DELETE_CHAPTER, DELETE_VOLUME, RESTORE_MANUSCRIPT_OBJECT,
    UPDATE_CHAPTER, UPDATE_VOLUME, new_volume,
};
use crate::shared_tests::command_sequence_support::{applied, issued, seed_project, stores};
use crate::shared_tests::command_sequence_undo::edit_in_chapter_of;
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::waits::counted_groups;

/// One Project whose tree each command changes, with the count of the waits of each command.
struct Tree<'s> {
    store: &'s PostgresProjectReader,
    scope: ProjectScope,
    base: u16,
    revision: u64,
    waits: Vec<(&'static str, usize)>,
}

/// Settles one applied command, counts its waits under `name`, compares its response with the stored
/// Project, and gives its effect.
macro_rules! settle {
    ($tree:ident, $name:literal, $method:ident, $route:ident, $input:ident { $($field:tt)* }) => {{
        let input = $input { expected_tree_revision: $tree.revision, $($field)* };
        let key = block_suffix($tree.base, $tree.revision as u16);
        let call = issued($tree.store, &$tree.scope, key, &$route, input).await;
        let (settled, count) = counted_groups($tree.store.$method(&call.envelope, &call.input)).await;
        $tree.revision += 1;
        $tree.waits.push(($name, count));
        let settled = settled.unwrap();
        // The response reads the Project after each write of the command.
        let opened = $tree.store.read_project(&$tree.scope).await.unwrap().unwrap();
        assert_eq!(settled.response, opened.project, "{}", $name);
        let tree = $tree.store.get_manuscript_tree(&$tree.scope).await.unwrap();
        let GetManuscriptTree::Found(tree) = tree else {
            panic!("the Project has a tree");
        };
        assert_eq!(tree.tree_revision, $tree.revision, "{}", $name);
        applied(&settled).0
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
        CreateVolumeInput {
            volume_id: None,
            title: title("A")
        }
    )
    .volume_id;
    // This Volume is only for the later commands.
    let empty = new_volume(store, &tree.scope, block_suffix(base, 2), tree.revision).await;
    tree.revision += 1;
    let first = settle!(
        tree,
        "create the first Chapter",
        create_chapter,
        CREATE_CHAPTER,
        CreateChapterInput {
            identity: None,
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
            identity: None,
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
            identity: None,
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
            volume_id: None,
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
            volume_id: None,
            chapter_id: ChapterId::new(&first),
            title: title("4"),
            order: 2
        }
    );
    settle!(
        tree,
        "move a Chapter to another Volume",
        update_chapter,
        UPDATE_CHAPTER,
        UpdateChapterInput {
            volume_id: Some(empty.clone()),
            chapter_id: ChapterId::new(&second),
            title: title("2"),
            order: 1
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
        let session = format!("{:04x}", block_suffix(base, session));
        open_session(store, &tree.scope, &session).await;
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
        DeleteVolumeInput { volume_id: empty }
    );
    settle!(
        tree,
        "restore a Chapter with its Volume",
        restore_manuscript_object,
        RESTORE_MANUSCRIPT_OBJECT,
        RestoreManuscriptObjectInput {
            manuscript_object_id: second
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
            ("create a Volume", 3),
            ("create the first Chapter", 3),
            ("create a Chapter at the end", 3),
            ("create a Chapter in the middle", 3),
            ("rename a Chapter", 3),
            ("move a Chapter", 3),
            ("move a Chapter to another Volume", 3),
            ("rename a Volume", 3),
            ("move a Volume", 3),
            ("delete a Chapter", 3),
            ("delete the open Chapter of two Editor Sessions", 3),
            ("delete a Volume", 3),
            ("restore a Chapter with its Volume", 3),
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
                    counted_groups(store.reject_proposal_operations(&call.envelope, &call.input))
                        .await;
                observed.push((selected, settled.unwrap().outcome.receipt_result(), waits));
            }
        }
    }

    assert_eq!(
        observed,
        [
            (1, ReceiptResult::AuthoritativeApplied, 3),
            (1, ReceiptResult::Refused, 3),
            (3, ReceiptResult::AuthoritativeApplied, 3),
            (3, ReceiptResult::Refused, 3),
        ]
    );
}

/// The response has the Editor Session only when its base was on the Chapter of the Acceptance.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_on_a_warm_connection_has_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // The first pass prepares each statement on the connection.
    for [moves_its_base, keeps_its_base, invalid] in
        [[0x4400, 0x44b0, 0x4520], [0x44c0, 0x44d0, 0x4530]]
    {
        observed.clear();
        for base in [moves_its_base, keeps_its_base, invalid] {
            let (scope, mut input, _) = acceptable_proposal(&store, &admin, base).await;
            if base == moves_its_base {
                let head = &input.expected_authoritative_revision_id;
                edit_in_chapter_of(&admin, input.editor_session_id.as_ref(), head).await;
            } else if base == invalid {
                input.validation_receipt_id = uuid::Uuid::now_v7().to_string();
            }
            for key in [
                block_suffix(base, /*offset*/ 9),
                block_suffix(base, /*offset*/ 10),
            ] {
                let call = issued(&store, &scope, key, &ACCEPT_PROPOSAL, input.clone()).await;
                let (settled, waits) = counted_groups(accept_proposal(&store, &call)).await;
                let outcome = settled.unwrap().outcome;
                let result = outcome.receipt_result_kind();
                let session = match outcome {
                    TransitionOutcome::Applied(applied) => applied.session.is_some(),
                    _ => false,
                };
                observed.push((result, session, waits));
            }
        }
    }

    // The second Acceptance of the same Proposal Revision is refused.
    assert_eq!(
        observed,
        [
            ("authoritative_applied", true, 3),
            ("refused", false, 3),
            ("authoritative_applied", false, 3),
            ("refused", false, 3),
            ("invalid", false, 3),
            ("refused", false, 3),
        ]
    );
}
