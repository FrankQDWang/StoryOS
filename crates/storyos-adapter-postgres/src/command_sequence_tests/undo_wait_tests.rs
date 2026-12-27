//! The waits of each kind of Author Undo on a warm connection (#2673).

use storyos_application::{
    EditorSessionId, UndoEditor, UndoLatestAuthorActionInput, UndoLatestAuthorActionSettlement,
    open_project,
};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    delete_chapter_call, delete_volume_call, update_chapter_call, update_volume_call,
};
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::command_sequence_undo::{
    Case, issued_undo, latest_forward, session_chapter_head, undo, undo_call,
};
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::waits::counted;

const CASES: [Case; 14] = [
    Case::ApplyAuthorEdit,
    Case::AcceptProposal,
    Case::AcceptanceDerived,
    Case::AcceptanceReversal,
    Case::EditProposalCandidate,
    Case::EditSecondaryCandidate,
    Case::RejectProposalOperations,
    Case::WithdrawProposal,
    Case::CreateChapter,
    Case::CreateVolume,
    Case::StaleFrontier,
    Case::Barrier,
    Case::AcceptanceWrongHead,
    Case::AcceptanceUnavailable,
];

/// The result of one Undo, and its waits.
fn observed(name: &str, (settled, waits): (UndoLatestAuthorActionSettlement, usize)) -> String {
    let result = settled.outcome.receipt_result().code();
    format!("{name}: {result}, {waits}")
}

/// Settles one tree command in a new Project, and gives the Undo of it. The Undo has an Editor
/// Session when the Project has a Chapter.
macro_rules! undo_of {
    ($store:ident, $admin:ident: $name:literal $method:ident $call:ident($base:ident)) => {{
        let call = $call(&$store, $base).await;
        $store.$method(&call.envelope, &call.input).await.unwrap();
        let scope = &call.envelope.project_scope;
        let opened = open_project(&$store, scope).await.unwrap().unwrap();
        let editor = match opened.project.current_chapter_id {
            Some(_) => {
                let session = format!("{:04x}", block_suffix($base, 11));
                let session = open_session(&$store, scope, &session).await;
                Some(UndoEditor {
                    expected_authoritative_revision_id: session_chapter_head(&$admin, &session)
                        .await,
                    editor_session_id: EditorSessionId::new(session),
                })
            }
            None => None,
        };
        let input = UndoLatestAuthorActionInput {
            editor,
            expected_author_undo_frontier_sequence: latest_forward(&$admin, scope).await,
        };
        let call = issued_undo(&$store, scope, block_suffix($base, 10), input).await;
        let (settled, waits) = counted(undo(&$store, &call)).await;
        observed($name, (settled.unwrap(), waits))
    }};
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_kind_of_undo_on_a_warm_connection_has_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut waits = Vec::new();
    // The first pass prepares each statement on the connection.
    let passes: [([u16; 14], [u16; 4]); 2] = [
        (
            [
                0x3c00, 0x3c40, 0x3c50, 0x3c60, 0x3c70, 0x3ca0, 0x3cb0, 0x3cc0, 0x3cd0, 0x3ce0,
                0x3cf0, 0x3e40, 0x3e50, 0x3e60,
            ],
            [0x3fb0, 0x3fc0, 0x3fd0, 0x3ff0],
        ),
        (
            [
                0x3e70, 0x3e90, 0x3ea0, 0x3eb0, 0x3ec0, 0x3ed0, 0x3ee0, 0x3ef0, 0x3f00, 0x3f50,
                0x3f60, 0x3f70, 0x3f80, 0x3f90,
            ],
            [0x4050, 0x4070, 0x4100, 0x41f0],
        ),
    ];
    for (cases, [a, b, c, d]) in passes {
        waits.clear();
        for (case, base) in CASES.into_iter().zip(cases) {
            let call = undo_call(&store, &admin, case, base).await;
            let undone = store.undo_latest_author_action(&call.envelope, &call.input.input);
            let (settled, count) = counted(undone).await;
            waits.push(observed(&format!("{case:?}"), (settled.unwrap(), count)));
        }
        waits.extend([
            undo_of!(store, admin: "RenameVolume" update_volume update_volume_call(a)),
            undo_of!(store, admin: "RenameChapter" update_chapter update_chapter_call(b)),
            undo_of!(store, admin: "DeleteVolume" delete_volume delete_volume_call(c)),
            undo_of!(store, admin: "DeleteChapter" delete_chapter delete_chapter_call(d)),
        ]);
    }

    assert_eq!(
        waits,
        [
            "ApplyAuthorEdit: authoritative_applied, 10",
            "AcceptProposal: authoritative_applied, 22",
            "AcceptanceDerived: authoritative_applied, 24",
            "AcceptanceReversal: authoritative_applied, 24",
            "EditProposalCandidate: authoritative_applied, 11",
            "EditSecondaryCandidate: authoritative_applied, 11",
            "RejectProposalOperations: authoritative_applied, 19",
            "WithdrawProposal: authoritative_applied, 13",
            "CreateChapter: authoritative_applied, 19",
            "CreateVolume: authoritative_applied, 14",
            "StaleFrontier: conflicted, 8",
            "Barrier: refused, 9",
            "AcceptanceWrongHead: conflicted, 10",
            "AcceptanceUnavailable: refused, 14",
            "RenameVolume: authoritative_applied, 14",
            "RenameChapter: authoritative_applied, 14",
            "DeleteVolume: authoritative_applied, 13",
            "DeleteChapter: authoritative_applied, 13",
        ]
    );
}
