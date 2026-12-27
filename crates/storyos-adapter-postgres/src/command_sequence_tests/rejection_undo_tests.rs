//! Author Undo of a Rejection (ADR 0157). Each Undo takes the current Author Undo Frontier, as the
//! Web Client does.

use storyos_application::{UndoLatestAuthorActionSettlement, UndoRecords};
use storyos_core::{TransitionOutcome, UndoLatestAuthorActionUnavailable};
use uuid::Uuid;

use super::proposal_acceptance_undo_chain::{
    accept, chapter_head, derivable_proposal, undo_source,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::seed_run;
use crate::shared_tests::command_sequence_proposal_undo_chain::{
    compensated, edit, on, reject, undo_call, undo_latest, withdraw,
};
use crate::shared_tests::command_sequence_secondary_operation::{
    PRIMARY_TEXT, SECONDARY_TEXT, TwoOperationProposal, chapter_blocks, edit_block,
    operation_candidates, proposal_head_revision, two_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{
    run_without_foreign_keys, stores, with_new_request_ids,
};
use crate::shared_tests::command_sequence_undo::{latest_forward, stored_undo, undo};
use crate::statement_cache::Client;

pub(super) const PENDING: &str = "pending unresolved";
const REJECTED: &str = "rejected resolved";

/// The resolution and the reservation of each Operation, primary first.
pub(super) async fn operation_states(
    admin: &Client,
    proposal: &TwoOperationProposal,
) -> [String; 2] {
    let mut states = [String::new(), String::new()];
    for (state, (operation_id, _)) in states.iter_mut().zip(&proposal.operations) {
        *state = admin
            .query_one(
                "SELECT resolution || ' ' || reservation_state FROM storyos.proposal_operations
                  WHERE proposal_id = $1::text::uuid AND operation_id = $2::text::uuid",
                &[&proposal.proposal_id, operation_id],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
    }
    states
}

/// The fields of one Proposal Revision and of its Validation Receipt that the Undo copies.
async fn revision_copy(admin: &Client, revision_id: &str) -> String {
    admin
        .query_one(
            "SELECT jsonb_build_array(revision.generation, revision.validation, revision.closure,
                      revision.candidate_text, revision.candidate_blocks,
                      revision.base_authoritative_revision_id, validation.result,
                      validation.base_authoritative_revision_id, validation.manuscript_block_id,
                      validation.candidate_text)::text
               FROM storyos.proposal_revisions AS revision
               JOIN storyos.validation_receipts AS validation
                 ON (validation.proposal_id, validation.proposal_revision_id) =
                    (revision.proposal_id, revision.revision_id)
              WHERE revision.revision_id = $1::text::uuid",
            &[&revision_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// Admits a later version of the turn of the Run that made `proposal`, as 重新生成 does.
pub(super) async fn replace_source_run(admin: &Client, proposal: &TwoOperationProposal) {
    let later = Uuid::now_v7().to_string();
    seed_run(admin, &proposal.scope, &later, "completed").await;
    run_without_foreign_keys(
        admin,
        &format!(
            "UPDATE storyos.agent_runs AS later SET version_of_run_id = proposal.source_run_id
               FROM storyos.proposals AS proposal
              WHERE later.run_id = '{later}' AND proposal.proposal_id = '{}'",
            proposal.proposal_id
        ),
    )
    .await;
}

fn records(settlement: &UndoLatestAuthorActionSettlement) -> &UndoRecords {
    match &settlement.outcome {
        TransitionOutcome::Applied(applied) => &applied.records,
        other => panic!("the Undo must compensate, got {other:?}"),
    }
}

/// The card comes back on a new Revision that copies the head, an exact retry gives the same
/// answer, and an Acceptance of the card applies.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_opens_a_rejected_operation_that_an_acceptance_then_applies() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = two_operation_proposal(&store, &admin, /*base*/ 0x0c00).await;
    let prior = latest_forward(&admin, &proposal.scope).await;
    let head = proposal_head_revision(&admin, &proposal.proposal_id).await;
    let rejected = reject(&store, &admin, &proposal, &[0], /*suffix*/ 0x0c09).await;
    let after_rejection = operation_states(&admin, &proposal).await;
    let call = undo_call(
        &store,
        &admin,
        &proposal.scope,
        &proposal.editor_session_id,
        &proposal.chapter_revision_id,
        /*suffix*/ 0x0c0a,
    )
    .await;
    let undone = undo(&store, &call).await.unwrap();
    let retried = undo(&store, &with_new_request_ids(&call)).await.unwrap();
    let opened = proposal_head_revision(&admin, &proposal.proposal_id).await;
    let UndoRecords::Proposal {
        proposal_revision_id: Some(answered),
        ..
    } = records(&undone)
    else {
        panic!("the answer must name the Revision, got {undone:?}");
    };

    assert_eq!(
        (compensated(&undone), &retried, answered, after_rejection),
        (
            (rejected, Some(prior)),
            &stored_undo(&undone),
            &opened,
            [REJECTED, PENDING].map(str::to_owned)
        )
    );
    assert_ne!(opened, head);
    assert_eq!(
        (
            revision_copy(&admin, &opened).await,
            operation_states(&admin, &proposal).await
        ),
        (
            revision_copy(&admin, &head).await,
            [PENDING, PENDING].map(str::to_owned)
        )
    );

    accept(
        &store,
        &admin,
        &mut proposal,
        &[0, 1],
        /*suffix*/ 0x0c0b,
    )
    .await;
    let texts = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    assert_eq!(
        texts.into_iter().map(|(_, text)| text).collect::<Vec<_>>(),
        [PRIMARY_TEXT, SECONDARY_TEXT]
    );
}

/// Each Undo opens the Operations of its one Rejection, the last Rejection first.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_opens_the_operations_of_one_rejection_at_a_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let apart = two_operation_proposal(&store, &admin, /*base*/ 0x0c20).await;
    let first = reject(&store, &admin, &apart, &[0], /*suffix*/ 0x0c29).await;
    let second = reject(&store, &admin, &apart, &[1], /*suffix*/ 0x0c2a).await;
    let mut steps = Vec::new();
    for suffix in [0x0c2b, 0x0c2c] {
        let undone = compensated(&undo_latest(&store, &admin, &apart, suffix).await).0;
        steps.push((undone, operation_states(&admin, &apart).await));
    }
    let together = two_operation_proposal(&store, &admin, /*base*/ 0x0c40).await;
    let both = reject(&store, &admin, &together, &[0, 1], /*suffix*/ 0x0c49).await;
    let undone = compensated(&undo_latest(&store, &admin, &together, /*suffix*/ 0x0c4a).await).0;
    steps.push((undone, operation_states(&admin, &together).await));

    assert_eq!(
        steps,
        [
            (second, [REJECTED, PENDING].map(str::to_owned)),
            (first, [PENDING, PENDING].map(str::to_owned)),
            (both, [PENDING, PENDING].map(str::to_owned)),
        ]
    );
}

/// The Agent writes a later Revision of the Proposal with another candidate of its first Operation.
pub(super) async fn agent_writes_text(admin: &Client, proposal: &TwoOperationProposal) {
    run_without_foreign_keys(
        admin,
        &format!(
            "INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id, parent_revision_id)
             SELECT owner_user_id, project_id, proposal_id, '{agent}', generation, validation,
                    closure, 'Agent text', base_authoritative_revision_id, revision_id
               FROM storyos.proposal_revisions
              WHERE revision_id = (SELECT current_revision_id FROM storyos.proposal_heads
                                    WHERE proposal_id = '{proposal}');
             UPDATE storyos.proposal_heads SET current_revision_id = '{agent}'
              WHERE proposal_id = '{proposal}';
             UPDATE storyos.proposal_operations SET candidate_text = 'Agent text'
              WHERE operation_id = '{operation}'",
            agent = Uuid::now_v7(),
            proposal = proposal.proposal_id,
            operation = proposal.operations[0].0,
        ),
    )
    .await;
}

/// The earlier form of the Undo of a withdrawal wrote a head with no Validation Receipt (ADR 0157). A
/// Rejection of its Operation goes back, and then the act before the Rejection.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_opens_the_operations_of_a_head_with_no_validation_receipt() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = two_operation_proposal(&store, &admin, /*base*/ 0x1af0).await;
    let candidates = operation_candidates(&admin, &proposal).await;
    let letter = on(
        /*operation*/ 0, /*suffix*/ 0x1af9, /*local_intent_sequence*/ 3,
    );
    let letter = edit(&store, &admin, &proposal, letter).await;
    let of_proposal = format!("WHERE proposal_id = '{}'", proposal.proposal_id);
    let removed = format!("DELETE FROM storyos.validation_receipts {of_proposal}");
    run_without_foreign_keys(&admin, &removed).await;
    let rejected = reject(&store, &admin, &proposal, &[0], /*suffix*/ 0x1afa).await;

    let first = undo_source(&store, &admin, &mut proposal, /*suffix*/ 0x1afb).await;
    let states = operation_states(&admin, &proposal).await;
    let receipts = format!("SELECT count(*) FROM storyos.validation_receipts {of_proposal}");
    let receipts = admin.query_one(&receipts, &[]).await.unwrap();
    let second = undo_source(&store, &admin, &mut proposal, /*suffix*/ 0x1afc).await;

    assert_eq!(
        (first, states, receipts.get::<_, i64>(/*idx*/ 0), second),
        (rejected, [PENDING, PENDING].map(str::to_owned), 0, letter)
    );
    assert_eq!(operation_candidates(&admin, &proposal).await, candidates);
}

/// A letter in the candidate and its Rejection go back one after the other. When the Agent wrote a
/// Revision after the Rejection, the Undo of the letter must not replace the text of the Agent.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_of_a_letter_below_a_rejection_keeps_a_later_text_of_the_agent() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (base, agent_writes) in [(0x0c60, false), (0x0c80, true)] {
        let proposal = two_operation_proposal(&store, &admin, base).await;
        let letter = on(
            /*operation*/ 0,
            base + 9,
            /*local_intent_sequence*/ 3,
        );
        edit(&store, &admin, &proposal, letter).await;
        reject(&store, &admin, &proposal, &[1], base + 10).await;
        if agent_writes {
            agent_writes_text(&admin, &proposal).await;
        }
        compensated(&undo_latest(&store, &admin, &proposal, base + 11).await);
        let below = undo_latest(&store, &admin, &proposal, base + 12).await;
        observed.push((
            matches!(
                below.outcome,
                TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::Barrier)
            ),
            operation_candidates(&admin, &proposal).await,
            operation_states(&admin, &proposal).await,
        ));
    }

    let expected = |stopped: bool, primary: &str| {
        (
            stopped,
            vec![primary.to_owned(), SECONDARY_TEXT.to_owned()],
            [PENDING, PENDING].map(str::to_owned),
        )
    };
    assert_eq!(
        observed,
        [expected(false, PRIMARY_TEXT), expected(true, "Agent text")]
    );
}

/// When the card cannot come back, the Undo writes only its Author Action. Its answer and the exact
/// retry name no Revision, and the next Undo takes the act before the Rejection.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_takes_a_rejection_back_with_no_card_when_it_cannot_open() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for (cause, base) in [
        ("the answer is replaced", 0x0ca0),
        ("another Proposal reserves a Block", 0x0cc0),
    ] {
        let proposal = derivable_proposal(&store, &admin, base).await;
        let before = latest_forward(&admin, &proposal.scope).await;
        let rejected = reject(&store, &admin, &proposal, &[0, 1], base + 9).await;
        match cause {
            "the answer is replaced" => replace_source_run(&admin, &proposal).await,
            _ => {
                run_without_foreign_keys(
                    &admin,
                    &format!(
                        "INSERT INTO storyos.proposal_operations
                           (owner_user_id, project_id, proposal_id, operation_id,
                            manuscript_block_id, resolution, reservation_state, candidate_text)
                         SELECT owner_user_id, project_id, gen_random_uuid(), gen_random_uuid(),
                                manuscript_block_id, 'pending', 'unresolved', 'Other candidate'
                           FROM storyos.proposal_operations WHERE operation_id = '{}'",
                        proposal.operations[1].0
                    ),
                )
                .await;
            }
        }
        let head = proposal_head_revision(&admin, &proposal.proposal_id).await;
        let call = undo_call(
            &store,
            &admin,
            &proposal.scope,
            &proposal.editor_session_id,
            &proposal.chapter_revision_id,
            base + 11,
        )
        .await;
        let undone = undo(&store, &call).await.unwrap();
        let retried = undo(&store, &with_new_request_ids(&call)).await.unwrap();

        assert_eq!(
            (
                compensated(&undone),
                records(&undone),
                &retried,
                proposal_head_revision(&admin, &proposal.proposal_id).await,
                operation_states(&admin, &proposal).await,
            ),
            (
                (rejected, Some(before)),
                &UndoRecords::Proposal {
                    proposal_revision_id: None,
                    project_activity_position: 0,
                },
                &stored_undo(&undone),
                head,
                [REJECTED, REJECTED].map(str::to_owned),
            ),
            "{cause}"
        );
    }
}

/// The Undo of a letter in a candidate that stays rejected changes nothing, and the letters of the other
/// part around it still go back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_passes_the_letters_in_a_candidate_that_stays_rejected() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = derivable_proposal(&store, &admin, /*base*/ 0x0420).await;
    for (operation, suffix, sequence) in [(1, 0x0429, 3), (0, 0x042a, 4)] {
        edit(&store, &admin, &proposal, on(operation, suffix, sequence)).await;
    }
    let edited = operation_candidates(&admin, &proposal).await;
    reject(&store, &admin, &proposal, &[0], /*suffix*/ 0x042c).await;
    let later = on(
        /*operation*/ 1, 0x042b, /*local_intent_sequence*/ 5,
    );
    edit(&store, &admin, &proposal, later).await;
    replace_source_run(&admin, &proposal).await;
    compensated(&undo_latest(&store, &admin, &proposal, /*suffix*/ 0x042f).await);
    let head = proposal_head_revision(&admin, &proposal.proposal_id).await;
    let no_card = UndoRecords::Proposal {
        proposal_revision_id: None,
        project_activity_position: 0,
    };
    for suffix in [0x042d, 0x042e] {
        let call = undo_call(
            &store,
            &admin,
            &proposal.scope,
            &proposal.editor_session_id,
            &proposal.chapter_revision_id,
            suffix,
        )
        .await;
        let undone = undo(&store, &call).await.unwrap();
        let retried = undo(&store, &with_new_request_ids(&call)).await.unwrap();
        assert_eq!(
            (records(&undone), &retried),
            (&no_card, &stored_undo(&undone)),
            "{suffix:x}"
        );
    }
    assert_eq!(
        (
            proposal_head_revision(&admin, &proposal.proposal_id).await,
            operation_candidates(&admin, &proposal).await,
            operation_states(&admin, &proposal).await,
        ),
        (head, edited.clone(), [REJECTED, PENDING].map(str::to_owned))
    );

    compensated(&undo_latest(&store, &admin, &proposal, /*suffix*/ 0x0430).await);
    assert_eq!(
        operation_candidates(&admin, &proposal).await,
        [edited[0].clone(), SECONDARY_TEXT.to_owned()]
    );
}

/// A letter in one part, its Acceptance, and the Rejection of the other part go back one after the
/// other.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_takes_the_acceptance_and_the_letter_before_a_rejection_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = derivable_proposal(&store, &admin, /*base*/ 0x0d00).await;
    let letter = on(
        /*operation*/ 0, /*suffix*/ 0x0d09, /*local_intent_sequence*/ 3,
    );
    let letter = edit(&store, &admin, &proposal, letter).await;
    let accepted = accept(&store, &admin, &mut proposal, &[0], /*suffix*/ 0x0d0a).await;
    let rejected = reject(&store, &admin, &proposal, &[1], /*suffix*/ 0x0d0b).await;
    let mut undone = Vec::new();
    for suffix in [0x0d0c, 0x0d0d, 0x0d0e] {
        undone.push((
            undo_source(&store, &admin, &mut proposal, suffix).await,
            operation_states(&admin, &proposal).await,
        ));
    }

    assert_eq!(
        (undone, operation_candidates(&admin, &proposal).await),
        (
            vec![
                (rejected, ["applied resolved", PENDING].map(str::to_owned)),
                (accepted, [PENDING, PENDING].map(str::to_owned)),
                (letter, [PENDING, PENDING].map(str::to_owned)),
            ],
            vec![PRIMARY_TEXT.to_owned(), SECONDARY_TEXT.to_owned()],
        )
    );
}

/// The card that the Undo of a Withdrawal gives back takes an Acceptance, also after the Undo of
/// an earlier Rejection.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_applies_after_the_undo_of_a_withdrawal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for (base, rejects) in [(0x0d20, false), (0x0d40, true)] {
        let mut proposal = two_operation_proposal(&store, &admin, base).await;
        let head = proposal_head_revision(&admin, &proposal.proposal_id).await;
        let before = revision_copy(&admin, &head).await;
        if rejects {
            reject(&store, &admin, &proposal, &[0], base + 9).await;
        }
        withdraw(&store, &admin, &proposal, base + 10).await;
        undo_source(&store, &admin, &mut proposal, base + 11).await;
        if rejects {
            undo_source(&store, &admin, &mut proposal, base + 12).await;
        }
        let opened = proposal_head_revision(&admin, &proposal.proposal_id).await;
        assert_eq!(revision_copy(&admin, &opened).await, before);
        accept(&store, &admin, &mut proposal, &[0, 1], base + 13).await;
    }
}

/// A withdrawal and a text after it go back one after the other: first the text, and then the card
/// with its candidates.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_takes_a_text_and_the_withdrawal_before_it_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = two_operation_proposal(&store, &admin, /*base*/ 0x1a70).await;
    let head = proposal_head_revision(&admin, &proposal.proposal_id).await;
    let candidates = revision_copy(&admin, &head).await;
    let text = head_text(&admin, &proposal.chapter_id).await;
    let withdrawn = withdraw(&store, &admin, &proposal, /*suffix*/ 0x1a79).await;
    edit_block(
        &store,
        &proposal,
        /*block*/ 0,
        /*suffix*/ 0x1a7a,
        3,
        Vec::new(),
    )
    .await;
    proposal.chapter_revision_id = chapter_head(&admin, &proposal.chapter_id).await;
    let edited = latest_forward(&admin, &proposal.scope).await;
    assert_ne!(head_text(&admin, &proposal.chapter_id).await, text);

    let first = undo_source(&store, &admin, &mut proposal, /*suffix*/ 0x1a7b).await;
    let withdrawn_head = proposal_head_revision(&admin, &proposal.proposal_id).await;
    let after_first = (
        first,
        head_text(&admin, &proposal.chapter_id).await,
        withdrawn_head,
    );
    let second = undo_source(&store, &admin, &mut proposal, /*suffix*/ 0x1a7c).await;
    let opened = proposal_head_revision(&admin, &proposal.proposal_id).await;

    assert_eq!(after_first, (edited, text.clone(), head));
    assert_eq!(
        (
            second,
            head_text(&admin, &proposal.chapter_id).await,
            revision_copy(&admin, &opened).await,
            operation_states(&admin, &proposal).await,
        ),
        (
            withdrawn,
            text,
            candidates,
            [PENDING, PENDING].map(str::to_owned)
        ),
    );
}

/// The stored text of the Head of a Chapter.
async fn head_text(admin: &Client, chapter_id: &str) -> String {
    admin
        .query_one(
            "SELECT convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_heads AS head
               JOIN storyos.authoritative_revisions AS revision
                 ON revision.revision_id = head.current_revision_id
               JOIN storyos.authoritative_payloads AS payload USING (payload_id)
              WHERE head.manuscript_object_id = $1::text::uuid",
            &[&chapter_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The admission of a later version closes no Reversal Proposal (ADR 0139), so its card comes back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_opens_a_rejected_reversal_proposal_of_a_replaced_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = derivable_proposal(&store, &admin, /*base*/ 0x0d60).await;
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.proposals SET kind = 'reversal' WHERE proposal_id = '{}'",
            proposal.proposal_id
        ),
    )
    .await;
    reject(&store, &admin, &proposal, &[0, 1], /*suffix*/ 0x0d69).await;
    replace_source_run(&admin, &proposal).await;
    compensated(&undo_latest(&store, &admin, &proposal, /*suffix*/ 0x0d6a).await);

    assert_eq!(
        operation_states(&admin, &proposal).await,
        [PENDING, PENDING].map(str::to_owned)
    );
}
