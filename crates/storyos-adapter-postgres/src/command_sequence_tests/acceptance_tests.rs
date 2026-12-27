use storyos_application::{ProjectCommandError, ProposalReader as _};
use storyos_core::{AcceptProposalRefusal, AcceptanceTargetResolution, TransitionOutcome};
use uuid::Uuid;

use super::proposal_acceptance_undo_chain::{accept, derivable_proposal, undo_source};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, accept_proposal_call, acceptable_proposal,
    acceptable_proposal_with, advance_chapter_head, seed_condition,
};
use crate::shared_tests::command_sequence_damaged_evidence::{ReplayError, damaged_replay};
use crate::shared_tests::command_sequence_replay::move_to_earlier_base;
use crate::shared_tests::command_sequence_secondary_operation::proposal_head_revision;
use crate::shared_tests::command_sequence_support::{issued, run_without_foreign_keys, stores};
use crate::shared_tests::failing_write::with_failing_write;
use crate::validation_history::unavailable_revisions;

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_damaged_applied_acceptance_replay_is_a_store_fault() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (base, damage) in [
        (
            0xa880,
            (|receipt_id: &str| {
                format!(
                    "DELETE FROM storyos.project_activity_events WHERE receipt_id = '{receipt_id}'"
                )
            }) as fn(&str) -> String,
        ),
        (0xa890, |receipt_id: &str| {
            format!("DELETE FROM storyos.authoritative_commits WHERE receipt_id = '{receipt_id}'")
        }),
        (0xa8a0, |receipt_id: &str| {
            format!(
                "UPDATE storyos.author_action_entries
                    SET disposition = 'compensation', compensated_source_sequence = 1
                  WHERE receipt_id = '{receipt_id}'"
            )
        }),
    ] {
        let call = accept_proposal_call(&store, &admin, base).await;
        observed.push(damaged_replay(&store, &admin, &call, damage).await);
    }
    assert_eq!(observed, vec![ReplayError::Unavailable; 3]);
}

/// The Manuscript Block of the first Operation of a Proposal.
async fn target_block(admin: &tokio_postgres::Client, proposal_id: &str) -> String {
    admin
        .query_one(
            "SELECT manuscript_block_id::text FROM storyos.proposals
              WHERE proposal_id = $1::text::uuid",
            &[&proposal_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The Chapter head of an Acceptance on an earlier base.
#[derive(Clone, Copy)]
enum EarlierHead {
    /// A copy of the base.
    Copy,
    /// The target Block and a new Block.
    AddedBlock,
    /// Only a new Block.
    TargetRemoved,
}

/// An Acceptance on an earlier base reads the Acceptance condition of the Revision and the Blocks
/// of the current Chapter head, not those of the base.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_earlier_base_acceptance_reads_the_condition_and_the_blocks_of_the_head() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let new_block = (Uuid::now_v7().to_string(), "A new paragraph".to_owned());
    let mut observed = Vec::new();
    let mut targets = Vec::new();
    for (base, condition, head) in [
        (
            0x8a80,
            Some("proposal_recovery_conflict"),
            EarlierHead::Copy,
        ),
        (0x8aa0, Some("proposal_conflict"), EarlierHead::AddedBlock),
        (0x8ac0, None, EarlierHead::TargetRemoved),
    ] {
        let (scope, mut input, _chapter_a_head) = acceptable_proposal(&store, &admin, base).await;
        move_to_earlier_base(&admin, &input).await;
        if let Some(condition_kind) = condition {
            seed_condition(
                &admin,
                &scope,
                &input.proposal_id,
                &input.proposal_revision_id,
                condition_kind,
            )
            .await;
        }
        let target = target_block(&admin, &input.proposal_id).await;
        targets.push(target.clone());
        let blocks = match head {
            EarlierHead::Copy => None,
            EarlierHead::AddedBlock => Some(vec![
                (target, "The author text".to_owned()),
                new_block.clone(),
            ]),
            EarlierHead::TargetRemoved => Some(vec![new_block.clone()]),
        };
        if let Some(blocks) = blocks {
            input.expected_authoritative_revision_id =
                advance_chapter_head(&admin, &input.expected_authoritative_revision_id, &blocks)
                    .await;
        }
        let call = issued(&store, &scope, base + 9, &ACCEPT_PROPOSAL, input).await;
        observed.push(
            match accept_proposal(&store, &call).await.unwrap().outcome {
                TransitionOutcome::Applied(applied) => Ok((
                    applied.effect,
                    applied
                        .blocks
                        .into_iter()
                        .map(|block| (block.manuscript_block_id, block.text))
                        .collect::<Vec<_>>(),
                )),
                TransitionOutcome::Refused(reason) => Err(reason),
                other => panic!("the Acceptance must apply or refuse, got {other:?}"),
            },
        );
    }

    assert_eq!(
        observed,
        vec![
            Err(AcceptProposalRefusal::NotEligible),
            Ok((
                AcceptanceTargetResolution::BlockReplacement,
                vec![(targets[1].clone(), "Accepted text".to_owned()), new_block],
            )),
            Err(AcceptProposalRefusal::MissingTarget),
        ]
    );
}

/// ADR 0136: an Acceptance whose Chapter is larger than the store holds is a refusal of the Core,
/// not a store fault. It writes no Revision, and its Operation stays pending.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_whose_chapter_is_larger_than_the_store_holds_writes_no_revision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let candidate = "a".repeat(storyos_core::CHAPTER_STORED_MAX_BYTES + 1);
    let (scope, input, _chapter_a_head) =
        acceptable_proposal_with(&store, &admin, 0x29a0, &candidate).await;
    let state = || async {
        let row = admin
            .query_one(
                "SELECT (SELECT count(*) FROM storyos.authoritative_revisions
                          WHERE project_id = $1::text::uuid),
                        (SELECT current_revision_id::text FROM storyos.authoritative_heads
                          WHERE project_id = $1::text::uuid AND current_revision_id = $2::text::uuid),
                        (SELECT resolution FROM storyos.proposal_operations
                          WHERE operation_id = $3::text::uuid)",
                &[
                    &scope.project_id.as_ref(),
                    &input.expected_authoritative_revision_id,
                    &input.selected_operation_ids[0],
                ],
            )
            .await
            .unwrap();
        (
            row.get::<_, i64>(0),
            row.get::<_, Option<String>>(1),
            row.get::<_, String>(2),
        )
    };
    let before = state().await;
    let call = issued(&store, &scope, 0x29a9, &ACCEPT_PROPOSAL, input.clone()).await;
    let outcome = accept_proposal(&store, &call).await.unwrap().outcome;

    assert_eq!(
        (
            matches!(
                outcome,
                TransitionOutcome::Refused(AcceptProposalRefusal::ChapterTooLarge)
            ),
            state().await
        ),
        (
            true,
            (
                before.0,
                Some(input.expected_authoritative_revision_id.clone()),
                "pending".to_owned()
            )
        )
    );
}

/// Issue 2562: an Acceptance whose expected Revision is not the Chapter head applies nothing and
/// records nothing, at its first use and at a repeat. Its key has no row, so an
/// Acceptance that applied gives its stored result and not this error.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_that_expects_an_earlier_head_applies_nothing_at_each_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, input, _chapter_a_head) = acceptable_proposal(&store, &admin, 0x29b0).await;
    let operation_id = input.selected_operation_ids[0].clone();
    let earlier = input.expected_authoritative_revision_id.clone();
    let target = target_block(&admin, &input.proposal_id).await;
    let call = issued(&store, &scope, 0x29b9, &ACCEPT_PROPOSAL, input).await;
    let head =
        advance_chapter_head(&admin, &earlier, &[(target, "The other tab".to_owned())]).await;
    let mut observed = Vec::new();
    for _use in 0..2 {
        let error = accept_proposal(&store, &call).await.unwrap_err();
        let row = admin
            .query_one(
                "SELECT (SELECT count(*) FROM storyos.acceptance_receipts
                          WHERE project_id = $1::text::uuid),
                        (SELECT count(*) FROM storyos.command_idempotency
                          WHERE project_id = $1::text::uuid AND command_kind = 'acceptProposal'),
                        (SELECT resolution FROM storyos.proposal_operations
                          WHERE operation_id = $2::text::uuid),
                        EXISTS (SELECT 1 FROM storyos.authoritative_heads
                          WHERE current_revision_id = $3::text::uuid)",
                &[&scope.project_id.as_ref(), &operation_id, &head],
            )
            .await
            .unwrap();
        observed.push((
            matches!(error, ProjectCommandError::BindingConflict),
            row.get::<_, i64>(0),
            row.get::<_, i64>(1),
            row.get::<_, String>(2),
            row.get::<_, bool>(3),
        ));
    }

    assert_eq!(observed, vec![(true, 0, 0, "pending".to_owned(), true); 2]);
}

/// The head of the Chapter refuses the Acceptance before a later statement of its write can fail.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stale_acceptance_is_a_conflict_also_when_a_later_write_fails() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, input, _chapter_a_head) = acceptable_proposal(&store, &admin, 0x2390).await;
    let earlier = input.expected_authoritative_revision_id.clone();
    let target = target_block(&admin, &input.proposal_id).await;
    let call = issued(&store, &scope, 0x2399, &ACCEPT_PROPOSAL, input).await;
    advance_chapter_head(&admin, &earlier, &[(target, "The other tab".to_owned())]).await;

    let when = format!("NEW.project_id = '{}'::uuid", scope.project_id.as_ref());
    let table = "storyos.authoritative_commits";
    let accept = accept_proposal(&store, &call);
    let accepted = with_failing_write(&admin, table, "INSERT", &when, accept).await;

    let error = accepted.unwrap_err();
    assert!(
        matches!(error, ProjectCommandError::BindingConflict),
        "{error:?}"
    );
}

/// Damaged evidence of an earlier Revision of the Proposal does not stop an Acceptance of the present
/// one, and the database gives no row of the earlier one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_validation_history_of_an_acceptance_is_that_of_its_proposal_revision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut proposal = derivable_proposal(&store, &admin, /*base*/ 0x23a0).await;
    let scope = proposal.scope.clone();
    let earlier = proposal_head_revision(&admin, &proposal.proposal_id).await;
    accept(&store, &admin, &mut proposal, &[0], 0x23a9).await;
    let damage = format!(
        "UPDATE storyos.validation_receipts SET reservation_state = 'resolved'
          WHERE proposal_revision_id = '{earlier}'"
    );
    run_without_foreign_keys(&admin, &damage).await;
    let id = proposal.proposal_id.clone();
    let damaged = async |proposal_id| {
        let damaged = unavailable_revisions(&admin, &scope, proposal_id).await;
        damaged.unwrap()
    };
    let before = [damaged(Some(&id)).await, damaged(None).await];
    let read = store.read_proposal(&scope, &id).await;
    undo_source(&store, &admin, &mut proposal, 0x23aa).await;
    let after = [damaged(Some(&id)).await, damaged(None).await];
    accept(&store, &admin, &mut proposal, &[0], 0x23ab).await;

    let earlier = || vec![earlier.clone()];
    assert!(read.is_err());
    assert_eq!(
        (before, after),
        ([earlier(), earlier()], [Vec::new(), earlier()])
    );
}
