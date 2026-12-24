//! A save of a candidate that names the Author Actions that it takes back (ADR 0154).

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, AuthorCommandAdmissionIds,
    AuthorEditProposalTarget, AuthorEditSettlement, AuthorEditSettlementEffect,
};
use uuid::Uuid;

use super::proposal_acceptance_undo_chain::{accept, derivable_proposal};
use super::save_takes_back::{Page, compensation, forward};
use crate::PostgresProjectReader;
use crate::author_edit::AuthorEditFault;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_secondary_operation::{
    TwoOperationProposal, operation_candidates, proposal_head_revision, two_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{run_without_foreign_keys, stores};
use crate::statement_cache::Client;

/// The index of the first part of the group and of the second one.
const FIRST: usize = 0;
const SECOND: usize = 1;

/// One page of the author with a group of two candidates.
struct CandidatePage<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    proposal: TwoOperationProposal,
    page: Page<'a>,
}

impl<'a> CandidatePage<'a> {
    async fn open(store: &'a PostgresProjectReader, admin: &'a Client, base: u16) -> Self {
        let proposal = two_operation_proposal(store, admin, base).await;
        Self::of(store, admin, proposal, base).await
    }

    async fn of(
        store: &'a PostgresProjectReader,
        admin: &'a Client,
        proposal: TwoOperationProposal,
        base: u16,
    ) -> Self {
        let page = Page::beside_candidate(store, admin, &proposal, base);
        // The commands of the fixture count for the rate of the challenges too.
        admin
            .execute(
                "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
                  WHERE project_id = $1::text::uuid",
                &[&page.scope.project_id.as_ref()],
            )
            .await
            .unwrap();
        Self {
            store,
            admin,
            proposal,
            page,
        }
    }

    /// The save that puts `text` at the UTF-16 range `from..to` of the candidate of `part`.
    async fn command(
        &mut self,
        part: usize,
        change: (u32, u32, &str),
        named: Option<u64>,
    ) -> ApplyAuthorEditCommand {
        let (operation_id, manuscript_block_id) = self.proposal.operations[part].clone();
        let target = AuthorEditProposalTarget {
            proposal_id: self.proposal.proposal_id.clone(),
            operation_id,
            revision_id: proposal_head_revision(self.admin, &self.proposal.proposal_id).await,
            manuscript_block_id,
        };
        let heads = self
            .admin
            .query(
                "SELECT head.current_revision_id::text
                   FROM storyos.proposal_heads AS head
                   JOIN storyos.proposal_revisions AS revision
                     ON (revision.proposal_id, revision.revision_id) =
                        (head.proposal_id, head.current_revision_id)
                  WHERE head.project_id = $1::text::uuid AND revision.closure = 'open'
                  ORDER BY 1",
                &[&self.page.scope.project_id.as_ref()],
            )
            .await
            .unwrap()
            .iter()
            .map(|row| row.get(/*idx*/ 0))
            .collect();
        self.page
            .command_on(Some((target, heads)), change, named)
            .await
    }

    /// Settles one save of a candidate and returns its Author Action.
    async fn save(&mut self, part: usize, change: (u32, u32, &str), named: Option<u64>) -> u64 {
        let command = self.command(part, change, named).await;
        saved(&self.store.apply_author_edit(&command).await.unwrap())
    }

    /// Accepts `parts`, and returns the Acceptance.
    async fn accept(&mut self, parts: &[usize]) -> u64 {
        let suffix = self.page.next_suffix();
        let (store, admin) = (self.store, self.admin);
        let acceptance = accept(store, admin, &mut self.proposal, parts, suffix).await;
        self.page
            .head
            .clone_from(&self.proposal.chapter_revision_id);
        acceptance
    }

    /// Settles the Author Undo of `acceptance`, the latest open action.
    async fn undo_acceptance(&mut self, acceptance: u64) {
        assert_eq!(self.page.author_undo().await, acceptance);
        self.page.head = self.page.shown().await[2].clone();
    }

    /// The Agent revises the candidate of `part` to `text`: a Revision with no Author Action.
    async fn agent_revises(&self, part: usize, text: &str) {
        run_without_foreign_keys(
            self.admin,
            &format!(
                "INSERT INTO storyos.proposal_revisions
                   (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                    closure, candidate_text, base_authoritative_revision_id, parent_revision_id)
                 SELECT owner_user_id, project_id, proposal_id, '{next}', generation, validation,
                        closure, candidate_text, base_authoritative_revision_id, revision_id
                   FROM storyos.proposal_revisions
                  WHERE revision_id = '{head}';
                 INSERT INTO storyos.validation_receipts
                   (owner_user_id, project_id, validation_receipt_id, proposal_id,
                    proposal_revision_id, result, base_authoritative_revision_id,
                    manuscript_block_id, candidate_text, reservation_state)
                 SELECT owner_user_id, project_id, '{validation}', proposal_id, '{next}', result,
                        base_authoritative_revision_id, manuscript_block_id, candidate_text,
                        reservation_state
                   FROM storyos.validation_receipts
                  WHERE proposal_revision_id = '{head}';
                 UPDATE storyos.proposal_heads SET current_revision_id = '{next}'
                  WHERE current_revision_id = '{head}';
                 UPDATE storyos.proposal_operations SET candidate_text = '{text}'
                  WHERE operation_id = '{operation}'",
                next = Uuid::now_v7(),
                validation = Uuid::now_v7(),
                head = proposal_head_revision(self.admin, &self.proposal.proposal_id).await,
                operation = self.proposal.operations[part].0,
            ),
        )
        .await;
    }

    async fn candidates(&self) -> Vec<String> {
        operation_candidates(self.admin, &self.proposal).await
    }
}

fn saved(settled: &AuthorEditSettlement) -> u64 {
    let AuthorEditSettlementEffect::ProposalRevised {
        author_action_sequence,
        ..
    } = settled.effect
    else {
        panic!("the save must change the candidate, got {settled:?}");
    };
    author_action_sequence
}

/// A structure change, an edit of the candidate, a run of two saves, and its undo. The undo step
/// takes the run back, and each Author Undo after it takes back the action before.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_run_in_a_candidate_takes_its_saves_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfa60).await;
    let volume = author.page.create_volume().await;
    let original = author.candidates().await;
    let earlier = author.save(FIRST, (0, 0, "Earlier "), None).await;
    let before = author.candidates().await;
    let first = author.save(FIRST, (0, 0, "a"), None).await;
    author.save(FIRST, (1, 1, "b"), None).await;
    let back = author.save(FIRST, (0, 2, ""), Some(first)).await;
    assert_eq!(
        (
            author.candidates().await,
            author.page.action(back).await,
            author.page.frontier().await
        ),
        (before, compensation(first), Some(earlier))
    );
    // The Head of the Proposal is the Revision of the save, and its lineage goes to the earlier edit.
    assert_eq!(author.page.author_undo().await, earlier);
    assert_eq!(author.candidates().await, original);
    assert_eq!(author.page.author_undo().await, volume);
}

/// A letter and its Backspace in a candidate are two open actions with no undo step of the page. A
/// save with no change of the text takes both back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_with_no_change_of_a_candidate_takes_back_a_letter_and_its_deletion() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfa70).await;
    let earlier = author.save(FIRST, (0, 0, "Earlier "), None).await;
    let before = author.candidates().await;
    let letter = author.save(FIRST, (0, 0, "a"), None).await;
    let backspace = author.save(FIRST, (0, 1, ""), None).await;

    // With a wrong name the save has no effect, as a save with no change has.
    let command = author.command(FIRST, (0, 0, ""), Some(backspace)).await;
    let settled = store.apply_author_edit(&command).await.unwrap();
    assert!(
        matches!(settled.effect, AuthorEditSettlementEffect::NoEffect { .. }),
        "got {settled:?}"
    );
    assert_eq!(author.page.frontier().await, Some(backspace));

    let back = author.save(FIRST, (0, 0, ""), Some(letter)).await;
    assert_eq!(
        (
            author.candidates().await,
            author.page.action(back).await,
            author.page.frontier().await
        ),
        (before, compensation(letter), Some(earlier))
    );
    assert_eq!(author.page.author_undo().await, earlier);
}

/// The undo of a letter in the second part and then of a letter in the first part. Each save takes
/// back its own letter, and the lineage of the Head goes through both.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_letters_in_two_parts_takes_each_letter_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfb40).await;
    let earlier = author.save(FIRST, (0, 0, "Earlier "), None).await;
    let before = author.candidates().await;
    let in_first = author.save(FIRST, (0, 0, "a"), None).await;
    let in_second = author.save(SECOND, (0, 0, "b"), None).await;
    let second_back = author.save(SECOND, (0, 1, ""), Some(in_second)).await;
    let after_second = author.page.frontier().await;
    let first_back = author.save(FIRST, (0, 1, ""), Some(in_first)).await;
    assert_eq!(
        (
            author.page.action(second_back).await,
            after_second,
            author.page.action(first_back).await,
            author.page.frontier().await,
            author.candidates().await
        ),
        (
            compensation(in_second),
            Some(in_first),
            compensation(in_first),
            Some(earlier),
            before
        )
    );
    assert_eq!(author.page.author_undo().await, earlier);
}

/// Two letters of the first part, each with its save back, after an earlier edit. An Author Undo
/// takes one more letter back before each save. The lineage of the Head goes through the two saves
/// to the earlier edit.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_lineage_goes_through_two_saves_that_take_letters_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfa40).await;
    let original = author.candidates().await;
    let earlier = author.save(FIRST, (0, 0, "Earlier "), None).await;
    for letter in ["a", "b"] {
        let action = author.save(FIRST, (0, 0, letter), None).await;
        let one_more = author.save(FIRST, (0, 0, "c"), None).await;
        assert_eq!(author.page.author_undo().await, one_more);
        author.save(FIRST, (0, 1, ""), Some(action)).await;
    }
    assert_eq!(author.page.author_undo().await, earlier);
    assert_eq!(author.candidates().await, original);
}

/// The Agent revises the first part between a letter in the second part and its undo. The save takes
/// the letter back, but the Author Undo of the edit before it would replace the text of the Agent.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_lineage_does_not_go_over_a_revision_of_the_agent() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfa50).await;
    let original = author.candidates().await;
    let in_first = author.save(FIRST, (0, 0, "a"), None).await;
    let in_second = author.save(SECOND, (0, 0, "b"), None).await;
    author.agent_revises(FIRST, "new").await;
    let back = author.save(SECOND, (0, 1, ""), Some(in_second)).await;
    assert_eq!(
        (author.page.action(back).await, author.page.frontier().await),
        (compensation(in_second), Some(in_first))
    );
    author.page.author_undo_stops().await;
    assert_eq!(
        author.candidates().await,
        ["new".to_owned(), original[SECOND].clone()]
    );
}

/// A redo is an ordinary edit, and the next undo names it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_redo_in_a_candidate_takes_the_redo_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfb50).await;
    let volume = author.page.create_volume().await;
    let letter = author.save(FIRST, (0, 0, "a"), None).await;
    author.save(FIRST, (0, 1, ""), Some(letter)).await;
    let redo = author.save(FIRST, (0, 0, "a"), None).await;
    let again = author.save(FIRST, (0, 1, ""), Some(redo)).await;
    assert_eq!(
        (
            author.page.action(redo).await,
            author.page.action(again).await,
            author.page.frontier().await
        ),
        (forward(), compensation(redo), Some(volume))
    );
    assert_eq!(author.page.author_undo().await, volume);
}

/// Each row is a save of a candidate that names an action and is an ordinary edit. So no text is
/// lost, and the next Author Undo takes that save back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_of_a_candidate_that_does_not_take_back_what_it_names_is_an_ordinary_edit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (case, base) in [
        ("another text", 0xfb80),
        ("an action that is not open", 0xfba0),
        ("a structure change between", 0xfbb0),
        ("a letter in the other part between", 0xfbc0),
        ("a letter in the Chapter between", 0xfbd0),
        ("a Rejection of the other part between", 0xfbe0),
        ("a Revision with no edited part", 0xfbf0),
    ] {
        let mut author = CandidatePage::open(&store, &admin, base).await;
        let letter = author.save(SECOND, (0, 0, "a"), None).await;
        let mut change = (0, 1, "");
        match case {
            "another text" => change = (0, 1, "c"),
            "an action that is not open" => {
                author.save(SECOND, (0, 1, ""), Some(letter)).await;
                author.save(SECOND, (0, 0, "a"), None).await;
            }
            "a structure change between" => {
                author.page.create_volume().await;
            }
            "a letter in the other part between" => {
                author.save(FIRST, (0, 0, "b"), None).await;
            }
            "a letter in the Chapter between" => {
                // The first Block has the candidate too, so the page takes no letter there. The
                // stored Rejection of its part makes it free.
                run_without_foreign_keys(
                    &admin,
                    &format!(
                        "DELETE FROM storyos.proposal_operations WHERE operation_id = '{}'",
                        author.proposal.operations[FIRST].0
                    ),
                )
                .await;
                author
                    .page
                    .edits_block(&author.proposal.operations[FIRST].1);
                author.page.save((0, 0, "b"), None).await;
            }
            "a Rejection of the other part between" => {
                let suffix = author.page.next_suffix();
                author.page.reject(&author.proposal, suffix).await;
            }
            // A Revision from before migration 0085.
            _ => {
                admin
                    .execute(
                        "UPDATE storyos.proposal_revisions
                            SET edited_operation_id = NULL, prior_operation_candidate_text = NULL
                          WHERE proposal_id = $1::text::uuid",
                        &[&author.proposal.proposal_id],
                    )
                    .await
                    .unwrap();
            }
        }
        let save = author.save(SECOND, change, Some(letter)).await;
        observed.push((
            case,
            author.page.action(save).await,
            author.page.frontier().await == Some(save),
        ));
        expected.push((case, forward(), true));
        assert_eq!(author.page.author_undo().await, save, "{case}");
    }
    assert_eq!(observed, expected);
}

/// A letter, 接受, and two undo presses. The undo of the Acceptance opens the same Proposal, so the
/// undo step of the letter takes it back, and the lineage goes through the Acceptance.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_letter_after_the_undo_of_its_acceptance_takes_the_letter_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfc80).await;
    let earlier = author.save(FIRST, (0, 0, "Earlier "), None).await;
    let before = author.candidates().await;
    let letter = author.save(FIRST, (0, 0, "a"), None).await;
    let acceptance = author.accept(&[FIRST, SECOND]).await;
    author.undo_acceptance(acceptance).await;
    let back = author.save(FIRST, (0, 1, ""), Some(letter)).await;
    assert_eq!(
        (author.page.action(back).await, author.candidates().await),
        (compensation(letter), before)
    );
    assert_eq!(author.page.author_undo().await, earlier);
}

/// The Head of the Proposal moved after the Acceptance of one part, so the undo of the Acceptance
/// gives a new Proposal with the same Operation. The letter is in the earlier Proposal, so a save of
/// the new one is an ordinary edit.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_does_not_take_back_a_letter_in_the_proposal_before_a_derived_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let base = 0xfc90;
    let proposal = derivable_proposal(&store, &admin, base).await;
    let mut author = CandidatePage::of(&store, &admin, proposal, base).await;
    let letter = author.save(FIRST, (0, 0, "a"), None).await;
    let acceptance = author.accept(&[FIRST]).await;
    let other = author.save(SECOND, (0, 0, "b"), None).await;
    author.save(SECOND, (0, 1, ""), Some(other)).await;
    author.undo_acceptance(acceptance).await;
    let derived: String = admin
        .query_one(
            "SELECT proposal_id::text FROM storyos.proposals
              WHERE project_id = $1::text::uuid AND proposal_id <> $2::text::uuid",
            &[
                &author.page.scope.project_id.as_ref(),
                &author.proposal.proposal_id,
            ],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    author.proposal.proposal_id = derived;
    let save = author.save(FIRST, (0, 1, ""), Some(letter)).await;
    assert_eq!(author.page.action(save).await, forward());
    assert_eq!(author.page.author_undo().await, save);
}

/// An exact retry gives the first answer of a Compensation, also after a later action.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_of_the_undo_in_a_candidate_gives_the_first_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfc00).await;
    let letter = author.save(FIRST, (0, 0, "a"), None).await;
    let command = author.command(FIRST, (0, 1, ""), Some(letter)).await;
    let settled = store.apply_author_edit(&command).await.unwrap();
    author.page.create_volume().await;
    let mut again = command.clone();
    let id = || Uuid::now_v7().to_string();
    again.ids = AuthorCommandAdmissionIds {
        command_id: id(),
        author_command_admission_id: id(),
        receipt_id: id(),
    };
    assert_eq!(store.apply_author_edit(&again).await.unwrap(), settled);
    assert_eq!(
        author.page.action(saved(&settled)).await,
        compensation(letter)
    );
}

/// The process stops between the Admission and the settlement of a save. The outcome Query settles
/// it from the stored command, with the action that the save names.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_outcome_query_of_a_cut_save_of_a_candidate_takes_back_what_it_names() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut author = CandidatePage::open(&store, &admin, 0xfc70).await;
    let before = author.candidates().await;
    let letter = author.save(FIRST, (0, 0, "a"), None).await;
    let command = author.command(FIRST, (0, 1, ""), Some(letter)).await;
    store
        .apply_author_edit_with_fault(&command, AuthorEditFault::AfterAdmissionBeforeCore)
        .await
        .expect_err("the cut must stop after the admit step");
    let ApplyAuthorEditOutcome::Committed(committed) =
        super::author_edit::outcome(&store, &command).await
    else {
        panic!("the outcome Query must settle the save");
    };
    let back = saved(&committed.settlement);
    assert_eq!(
        (author.page.action(back).await, author.candidates().await),
        (compensation(letter), before)
    );
}
