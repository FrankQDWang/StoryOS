//! The base of the Proposal Revision that the Undo of a Rejection appends (ADR 0157).

use storyos_application::ProposalReader;
use storyos_core::{AuthorEditPrimitive, AuthorEditUnit, SelectionSnapshot};

use super::proposal_acceptance_undo_chain::{accept, chapter_head, undo_source};
use super::rejection_undo::{PENDING, operation_states};
use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_proposal_undo_chain::{edit, on, reject, withdraw};
use crate::shared_tests::command_sequence_secondary_operation::{
    TwoOperationProposal, chapter_blocks, operation_candidates, two_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::latest_forward;
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::statement_cache::Client;
use uuid::Uuid;

/// One edit of the manuscript with the command suffix `suffix`. Returns the Author Action.
async fn change_chapter(
    store: &PostgresProjectReader,
    admin: &Client,
    proposal: &mut TwoOperationProposal,
    primitives: Vec<AuthorEditPrimitive>,
    (suffix, local_intent_sequence): (u16, u64),
) -> u64 {
    let named = NamedEdit {
        editor_session_id: &proposal.editor_session_id,
        chapter_id: &proposal.chapter_id,
        expected_revision_id: &proposal.chapter_revision_id,
        suffix: &format!("{suffix:04x}"),
        local_intent_sequence,
        text: "",
        proposal_target: None,
    };
    let command = adjusted_edit_command(store, &proposal.scope, named, |command| {
        command.author_edit_units = vec![AuthorEditUnit {
            normalized_primitives: primitives,
            selection_snapshot: SelectionSnapshot {
                coordinate_profile: storyos_core::UTF16_COORDINATE_PROFILE.to_owned(),
                from: 0,
                to: 0,
            },
        }];
    })
    .await;
    store.apply_author_edit(&command).await.unwrap();
    let head = chapter_head(admin, &proposal.chapter_id).await;
    assert_ne!(head, proposal.chapter_revision_id, "the edit must apply");
    proposal.chapter_revision_id = head;
    latest_forward(admin, &proposal.scope).await
}

/// A letter before the text of the manuscript paragraph of the secondary Operation.
fn letter(proposal: &TwoOperationProposal) -> Vec<AuthorEditPrimitive> {
    vec![AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: proposal.operations[1].1.clone(),
        from: 0,
        to: 0,
        text: "x".to_owned(),
    }]
}

/// For each Operation, primary first: whether its card says that the text of the paragraph changed,
/// by the rule of `proposal-card-controls.ts`.
async fn changed_texts(
    store: &PostgresProjectReader,
    proposal: &TwoOperationProposal,
) -> [bool; 2] {
    let record = store
        .read_proposal(&proposal.scope, &proposal.proposal_id)
        .await
        .unwrap()
        .unwrap();
    let blocks = chapter_blocks(store, &proposal.scope, &proposal.chapter_id).await;
    [0, 1].map(|index| {
        let (operation_id, block_id) = &proposal.operations[index];
        let operation = (record.operations.iter())
            .find(|operation| &operation.operation_id == operation_id)
            .unwrap();
        let text = blocks.iter().find(|(id, _)| id == block_id);
        operation.base_text.as_ref() != text.map(|(_, text)| text)
    })
}

/// The paragraph of a rejected Operation is free. After the Undo of a letter in it and of a later
/// Acceptance, the card has the text of the paragraph as its base.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_card_of_an_undone_rejection_has_the_text_of_its_paragraph_as_its_base() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = two_operation_proposal(&store, &admin, /*base*/ 0x0d80).await;
    let rejected = reject(&store, &admin, &proposal, &[1], /*suffix*/ 0x0d89).await;
    let typed = letter(&proposal);
    let typed = change_chapter(&store, &admin, &mut proposal, typed, (0x0d8a, 3)).await;
    let accepted = accept(&store, &admin, &mut proposal, &[0], /*suffix*/ 0x0d8b).await;
    let mut undone = Vec::new();
    for suffix in [0x0d8c, 0x0d8d, 0x0d8e] {
        undone.push(undo_source(&store, &admin, &mut proposal, suffix).await);
    }

    assert_eq!(undone, [accepted, typed, rejected]);
    assert_eq!(
        (
            operation_states(&admin, &proposal).await,
            changed_texts(&store, &proposal).await
        ),
        ([PENDING, PENDING].map(str::to_owned), [false, false])
    );
    accept(
        &store,
        &admin,
        &mut proposal,
        &[0, 1],
        /*suffix*/ 0x0d8f,
    )
    .await;
}

/// The author joins the paragraph of the rejected Operation to the one before it. Each act goes
/// back, also the letter in the candidate from before the Rejection.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_takes_a_letter_back_after_a_join_of_the_free_paragraph() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = two_operation_proposal(&store, &admin, /*base*/ 0x0da0).await;
    let before = operation_candidates(&admin, &proposal).await;
    let typed = on(
        /*operation*/ 1, /*suffix*/ 0x0da9, /*local_intent_sequence*/ 3,
    );
    let typed = edit(&store, &admin, &proposal, typed).await;
    let rejected = reject(&store, &admin, &proposal, &[1], /*suffix*/ 0x0daa).await;
    // The paragraph of the primary Operation is reserved, so the join is to a new paragraph.
    let (free, new) = (proposal.operations[1].1.clone(), Uuid::now_v7().to_string());
    let join = vec![
        AuthorEditPrimitive::SplitBlock {
            manuscript_block_id: free.clone(),
            offset: 0,
            new_manuscript_block_id: new.clone(),
        },
        AuthorEditPrimitive::MoveBlock {
            manuscript_block_id: free.clone(),
            to_index: 2,
        },
        AuthorEditPrimitive::JoinBlocks {
            left_manuscript_block_id: new,
            right_manuscript_block_id: free,
        },
    ];
    let joined = change_chapter(&store, &admin, &mut proposal, join, (0x0dab, 4)).await;
    let accepted = accept(&store, &admin, &mut proposal, &[0], /*suffix*/ 0x0dac).await;
    let mut undone = Vec::new();
    for suffix in [0x0dad, 0x0dae, 0x0daf, 0x0db0] {
        undone.push(undo_source(&store, &admin, &mut proposal, suffix).await);
    }

    assert_eq!(undone, [accepted, joined, rejected, typed]);
    assert_eq!(operation_candidates(&admin, &proposal).await, before);
}

/// The text of the paragraph changed before the decision. The card says so again after the Undo of
/// a Rejection and of a Withdrawal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_card_of_an_undone_decision_says_again_that_the_text_changed_before_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (decision, base) in [("reject", 0x0dc0), ("withdraw", 0x0de0)] {
        let proposal = two_operation_proposal(&store, &admin, base).await;
        // The Proposal opened on the text from before a letter of the author.
        let reserve = async |state: &str| {
            let update = format!(
                "UPDATE storyos.proposal_operations SET reservation_state = '{state}'
                  WHERE operation_id = '{}'",
                proposal.operations[1].0
            );
            run_without_foreign_keys(&admin, &update).await;
        };
        reserve("resolved").await;
        let (typed, mut page) = (letter(&proposal), proposal.clone());
        change_chapter(&store, &admin, &mut page, typed, (base + 9, 3)).await;
        reserve("unresolved").await;
        let mut proposal = page;
        let shown = changed_texts(&store, &proposal).await;
        match decision {
            "reject" => reject(&store, &admin, &proposal, &[1], base + 10).await,
            _ => withdraw(&store, &admin, &proposal, base + 10).await,
        };
        undo_source(&store, &admin, &mut proposal, base + 11).await;
        observed.push((decision, shown, changed_texts(&store, &proposal).await));
    }

    let changed = |decision| (decision, [false, true], [false, true]);
    assert_eq!(observed, ["reject", "withdraw"].map(changed));
}

/// No Acceptance of a withdrawn Proposal can come before the Undo of its Withdrawal, so its base
/// does not move, also when the author writes in its paragraph.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_card_of_an_undone_withdrawal_keeps_its_base_after_a_letter_in_its_paragraph() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = two_operation_proposal(&store, &admin, /*base*/ 0x0e00).await;
    let withdrawn = withdraw(&store, &admin, &proposal, /*suffix*/ 0x0e09).await;
    let typed = letter(&proposal);
    let typed = change_chapter(&store, &admin, &mut proposal, typed, (0x0e0a, 3)).await;
    let mut undone = Vec::new();
    for suffix in [0x0e0b, 0x0e0c] {
        undone.push(undo_source(&store, &admin, &mut proposal, suffix).await);
    }

    assert_eq!(undone, [typed, withdrawn]);
    assert_eq!(changed_texts(&store, &proposal).await, [false, false]);
    accept(
        &store,
        &admin,
        &mut proposal,
        &[0, 1],
        /*suffix*/ 0x0e0d,
    )
    .await;
}
