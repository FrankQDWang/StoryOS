//! A save that names the Author Actions that it takes back (ADR 0150).

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, AuthorCommandAdmissionIds,
    AuthorEditSettlement, AuthorEditSettlementEffect, CreateVolumeInput, DeleteChapterInput,
    EditorSessionId, ProjectScope, RejectProposalOperationsInput, RejectionNote,
    SetCurrentChapterInput, UndoLatestAuthorActionInput, UndoLatestAuthorActionSettlement,
};
use storyos_core::{AuthorEditPrimitive, TransitionOutcome};
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::author_edit::AuthorEditFault;
use crate::open_author_action::latest_open_author_action;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal,
};
use crate::shared_tests::command_sequence_proposal_decision::{
    REJECT_PROPOSAL_OPERATIONS, reject_proposal_operations,
};
use crate::shared_tests::command_sequence_proposal_undo_chain::withdraw;
use crate::shared_tests::command_sequence_secondary_operation::{
    CandidateEdit, TwoOperationProposal, chapter_blocks, edit_operation_candidate,
    one_operation_proposal, proposal_head,
};
use crate::shared_tests::command_sequence_structure::{
    CREATE_VOLUME, DELETE_CHAPTER, SET_CURRENT_CHAPTER, create_volume, delete_chapter,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, issued, run_without_foreign_keys, stores, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::{
    edit_in_chapter_of, issued_undo, resulting_revision, session_chapter_head, undo,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::Client;

/// One page of the author: a writer Editor Session on one Chapter, with its latest Revision.
struct Page<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    scope: ProjectScope,
    chapter_id: String,
    /// The Block of the saves, or `None` for the first Block of the Chapter.
    block_id: Option<String>,
    editor_session_id: String,
    head: String,
    saves: u64,
    base: u16,
    /// The last offset from `base` that a command has as its suffix.
    last_offset: u8,
}

impl<'a> Page<'a> {
    /// A new Project whose Chapter A is open. Returns Chapter B too.
    async fn open(
        store: &'a PostgresProjectReader,
        admin: &'a Client,
        base: u16,
    ) -> (Self, String) {
        let (scope, chapter_id, chapter_b, _revision_b, editor_session_id) =
            two_chapter_writer(store, base).await;
        let head = session_chapter_head(admin, &editor_session_id).await;
        let page = Self {
            store,
            admin,
            scope,
            chapter_id,
            block_id: None,
            editor_session_id,
            head,
            saves: 0,
            base,
            last_offset: 8,
        };
        (page, chapter_b)
    }

    /// The page of a Project with one open candidate. Its saves go to the Block with no candidate.
    fn beside_candidate(
        store: &'a PostgresProjectReader,
        admin: &'a Client,
        proposal: &TwoOperationProposal,
        base: u16,
    ) -> Self {
        Self {
            store,
            admin,
            scope: proposal.scope.clone(),
            chapter_id: proposal.chapter_id.clone(),
            block_id: Some(proposal.operations[1].1.clone()),
            editor_session_id: proposal.editor_session_id.clone(),
            head: proposal.chapter_revision_id.clone(),
            saves: 90,
            base,
            last_offset: 9,
        }
    }

    fn next_suffix(&mut self) -> u16 {
        self.last_offset += 1;
        block_suffix(self.base, self.last_offset.into())
    }

    /// The save that puts `text` at the UTF-16 range `from..to` of the first Block.
    async fn save_command(
        &mut self,
        (from, to, text): (u32, u32, &str),
        named: Option<u64>,
    ) -> ApplyAuthorEditCommand {
        self.saves += 1;
        let id = || Uuid::now_v7().to_string();
        let suffix = format!("{:04x}", block_suffix(self.base, self.last_offset.into()));
        let edit = NamedEdit {
            editor_session_id: &self.editor_session_id,
            chapter_id: &self.chapter_id,
            expected_revision_id: &self.head,
            suffix: &suffix,
            local_intent_sequence: self.saves,
            text,
            proposal_target: None,
        };
        adjusted_edit_command(self.store, &self.scope, edit, |command| {
            command.ids = AuthorCommandAdmissionIds {
                command_id: id(),
                author_command_admission_id: id(),
                receipt_id: id(),
            };
            command.challenge_binding.idempotency_key = id();
            command.nonce_digest = format!("sha256:nonce-{}", id());
            command.correlation_id = id();
            command.undo_group_id = id();
            command.completed_intent_record_id = id();
            command.compensated_source_sequence = named;
            let selection = &mut command.author_edit_units[0].selection_snapshot;
            (selection.from, selection.to) = (from, to);
            if let AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id,
                from: start,
                to: end,
                ..
            } = &mut command.author_edit_units[0].normalized_primitives[0]
            {
                if let Some(block_id) = &self.block_id {
                    manuscript_block_id.clone_from(block_id);
                }
                (*start, *end) = (from, to);
            }
        })
        .await
    }

    /// Settles one save. Returns its Author Action, and the Author Undo Frontier that its answer
    /// gives to the page.
    async fn save(&mut self, change: (u32, u32, &str), named: Option<u64>) -> (u64, Option<u64>) {
        let command = self.save_command(change, named).await;
        let settled = self.store.apply_author_edit(&command).await.unwrap();
        self.saved(&settled)
    }

    fn saved(&mut self, settled: &AuthorEditSettlement) -> (u64, Option<u64>) {
        let AuthorEditSettlementEffect::AuthoritativeApplied {
            ids,
            author_action_sequence,
            ..
        } = &settled.effect
        else {
            panic!("the save must apply, got {settled:?}");
        };
        self.head.clone_from(&ids.revision_id);
        (
            *author_action_sequence,
            settled
                .editor_session
                .as_ref()
                .and_then(|session| session.author_undo_frontier_sequence),
        )
    }

    async fn frontier(&self) -> Option<u64> {
        latest_open_author_action(self.admin, &self.scope)
            .await
            .unwrap()
    }

    async fn undo_call(&mut self, expected: u64) -> CommandCall<UndoLatestAuthorActionInput> {
        let suffix = self.next_suffix();
        let input = UndoLatestAuthorActionInput {
            editor_session_id: EditorSessionId::new(self.editor_session_id.clone()),
            expected_author_undo_frontier_sequence: expected,
            expected_authoritative_revision_id: self.head.clone(),
        };
        issued_undo(self.store, &self.scope, suffix, input).await
    }

    /// Settles one Author Undo of the latest open action. Returns the action that it took back.
    async fn author_undo(&mut self) -> u64 {
        let expected = self.frontier().await.expect("an open Author Action");
        let call = self.undo_call(expected).await;
        source_of(&undo(self.store, &call).await.unwrap())
    }

    async fn text(&self) -> String {
        chapter_blocks(self.store, &self.scope, &self.chapter_id).await[0]
            .1
            .clone()
    }

    /// The disposition and the source of one Author Action.
    async fn action(&self, sequence: u64) -> (String, Option<u64>) {
        let row = self
            .admin
            .query_one(
                "SELECT disposition, compensated_source_sequence::text
                   FROM storyos.author_action_entries
                  WHERE project_id = $1::text::uuid
                    AND author_action_sequence = $2::text::numeric",
                &[&self.scope.project_id.as_ref(), &sequence.to_string()],
            )
            .await
            .unwrap();
        (
            row.get(/*idx*/ 0),
            row.get::<_, Option<String>>(/*idx*/ 1)
                .map(|source| source.parse().unwrap()),
        )
    }

    /// Deletes one Chapter of the tree and returns its Author Action.
    async fn delete_chapter(&mut self, chapter_id: &str) -> u64 {
        let input = DeleteChapterInput {
            chapter_id: storyos_application::ChapterId::new(chapter_id.to_owned()),
            expected_tree_revision: self.tree_revision().await,
        };
        let suffix = self.next_suffix();
        let call = issued(self.store, &self.scope, suffix, &DELETE_CHAPTER, input).await;
        delete_chapter(self.store, &call).await.unwrap();
        self.frontier().await.unwrap()
    }

    /// Shows `to` in place of the Chapter `from`, as a click in the tree does.
    async fn switch(&mut self, from: &str, to: &str) {
        let input = SetCurrentChapterInput {
            editor_session_id: EditorSessionId::new(self.editor_session_id.clone()),
            chapter_id: to.to_owned(),
            expected_current_chapter_id: from.to_owned(),
            expected_target_revision_id: chapter_head(self.admin, to).await,
        };
        let suffix = self.next_suffix();
        let call = issued(self.store, &self.scope, suffix, &SET_CURRENT_CHAPTER, input).await;
        self.store
            .set_current_chapter(&call.envelope, &call.input)
            .await
            .unwrap();
    }

    async fn create_volume(&mut self) -> u64 {
        let input = CreateVolumeInput {
            title: "Volume".to_owned(),
            expected_tree_revision: self.tree_revision().await,
        };
        let suffix = self.next_suffix();
        let call = issued(self.store, &self.scope, suffix, &CREATE_VOLUME, input).await;
        create_volume(self.store, &call).await.unwrap();
        self.frontier().await.unwrap()
    }

    async fn tree_revision(&self) -> u64 {
        self.admin
            .query_one(
                "SELECT tree_revision::text FROM storyos.projects
                  WHERE project_id = $1::text::uuid",
                &[&self.scope.project_id.as_ref()],
            )
            .await
            .unwrap()
            .get::<_, String>(/*idx*/ 0)
            .parse()
            .unwrap()
    }
}

fn source_of(settled: &UndoLatestAuthorActionSettlement) -> u64 {
    match &settled.outcome {
        TransitionOutcome::Applied(applied) => applied.source_sequence,
        other => panic!("the Author Undo must apply, got {other:?}"),
    }
}

fn compensation(source: u64) -> (String, Option<u64>) {
    ("compensation".to_owned(), Some(source))
}

fn forward() -> (String, Option<u64>) {
    ("forward".to_owned(), None)
}

/// Delete a Chapter, type, and press undo two times: the text goes, and then the Chapter is back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_after_taken_back_saves_gives_a_deleted_chapter_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, 0xdb80).await;
    let before = page.text().await;
    let deletion = page.delete_chapter(&chapter_b).await;

    let (first, _) = page.save((0, 0, "a"), None).await;
    let (second, _) = page.save((1, 1, "b"), None).await;
    // One save takes both saves back, and its answer gives the deletion to the page.
    let (taken_back, frontier) = page.save((0, 2, ""), Some(first)).await;
    assert_eq!(
        (page.text().await, page.action(taken_back).await, frontier),
        (before.clone(), compensation(first), Some(deletion))
    );
    assert_eq!(second, first + 1);
    assert_eq!(page.author_undo().await, deletion);
    assert_eq!(
        (
            page.text().await,
            chapter_blocks(&store, &page.scope, &chapter_b).await.len()
        ),
        (before, 1)
    );
}

/// 接受, type, and press undo two times: the text goes, and then the Acceptance.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_after_taken_back_saves_takes_the_acceptance_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let base = 0xdb90;
    let (scope, input, _head) = acceptable_proposal(&store, &admin, base).await;
    let chapter_id: String = admin
        .query_one(
            "SELECT chapter_id::text FROM storyos.proposals WHERE proposal_id = $1::text::uuid",
            &[&input.proposal_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let editor_session_id = input.editor_session_id.as_ref().to_owned();
    let before = chapter_blocks(&store, &scope, &chapter_id).await;
    let call = issued(&store, &scope, base + 9, &ACCEPT_PROPOSAL, input).await;
    accept_proposal(&store, &call).await.unwrap();
    let head = resulting_revision(&admin, &call.envelope.ids.receipt_id).await;
    edit_in_chapter_of(&admin, &editor_session_id, &head).await;
    let mut page = Page {
        store: &store,
        admin: &admin,
        scope,
        chapter_id,
        block_id: None,
        editor_session_id,
        head,
        saves: 0,
        base,
        last_offset: 9,
    };
    let acceptance = page.frontier().await.unwrap();
    let accepted = page.text().await;

    let (first, _) = page.save((0, 0, "a"), None).await;
    page.save((1, 1, "b"), None).await;
    let (taken_back, frontier) = page.save((0, 2, ""), Some(first)).await;
    assert_eq!(
        (page.text().await, page.action(taken_back).await, frontier),
        (accepted, compensation(first), Some(acceptance))
    );
    // The Acceptance goes with a direct Compensation, not with a Reversal Proposal.
    assert_eq!(page.author_undo().await, acceptance);
    assert_eq!(
        chapter_blocks(&store, &page.scope, &page.chapter_id).await,
        before
    );
}

/// The fourth reader of the walk: the undo of a candidate edit asks if that edit is the latest
/// open action.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_after_taken_back_saves_takes_a_candidate_edit_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let base = 0xdba0;
    let proposal = one_operation_proposal(&store, &admin, base).await;
    let candidate = head_candidate(&admin, &proposal.proposal_id).await;
    let edit = CandidateEdit {
        operation: 0,
        suffix: base + 9,
        local_intent_sequence: 90,
        text: "Edited ",
    };
    edit_operation_candidate(&store, &admin, &proposal, edit).await;
    let candidate_edit = latest_open_author_action(&admin, &proposal.scope)
        .await
        .unwrap()
        .unwrap();
    let mut page = Page::beside_candidate(&store, &admin, &proposal, base);
    let mut first = None;
    for change in [(0, 0, "a"), (1, 1, "b"), (0, 2, "")] {
        let named = (change.2.is_empty()).then_some(first).flatten();
        let (sequence, _) = page.save(change, named).await;
        first.get_or_insert(sequence);
    }
    assert_eq!(page.frontier().await, Some(candidate_edit));
    assert_eq!(page.author_undo().await, candidate_edit);
    assert_eq!(
        head_candidate(&admin, &proposal.proposal_id).await,
        candidate
    );
}

/// The author types a letter and takes it away with Backspace, and the undo step of the page has
/// both. The text of the save is the text of the Head, and the save still takes both actions back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_with_no_change_of_the_text_takes_back_a_letter_and_its_deletion() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, 0xf090).await;
    let (earlier, _) = page.save((0, 0, "earlier "), None).await;
    let before = page.text().await;
    let deletion = page.delete_chapter(&chapter_b).await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let (backspace, _) = page.save((0, 1, ""), None).await;
    assert_eq!(page.text().await, before);

    let (taken_back, frontier) = page.save((0, 0, ""), Some(letter)).await;
    assert_eq!(taken_back, backspace + 1);
    assert_eq!(
        (page.text().await, page.action(taken_back).await, frontier),
        (before, compensation(letter), Some(deletion))
    );
    assert_eq!(page.author_undo().await, deletion);
    assert_eq!(
        chapter_blocks(&store, &page.scope, &chapter_b).await.len(),
        1
    );
    // The lineage of the Head goes to the text before the letter, so the earlier edit goes too.
    assert_eq!(page.author_undo().await, earlier);
}

/// The author types a letter and cuts it, which are two undo steps of the page. The undo of the cut
/// and the undo of the letter each take one action back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_cut_and_of_the_letter_before_it_reach_the_action_before_both() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, 0xf0a0).await;
    let deletion = page.delete_chapter(&chapter_b).await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let (cut, _) = page.save((0, 1, ""), None).await;
    let (letter_back, after_cut) = page.save((0, 0, "a"), Some(cut)).await;
    let (letter_gone, after_letter) = page.save((0, 1, ""), Some(letter)).await;
    assert_eq!(
        (page.action(letter_back).await, after_cut),
        (compensation(cut), Some(letter))
    );
    assert_eq!(
        (page.action(letter_gone).await, after_letter),
        (compensation(letter), Some(deletion))
    );
    assert_eq!(page.author_undo().await, deletion);
}

/// A save with no change of the text that does not take back what it names changes nothing.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_with_no_change_and_a_wrong_name_has_no_effect() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (case, base) in [
        ("the text before the named action is another text", 0xf0b0),
        ("a structure change between", 0xf0c0),
    ] {
        let (mut page, _chapter_b) = Page::open(&store, &admin, base).await;
        let (letter, _) = page.save((0, 0, "a"), None).await;
        let named = if case == "a structure change between" {
            page.save((0, 1, ""), None).await;
            page.create_volume().await;
            letter
        } else {
            page.save((1, 1, "b"), None).await.0
        };
        let frontier = page.frontier().await;
        let command = page.save_command((0, 0, ""), Some(named)).await;
        let settled = store.apply_author_edit(&command).await.unwrap();
        observed.push((
            case,
            matches!(settled.effect, AuthorEditSettlementEffect::NoEffect { .. }),
            page.frontier().await == frontier,
        ));
        expected.push((case, true, true));
    }
    assert_eq!(observed, expected);
}

/// A long run of typing is one undo step of the page. One Author Action takes all its saves back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn one_save_takes_forty_saves_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xdbb0).await;
    let volume = page.create_volume().await;
    let before = page.text().await;
    let mut first = None;
    for at in 0..40 {
        let (sequence, _) = page.save((at, at, "a"), None).await;
        first.get_or_insert(sequence);
        // The saves of an author take more time than the window of the challenge rate.
        admin
            .execute(
                "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
                  WHERE project_id = $1::text::uuid",
                &[&page.scope.project_id.as_ref()],
            )
            .await
            .unwrap();
    }
    let (taken_back, frontier) = page.save((0, 40, ""), first).await;
    assert_eq!(
        (page.text().await, page.action(taken_back).await, frontier),
        (before, compensation(first.unwrap()), Some(volume))
    );
}

/// Each row is a save that names an action and is an ordinary edit, so no text is lost and the
/// next Author Undo takes back that save.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_that_does_not_take_back_what_it_names_is_an_ordinary_edit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (case, base) in [
        ("another text", 0xdbc0),
        ("a structure change between", 0xdbd0),
        ("an edit of another Chapter between", 0xdec0),
        ("an action that is not open", 0xdbe0),
        ("an action that does not exist", 0xdbf0),
    ] {
        let (mut page, chapter_b) = Page::open(&store, &admin, base).await;
        let (first, _) = page.save((0, 0, "a"), None).await;
        let change = if case == "another text" {
            (0, 1, "c")
        } else {
            (0, 1, "")
        };
        let mut named = first;
        match case {
            "a structure change between" => {
                page.create_volume().await;
            }
            "an edit of another Chapter between" => {
                let chapter_a = std::mem::replace(&mut page.chapter_id, chapter_b);
                let head_a = page.head.clone();
                page.head = chapter_head(&admin, &page.chapter_id).await;
                edit_in_chapter_of(&admin, &page.editor_session_id, &page.head).await;
                page.save((0, 0, "b"), None).await;
                page.chapter_id = chapter_a;
                page.head = head_a;
                edit_in_chapter_of(&admin, &page.editor_session_id, &page.head).await;
            }
            "an action that is not open" => {
                page.save((0, 1, ""), Some(first)).await;
                page.save((0, 0, "a"), None).await;
            }
            "an action that does not exist" => named = first + 7,
            _ => {}
        }
        let (sequence, frontier) = page.save(change, Some(named)).await;
        observed.push((
            case,
            page.action(sequence).await,
            frontier == Some(sequence),
        ));
        expected.push((case, forward(), true));
        assert_eq!(page.author_undo().await, sequence, "{case}");
    }
    assert_eq!(observed, expected);
}

/// The actions between an edit and its undo that write no Authoritative Commit: a Rejection, a
/// Withdrawal, and a switch of the Chapter and back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_does_not_take_back_an_action_with_no_commit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (case, base) in [
        ("a Rejection", 0xf0d0),
        ("a Withdrawal", 0xf0e0),
        ("a switch of the Chapter", 0xf0f0),
    ] {
        let (mut page, between, letter) = if case == "a switch of the Chapter" {
            let (mut page, chapter_b) = Page::open(&store, &admin, base).await;
            let (letter, _) = page.save((0, 0, "a"), None).await;
            let chapter_a = page.chapter_id.clone();
            page.switch(&chapter_a, &chapter_b).await;
            page.switch(&chapter_b, &chapter_a).await;
            (page, 2, letter)
        } else {
            let mut proposal = one_operation_proposal(&store, &admin, base).await;
            let mut page = Page::beside_candidate(&store, &admin, &proposal, base);
            let (letter, _) = page.save((0, 0, "a"), None).await;
            proposal.chapter_revision_id.clone_from(&page.head);
            let suffix = page.next_suffix();
            if case == "a Rejection" {
                let input = RejectProposalOperationsInput {
                    editor_session_id: EditorSessionId::new(page.editor_session_id.clone()),
                    proposal_id: proposal.proposal_id.clone(),
                    proposal_revision_id: proposal_head(&admin, &proposal.proposal_id).await.0,
                    selected_pending_operation_ids: vec![proposal.operations[0].0.clone()],
                    expected_authoritative_revision_id: page.head.clone(),
                    rejection_note: RejectionNote::Omitted,
                };
                let call = issued(
                    &store,
                    &page.scope,
                    suffix,
                    &REJECT_PROPOSAL_OPERATIONS,
                    input,
                )
                .await;
                reject_proposal_operations(&store, &call).await.unwrap();
            } else {
                withdraw(&store, &admin, &proposal, suffix).await;
            }
            (page, 1, letter)
        };
        assert_eq!(page.frontier().await, Some(letter + between), "{case}");
        let (sequence, frontier) = page.save((0, 1, ""), Some(letter)).await;
        observed.push((case, page.action(sequence).await, frontier));
        expected.push((case, forward(), Some(sequence)));
    }
    assert_eq!(observed, expected);
}

/// A stored source that is not lower than its Compensation cannot come from a command. The read
/// then fails, and it does not run with no end.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_the_latest_open_action_fails_on_a_source_that_is_not_earlier() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xff00).await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let (taken_back, _) = page.save((0, 1, ""), Some(letter)).await;
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.author_action_entries SET compensated_source_sequence = {taken_back}
              WHERE project_id = '{}' AND author_action_sequence = {taken_back}",
            page.scope.project_id.as_ref()
        ),
    )
    .await;
    admin
        .batch_execute("SET statement_timeout = '5s'")
        .await
        .unwrap();
    let failure = latest_open_author_action(&admin, &page.scope)
        .await
        .expect_err("the read must fail");
    let database = failure
        .downcast_ref::<tokio_postgres::Error>()
        .and_then(tokio_postgres::Error::as_db_error)
        .expect("a database error");
    assert!(database.message().contains(&format!(
        "Compensation {taken_back} has a source that is not earlier"
    )));
}

/// Two runs of typing are in one save. The first undo gives a text that the Server never had, so
/// it is an ordinary edit. The second undo gives the text from before the save.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_part_of_a_save_closes_with_the_undo_of_the_rest() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xde80).await;
    let before = page.text().await;
    let earlier = page.frontier().await;
    let (both, _) = page.save((0, 0, "ab"), None).await;
    let (part, part_frontier) = page.save((1, 2, ""), Some(both)).await;
    let (rest, rest_frontier) = page.save((0, 1, ""), Some(both)).await;
    assert_eq!(
        (page.action(part).await, part_frontier),
        (forward(), Some(part))
    );
    assert_eq!(
        (page.action(rest).await, rest_frontier, page.text().await),
        (compensation(both), earlier, before)
    );
}

/// A redo is an ordinary edit, and the next undo names it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_redo_is_an_ordinary_edit_that_the_next_undo_takes_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xde90).await;
    let volume = page.create_volume().await;
    let before = page.text().await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    page.save((0, 1, ""), Some(letter)).await;
    let (redo, redo_frontier) = page.save((0, 0, "a"), None).await;
    let (again, frontier) = page.save((0, 1, ""), Some(redo)).await;
    assert_eq!(
        (page.action(redo).await, redo_frontier),
        (forward(), Some(redo))
    );
    assert_eq!(
        (page.action(again).await, frontier, page.text().await),
        (compensation(redo), Some(volume), before)
    );
    assert_eq!(page.author_undo().await, volume);
}

/// An exact retry gives the first answer, also after later actions. The third reader of the walk
/// is the retry of an Author Undo that did not apply: it gives the Author Undo Frontier of its
/// time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_gives_the_first_answer_after_taken_back_saves() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xdea0).await;
    let volume = page.create_volume().await;
    let (first, _) = page.save((0, 0, "a"), None).await;
    page.save((1, 1, "b"), None).await;
    let command = page.save_command((0, 2, ""), Some(first)).await;
    let settled = store.apply_author_edit(&command).await.unwrap();
    page.saved(&settled);

    let stale = page.undo_call(first).await;
    let refused = undo(&store, &stale).await.unwrap();
    let TransitionOutcome::Conflicted(_) = &refused.outcome else {
        panic!("an Author Undo of a closed action must conflict, got {refused:?}");
    };
    let applied_call = page.undo_call(volume).await;
    let applied = undo(&store, &applied_call).await.unwrap();
    assert_eq!(source_of(&applied), volume);
    page.save((0, 0, "later"), None).await;

    let retry = |call: &CommandCall<UndoLatestAuthorActionInput>| {
        crate::shared_tests::command_sequence_support::with_new_request_ids(call)
    };
    assert_eq!(undo(&store, &retry(&stale)).await.unwrap(), refused);
    assert_eq!(undo(&store, &retry(&applied_call)).await.unwrap(), applied);
    let mut again = command.clone();
    again.ids = AuthorCommandAdmissionIds {
        command_id: Uuid::now_v7().to_string(),
        author_command_admission_id: Uuid::now_v7().to_string(),
        receipt_id: Uuid::now_v7().to_string(),
    };
    assert_eq!(
        store.apply_author_edit(&again).await.unwrap(),
        AuthorEditSettlement {
            editor_session: None,
            ..settled
        }
    );
}

/// The process stops between the Admission and the settlement of a save. The outcome Query settles
/// it from the stored command, with the action that the save names.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_outcome_query_of_a_cut_save_takes_back_what_the_save_names() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xdeb0).await;
    let before = page.text().await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let command = page.save_command((0, 1, ""), Some(letter)).await;
    store
        .apply_author_edit_with_fault(&command, AuthorEditFault::AfterAdmissionBeforeCore)
        .await
        .expect_err("the cut must stop after the admit step");
    let ApplyAuthorEditOutcome::Committed(committed) =
        super::author_edit::outcome(&store, &command).await
    else {
        panic!("the outcome Query must settle the save");
    };
    let (sequence, _) = page.saved(&committed.settlement);
    assert_eq!(
        (page.action(sequence).await, page.text().await),
        (compensation(letter), before)
    );
}

/// A structure change and the undo of a letter both read the open actions and then wait for the
/// counters. PostgreSQL ends one of them, and the page sends it again, so it sees the other one. The
/// structure change is open in each order.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_never_takes_back_an_action_that_waits_beside_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (_other_store, holder) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xff10).await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let command = page.save_command((0, 1, ""), Some(letter)).await;
    let input = CreateVolumeInput {
        title: "Volume".to_owned(),
        expected_tree_revision: page.tree_revision().await,
    };
    let suffix = page.next_suffix();
    let call = issued(&store, &page.scope, suffix, &CREATE_VOLUME, input).await;
    holder.batch_execute("BEGIN").await.unwrap();
    holder
        .execute(
            "SELECT 1 FROM storyos.scope_counters WHERE project_id = $1::text::uuid FOR UPDATE",
            &[&page.scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    // The two commands wait for the counters in this order.
    let queue = async {
        wait_for_counters(&admin, 1).await;
        let release = async {
            wait_for_counters(&admin, 2).await;
            holder.batch_execute("COMMIT").await.unwrap();
        };
        tokio::join!(settled_or_recovered(&store, &command), release).0
    };
    let volume = async {
        for _ in 0..10 {
            if create_volume(&store, &call).await.is_ok() {
                return;
            }
        }
        panic!("the structure change must apply");
    };
    let ((), saved) = tokio::join!(volume, queue);
    let (sequence, _) = page.saved(&saved);
    let undone = [page.author_undo().await, page.author_undo().await];
    let (action, open) = if sequence == letter + 1 {
        (compensation(letter), [letter + 2, letter - 1])
    } else {
        (forward(), [letter + 2, letter + 1])
    };
    assert_eq!((page.action(sequence).await, undone), (action, open));
}

/// Waits until `count` commands wait for the counters of a Project.
async fn wait_for_counters(admin: &Client, count: i64) {
    for _ in 0..500 {
        let waiting: i64 = admin
            .query_one(
                "SELECT count(DISTINCT waiting.pid) FROM pg_locks AS waiting
                  WHERE NOT waiting.granted
                    AND EXISTS (SELECT 1 FROM pg_locks AS held
                                 WHERE held.pid = waiting.pid AND held.granted
                                   AND held.relation = 'storyos.scope_counters'::regclass)",
                &[],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        if waiting >= count {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("{count} commands must wait for the counters");
}

/// Two saves of one Editor Session take the same letter back at the same time. One takes it back, and
/// the other has the conflict of an earlier Revision.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_saves_of_one_session_at_the_same_time_take_one_letter_back_one_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0xf080).await;
    let earlier = page.frontier().await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let left = page.save_command((0, 1, ""), Some(letter)).await;
    let right = page.save_command((0, 1, ""), Some(letter)).await;
    let (left, right) = tokio::join!(
        settled_or_recovered(&store, &left),
        settled_or_recovered(&store, &right)
    );
    let mut effects = [left, right].map(|settled| match settled.effect {
        AuthorEditSettlementEffect::AuthoritativeApplied { .. } => "applied".to_owned(),
        AuthorEditSettlementEffect::Conflicted { reason, .. } => format!("{reason:?}"),
        other => format!("{other:?}"),
    });
    effects.sort_unstable();
    assert_eq!(effects, ["StaleAuthoritativeHead", "applied"]);
    assert_eq!(page.frontier().await, earlier);
}

/// The settlement of one save, as the page gets it after a race. When the settlement fails, the
/// outcome Query settles the save. When the Admission fails, the page sends the save again.
async fn settled_or_recovered(
    store: &PostgresProjectReader,
    command: &ApplyAuthorEditCommand,
) -> AuthorEditSettlement {
    for _ in 0..10 {
        if let Ok(settled) = store.apply_author_edit(command).await {
            return settled;
        }
        if let Ok(ApplyAuthorEditOutcome::Committed(committed)) =
            super::author_edit::outcome_result(store, command).await
        {
            return committed.settlement;
        }
    }
    panic!("the save must settle");
}

/// The candidate text of the current Revision of one Proposal.
async fn head_candidate(admin: &Client, proposal_id: &str) -> String {
    admin
        .query_one(
            "SELECT revision.candidate_text
               FROM storyos.proposal_heads AS head
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.proposal_id, revision.revision_id) =
                    (head.proposal_id, head.current_revision_id)
              WHERE head.proposal_id = $1::text::uuid",
            &[&proposal_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

async fn chapter_head(admin: &Client, chapter_id: &str) -> String {
    admin
        .query_one(
            "SELECT current_revision_id::text FROM storyos.authoritative_heads
              WHERE manuscript_object_id = $1::text::uuid",
            &[&chapter_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}
