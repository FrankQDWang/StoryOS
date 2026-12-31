//! The waits of each kind of Author Undo on a warm connection (#2673), and its Editor Session state.

use storyos_application::{
    EditorSessionId, EditorSessionLookup, ProjectScope, UndoEditor, UndoLatestAuthorActionInput,
    UndoLatestAuthorActionSettlement,
};

use super::proposal_acceptance_undo_chain::{accept, derivable_proposal, undo_source};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_propose_replacement::{
    refuse_replacement, refuse_replacement_call,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_proposal_undo_chain::{self, edit, on};
use crate::shared_tests::command_sequence_secondary_operation::TwoOperationProposal;
use crate::shared_tests::command_sequence_structure::{
    delete_chapter_call, delete_volume_call, move_chapter_call, move_chapter_to_volume_call,
    move_volume_call, restore_manuscript_object_call, update_chapter_call, update_volume_call,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, run_without_foreign_keys, stores,
};
use crate::shared_tests::command_sequence_undo::{
    Case, issued_undo, latest_forward, session_chapter_head, undo, undo_call,
};
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted_groups;

/// The result of one Undo, its waits, and "state" when the answer has the Editor Session that a read
/// after it gives. A Project with no Chapter has no Editor Session. The Undo of an Acceptance gives
/// the outcome of its Receipt and the Proposal that it opens.
async fn observed(
    store: &PostgresProjectReader,
    admin: &Client,
    name: &str,
    scope: &ProjectScope,
    (settled, waits): (UndoLatestAuthorActionSettlement, usize),
) -> String {
    let undone = admin
        .query_opt(
            "SELECT undone.outcome || CASE undone.proposal_id = acceptance.proposal_id
                                           WHEN true THEN ' on the same Proposal'
                                           WHEN false THEN ' on a new Proposal'
                                           ELSE '' END
               FROM storyos.undo_acceptance_receipts AS undone
               JOIN storyos.acceptance_receipts AS acceptance USING (acceptance_receipt_id)
              WHERE undone.author_undo_receipt_id = $1::text::uuid",
            &[&settled.ids.receipt_id],
        )
        .await
        .unwrap();
    let result = match undone {
        Some(row) => row.get(/*idx*/ 0),
        None => settled.outcome.receipt_result().code().to_owned(),
    };
    let state = match settled.editor_session {
        Some(state) => {
            let lookup = EditorSessionLookup {
                project_scope: scope.clone(),
                editor_session_id: state.editor_session_id.clone(),
                client_binding: state.client_binding.clone(),
            };
            let read = store.read_editor_session(&lookup).await.unwrap();
            assert_eq!(read, Some(*state), "{name}");
            "state"
        }
        None => "no state",
    };
    format!("{name}: {result}, {waits}, {state}")
}

/// The Undo of an Acceptance of a part of a Proposal. The Undo of a later edit of the other part moved
/// the head, so this one derives a new Proposal.
async fn undo_of_an_accepted_part(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> String {
    let mut proposal = derivable_proposal(store, admin, base).await;
    accept(store, admin, &mut proposal, &[0], base + 9).await;
    edit(
        store,
        admin,
        &proposal,
        on(
            /*operation*/ 1,
            base + 10,
            /*local_intent_sequence*/ 3,
        ),
    )
    .await;
    undo_source(store, admin, &mut proposal, base + 11).await;
    let undone = undo_of_the_fixture(store, admin, &proposal, base + 12).await;
    observed(store, admin, "AcceptedPart", &proposal.scope, undone).await
}

/// The Undo of an Acceptance of two Blocks whose Chapter Head moved back to the prior Revision.
async fn undo_of_two_reversed_blocks(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> String {
    let mut proposal = derivable_proposal(store, admin, base).await;
    let prior = proposal.chapter_revision_id.clone();
    accept(store, admin, &mut proposal, &[0, 1], base + 9).await;
    let moved_back = format!(
        "UPDATE storyos.authoritative_heads SET current_revision_id = '{prior}'
          WHERE current_revision_id = '{}'",
        proposal.chapter_revision_id
    );
    run_without_foreign_keys(admin, &moved_back).await;
    proposal.chapter_revision_id = prior;
    let undone = undo_of_the_fixture(store, admin, &proposal, base + 10).await;
    observed(store, admin, "ReversalOfTwoBlocks", &proposal.scope, undone).await
}

async fn undo_of_the_fixture(
    store: &PostgresProjectReader,
    admin: &Client,
    proposal: &TwoOperationProposal,
    suffix: u16,
) -> (UndoLatestAuthorActionSettlement, usize) {
    let (scope, session) = (&proposal.scope, &proposal.editor_session_id);
    let head = &proposal.chapter_revision_id;
    let call =
        command_sequence_proposal_undo_chain::undo_call(store, admin, scope, session, head, suffix)
            .await;
    let (settled, waits) = counted_groups(undo(store, &call)).await;
    (settled.unwrap(), waits)
}

/// The Undo of the latest action of a tree fixture. It has an Editor Session when the Project has a
/// Chapter.
pub(super) async fn undo_of_the_tree_command(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    base: u16,
) -> CommandCall<UndoLatestAuthorActionInput> {
    let opened = store.read_project(scope).await.unwrap().unwrap();
    let editor = match opened.project.current_chapter_id {
        Some(_) => {
            let session = format!("{:04x}", block_suffix(base, 11));
            let session = open_session(store, scope, &session).await;
            Some(UndoEditor {
                expected_authoritative_revision_id: session_chapter_head(admin, &session).await,
                editor_session_id: EditorSessionId::new(session),
            })
        }
        None => None,
    };
    let input = UndoLatestAuthorActionInput {
        editor,
        expected_author_undo_frontier_sequence: latest_forward(admin, scope).await,
    };
    issued_undo(store, scope, block_suffix(base, 10), input).await
}

/// Settles one tree command in a new Project, and then the Undo of it.
macro_rules! undo_of {
    ($store:ident, $admin:ident: $name:literal $method:ident $call:ident($base:ident)) => {{
        let call = $call(&$store, $base).await;
        $store.$method(&call.envelope, &call.input).await.unwrap();
        let scope = &call.envelope.project_scope;
        let call = undo_of_the_tree_command(&$store, &$admin, scope, $base).await;
        let (settled, waits) = counted_groups(undo(&$store, &call)).await;
        observed(&$store, &$admin, $name, scope, (settled.unwrap(), waits)).await
    }};
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_kind_of_undo_on_a_warm_connection_has_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut waits = Vec::new();
    // The connection keeps a limited number of statements. So each kind runs two times in turn: the
    // first run prepares its statements, and the second one gives the count.
    macro_rules! second_of {
        ($bases:expr, |$base:ident| $run:expr) => {{
            let mut last = String::new();
            for $base in $bases {
                last = $run;
            }
            waits.push(last);
        }};
    }
    for (case, bases) in [
        (Case::ApplyAuthorEdit, [0x3c00, 0x3e70]),
        (Case::AcceptProposal, [0x3c40, 0x3e90]),
        (Case::AcceptanceReversal, [0x3c60, 0x3eb0]),
        (Case::EditProposalCandidate, [0x3c70, 0x3ec0]),
        (Case::EditSecondaryCandidate, [0x3ca0, 0x3ed0]),
        (Case::RejectProposalOperations, [0x3cb0, 0x3ee0]),
        (Case::WithdrawProposal, [0x3cc0, 0x3ef0]),
        (Case::CreateChapter, [0x3cd0, 0x3f00]),
        (Case::CreateVolume, [0x3ce0, 0x3f50]),
        (Case::StaleFrontier, [0x3cf0, 0x3f60]),
        (Case::Barrier, [0x3e40, 0x3f70]),
        (Case::AcceptanceWrongHead, [0x3e50, 0x3f80]),
        (Case::AcceptanceUnavailable, [0x3e60, 0x3f90]),
    ] {
        second_of!(bases, |base| {
            let call = undo_call(&store, &admin, case, base).await;
            let undone = store.undo_latest_author_action(&call.envelope, &call.input.input);
            let (settled, count) = counted_groups(undone).await;
            let name = format!("{case:?}");
            observed(
                &store,
                &admin,
                &name,
                &call.envelope.project_scope,
                (settled.unwrap(), count),
            )
            .await
        });
    }
    second_of!([0x4610, 0x4630], |base| {
        undo_of_an_accepted_part(&store, &admin, base).await
    });
    second_of!([0x4620, 0x4640], |base| {
        undo_of_two_reversed_blocks(&store, &admin, base).await
    });
    second_of!([0x3fb0, 0x4050], |base| {
        undo_of!(store, admin: "RenameVolume" update_volume update_volume_call(base))
    });
    second_of!([0x3fc0, 0x4070], |base| {
        undo_of!(store, admin: "RenameChapter" update_chapter update_chapter_call(base))
    });
    second_of!([0x1380, 0x14f0], |base| {
        undo_of!(store, admin: "MoveVolume" update_volume move_volume_call(base))
    });
    second_of!([0x1590, 0x16f0], |base| {
        undo_of!(store, admin: "MoveChapter" update_chapter move_chapter_call(base))
    });
    second_of!([0x32d0, 0x32e0], |base| {
        undo_of!(store, admin: "MoveChapterToVolume" update_chapter
            move_chapter_to_volume_call(base))
    });
    second_of!([0x3fd0, 0x4100], |base| {
        undo_of!(store, admin: "DeleteVolume" delete_volume delete_volume_call(base))
    });
    second_of!([0x3ff0, 0x41f0], |base| {
        undo_of!(store, admin: "DeleteChapter" delete_chapter delete_chapter_call(base))
    });
    second_of!([0x5fb0, 0x5fc0], |base| {
        undo_of!(store, admin: "RestoreChapter" restore_manuscript_object
            restore_manuscript_object_call(base))
    });
    second_of!([0x5950, 0x5960], |base| {
        let call = refuse_replacement_call(&store, &admin, base).await;
        refuse_replacement(&store, &call).await.unwrap();
        let scope = &call.envelope.project_scope;
        let call = undo_of_the_tree_command(&store, &admin, scope, base).await;
        let (settled, waits) = counted_groups(undo(&store, &call)).await;
        let undone = (settled.unwrap(), waits);
        observed(&store, &admin, "RefuseReplacement", scope, undone).await
    });

    assert_eq!(
        waits,
        [
            "ApplyAuthorEdit: authoritative_applied, 4, state",
            "AcceptProposal: compensated on the same Proposal, 4, state",
            "AcceptanceReversal: reversal_required on a new Proposal, 4, state",
            "EditProposalCandidate: authoritative_applied, 4, state",
            "EditSecondaryCandidate: authoritative_applied, 4, state",
            "RejectProposalOperations: authoritative_applied, 4, state",
            "WithdrawProposal: authoritative_applied, 4, state",
            "CreateChapter: authoritative_applied, 4, state",
            "CreateVolume: authoritative_applied, 4, state",
            "StaleFrontier: conflicted, 4, state",
            "Barrier: refused, 4, state",
            "AcceptanceWrongHead: conflicted, 4, state",
            "AcceptanceUnavailable: unavailable, 4, state",
            "AcceptedPart: compensated on a new Proposal, 4, state",
            "ReversalOfTwoBlocks: reversal_required on a new Proposal, 4, state",
            "RenameVolume: authoritative_applied, 4, no state",
            "RenameChapter: authoritative_applied, 4, state",
            "MoveVolume: authoritative_applied, 4, no state",
            "MoveChapter: authoritative_applied, 4, state",
            "MoveChapterToVolume: authoritative_applied, 4, state",
            "DeleteVolume: authoritative_applied, 4, no state",
            "DeleteChapter: authoritative_applied, 4, no state",
            "RestoreChapter: authoritative_applied, 4, state",
            "RefuseReplacement: authoritative_applied, 3, state",
        ]
    );
}
