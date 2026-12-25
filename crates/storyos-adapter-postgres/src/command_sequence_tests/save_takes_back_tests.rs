//! A save that names the Author Actions that it takes back (ADR 0150).

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, AuthorCommandAdmissionIds,
    AuthorEditProposalTarget, AuthorEditSettlement, AuthorEditSettlementEffect,
    AuthorUndoFrontierPlace, ChapterId, CreateVolumeInput, DeleteChapterInput, EditorSessionId,
    ProjectScope, RejectProposalOperationsInput, RejectionNote, SetCurrentChapterInput, UndoEditor,
    UndoLatestAuthorActionInput, UndoLatestAuthorActionSettlement, UpdateChapterInput, VolumeId,
};
use storyos_core::{
    AuthorEditPrimitive, AuthorEditUnit, FirstLine, TransitionOutcome,
    UndoLatestAuthorActionUnavailable,
};
use uuid::Uuid;

use super::first_line::read_blocks;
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
use crate::shared_tests::command_sequence_proposal_undo_chain::{on, withdraw};
use crate::shared_tests::command_sequence_secondary_operation::{
    CandidateEdit, TwoOperationProposal, chapter_blocks, edit_operation_candidate,
    one_operation_proposal, proposal_head,
};
use crate::shared_tests::command_sequence_structure::{
    CREATE_VOLUME, DELETE_CHAPTER, SET_CURRENT_CHAPTER, UPDATE_CHAPTER, create_volume,
    delete_chapter, new_chapter, update_chapter,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, issued, run_without_foreign_keys, stores, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::{
    edit_in_chapter_of, issued_undo, latest_forward, resulting_revision, session_chapter_head, undo,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::Client;

/// One page of the author: a writer Editor Session on one Chapter, with its latest Revision.
pub(super) struct Page<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    pub(super) scope: ProjectScope,
    chapter_id: String,
    /// The Block of the saves, or `None` for the first Block of the Chapter.
    block_id: Option<String>,
    editor_session_id: String,
    pub(super) head: String,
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
        let page = Self::at(
            store,
            admin,
            scope,
            [chapter_id, editor_session_id, head],
            base,
        );
        (page, chapter_b)
    }

    fn at(
        store: &'a PostgresProjectReader,
        admin: &'a Client,
        scope: ProjectScope,
        [chapter_id, editor_session_id, head]: [String; 3],
        base: u16,
    ) -> Self {
        Self {
            store,
            admin,
            scope,
            chapter_id,
            block_id: None,
            editor_session_id,
            head,
            saves: 90,
            base,
            last_offset: 9,
        }
    }

    /// The page of a Project with one open candidate. Its saves go to the Block with no candidate.
    pub(super) fn beside_candidate(
        store: &'a PostgresProjectReader,
        admin: &'a Client,
        proposal: &TwoOperationProposal,
        base: u16,
    ) -> Self {
        let ids = [
            proposal.chapter_id.clone(),
            proposal.editor_session_id.clone(),
            proposal.chapter_revision_id.clone(),
        ];
        Self {
            block_id: Some(proposal.operations[1].1.clone()),
            ..Self::at(store, admin, proposal.scope.clone(), ids, base)
        }
    }

    /// The next saves of the Chapter go to `block_id`.
    pub(super) fn edits_block(&mut self, block_id: &str) {
        self.block_id = Some(block_id.to_owned());
    }

    pub(super) fn next_suffix(&mut self) -> u16 {
        self.last_offset += 1;
        block_suffix(self.base, self.last_offset.into())
    }

    /// The save that puts `text` at the UTF-16 range `from..to` of the first Block.
    async fn save_command(
        &mut self,
        change: (u32, u32, &str),
        named: Option<u64>,
    ) -> ApplyAuthorEditCommand {
        self.command_on(None, change, named).await
    }

    /// The same save of a candidate, when it is given with the Head of each open Proposal of the
    /// Chapter.
    pub(super) async fn command_on(
        &mut self,
        candidate: Option<(AuthorEditProposalTarget, Vec<String>)>,
        (from, to, text): (u32, u32, &str),
        named: Option<u64>,
    ) -> ApplyAuthorEditCommand {
        self.command_of(candidate, text, named, |unit| {
            let selection = &mut unit.selection_snapshot;
            (selection.from, selection.to) = (from, to);
            match &mut unit.normalized_primitives[0] {
                AuthorEditPrimitive::ReplaceBlockSelection {
                    from: start,
                    to: end,
                    ..
                }
                | AuthorEditPrimitive::ReplaceSelection {
                    from: start,
                    to: end,
                    ..
                } => (*start, *end) = (from, to),
                other => panic!("the save must replace a range, got {other:?}"),
            }
        })
        .await
    }

    /// The save of `text` at the start of the Block of the page or of the candidate, after `adjust`.
    async fn command_of(
        &mut self,
        candidate: Option<(AuthorEditProposalTarget, Vec<String>)>,
        text: &str,
        named: Option<u64>,
        adjust: impl FnOnce(&mut AuthorEditUnit),
    ) -> ApplyAuthorEditCommand {
        let (proposal_target, heads) = candidate.unzip();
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
            proposal_target,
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
            if let Some(heads) = heads {
                command.expected_proposal_head_revision_ids = heads;
            }
            let unit = &mut command.author_edit_units[0];
            if let (
                Some(block_id),
                AuthorEditPrimitive::ReplaceBlockSelection {
                    manuscript_block_id,
                    ..
                },
            ) = (&self.block_id, &mut unit.normalized_primitives[0])
            {
                manuscript_block_id.clone_from(block_id);
            }
            adjust(unit);
        })
        .await
    }

    /// Settles one save. Returns its Author Action, and the Author Undo Frontier that its answer
    /// gives to the page.
    pub(super) async fn save(
        &mut self,
        change: (u32, u32, &str),
        named: Option<u64>,
    ) -> (u64, Option<u64>) {
        let command = self.save_command(change, named).await;
        let settled = self.store.apply_author_edit(&command).await.unwrap();
        self.saved(&settled)
    }

    /// Settles one save that gives the first Block `first_line`, or takes its value away.
    async fn save_first_line(
        &mut self,
        first_line: Option<FirstLine>,
        named: Option<u64>,
    ) -> (u64, Option<u64>) {
        let command = self
            .command_of(None, "", named, |unit| {
                let primitive = &mut unit.normalized_primitives[0];
                let AuthorEditPrimitive::ReplaceBlockSelection {
                    manuscript_block_id,
                    ..
                } = primitive
                else {
                    panic!("the save must name a Block, got {primitive:?}");
                };
                *primitive = AuthorEditPrimitive::SetFirstLine {
                    manuscript_block_id: std::mem::take(manuscript_block_id),
                    first_line,
                };
            })
            .await;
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
                .and_then(|session| session.author_undo_frontier.as_ref())
                .map(|frontier| frontier.sequence),
        )
    }

    pub(super) async fn frontier(&self) -> Option<u64> {
        self.frontier_place()
            .await
            .map(|frontier| frontier.sequence)
    }

    async fn frontier_place(&self) -> Option<AuthorUndoFrontierPlace> {
        latest_open_author_action(self.admin, &self.scope)
            .await
            .unwrap()
    }

    /// The Current Chapter of the Project, and the Chapter and the Revision of the page.
    pub(super) async fn shown(&self) -> [String; 3] {
        let row = self
            .admin
            .query_one(
                "SELECT project.current_chapter_id::text, base.chapter_object_id::text,
                        base.authoritative_revision_id::text
                   FROM storyos.projects AS project
                   JOIN storyos.editor_session_base_snapshots AS base USING (project_id)
                  WHERE base.editor_session_id = $1::text::uuid",
                &[&self.editor_session_id],
            )
            .await
            .unwrap();
        [0, 1, 2].map(|column| row.get(column))
    }

    async fn undo_call(&mut self, expected: u64) -> CommandCall<UndoLatestAuthorActionInput> {
        let suffix = self.next_suffix();
        let input = UndoLatestAuthorActionInput {
            editor: Some(UndoEditor {
                editor_session_id: EditorSessionId::new(self.editor_session_id.clone()),
                expected_authoritative_revision_id: self.head.clone(),
            }),
            expected_author_undo_frontier_sequence: expected,
        };
        issued_undo(self.store, &self.scope, suffix, input).await
    }

    /// Settles one Author Undo that meets a Barrier.
    pub(super) async fn author_undo_stops(&mut self) {
        let expected = self.frontier().await.expect("an open Author Action");
        let call = self.undo_call(expected).await;
        let settled = undo(self.store, &call).await.unwrap();
        assert!(
            matches!(
                settled.outcome,
                TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::Barrier)
            ),
            "got {settled:?}"
        );
    }

    /// Settles one Author Undo of the latest open action. Returns the action that it took back.
    pub(super) async fn author_undo(&mut self) -> u64 {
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
    pub(super) async fn action(&self, sequence: u64) -> (String, Option<u64>) {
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
            chapter_id: ChapterId::new(chapter_id.to_owned()),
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

    /// Rejects the first Operation of `proposal`.
    pub(super) async fn reject(&self, proposal: &TwoOperationProposal, suffix: u16) {
        let input = RejectProposalOperationsInput {
            editor_session_id: EditorSessionId::new(self.editor_session_id.clone()),
            proposal_id: proposal.proposal_id.clone(),
            proposal_revision_id: proposal_head(self.admin, &proposal.proposal_id).await.0,
            selected_pending_operation_ids: vec![proposal.operations[0].0.clone()],
            expected_authoritative_revision_id: self.head.clone(),
            rejection_note: RejectionNote::Omitted,
        };
        let route = &REJECT_PROPOSAL_OPERATIONS;
        let call = issued(self.store, &self.scope, suffix, route, input).await;
        reject_proposal_operations(self.store, &call).await.unwrap();
    }

    /// Gives Chapter `chapter_id` a title and a place, and returns the Author Action.
    async fn update_chapter(&mut self, chapter_id: &str, title: &str, order: u64) -> u64 {
        let input = UpdateChapterInput {
            chapter_id: ChapterId::new(chapter_id.to_owned()),
            title: title.to_owned(),
            order,
            expected_tree_revision: self.tree_revision().await,
        };
        let suffix = self.next_suffix();
        let call = issued(self.store, &self.scope, suffix, &UPDATE_CHAPTER, input).await;
        update_chapter(self.store, &call).await.unwrap();
        self.frontier().await.unwrap()
    }

    /// A new Chapter after the Chapter of the page.
    async fn add_chapter(&mut self) -> String {
        let volume_id: String = self
            .admin
            .query_one(
                "SELECT parent_volume_id::text FROM storyos.manuscript_objects
                  WHERE manuscript_object_id = $1::text::uuid",
                &[&self.chapter_id],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        let (suffix, tree_revision) = (self.next_suffix(), self.tree_revision().await);
        let volume_id = VolumeId::new(volume_id);
        new_chapter(self.store, &self.scope, suffix, &volume_id, tree_revision)
            .await
            .as_ref()
            .to_owned()
    }

    pub(super) async fn create_volume(&mut self) -> u64 {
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

pub(super) fn compensation(source: u64) -> (String, Option<u64>) {
    ("compensation".to_owned(), Some(source))
}

pub(super) fn forward() -> (String, Option<u64>) {
    ("forward".to_owned(), None)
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
    let mut page = Page::at(
        &store,
        &admin,
        scope,
        [chapter_id, editor_session_id, head],
        base,
    );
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

/// The undo of a candidate edit takes the action that the frontier gives.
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
    let candidate_edit = latest_forward(&admin, &proposal.scope).await;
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

/// The actions between an edit and its undo that write no Authoritative Commit: a Rejection and a
/// Withdrawal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_does_not_take_back_an_action_with_no_commit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (case, base) in [("a Rejection", 0xf0d0), ("a Withdrawal", 0xf0e0)] {
        let (mut page, letter) = {
            let mut proposal = one_operation_proposal(&store, &admin, base).await;
            let mut page = Page::beside_candidate(&store, &admin, &proposal, base);
            let (letter, _) = page.save((0, 0, "a"), None).await;
            proposal.chapter_revision_id.clone_from(&page.head);
            let suffix = page.next_suffix();
            if case == "a Rejection" {
                page.reject(&proposal, suffix).await;
            } else {
                withdraw(&store, &admin, &proposal, suffix).await;
            }
            (page, letter)
        };
        assert_eq!(page.frontier().await, Some(letter + 1), "{case}");
        let (sequence, frontier) = page.save((0, 1, ""), Some(letter)).await;
        observed.push((case, page.action(sequence).await, frontier));
        expected.push((case, forward(), Some(sequence)));
    }
    assert_eq!(observed, expected);
}

/// The author types a letter, looks at another Chapter, and comes back. The switches are no open
/// actions, so the save takes the letter back, and the next Author Undo reaches the action before it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_takes_back_an_edit_from_before_a_switch_of_the_chapter() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, 0xf0f0).await;
    let volume = page.create_volume().await;
    let (letter, _) = page.save((0, 0, "a"), None).await;
    let chapter_a = page.chapter_id.clone();
    page.switch(&chapter_a, &chapter_b).await;
    page.switch(&chapter_b, &chapter_a).await;
    assert_eq!(page.frontier().await, Some(letter));

    let (taken_back, frontier) = page.save((0, 1, ""), Some(letter)).await;
    assert_eq!(
        (taken_back, page.action(taken_back).await, frontier),
        (letter + 3, compensation(letter), Some(volume))
    );
    assert_eq!(page.author_undo().await, volume);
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

/// Backspace at the start of a paragraph gives it a first line of its own. The undo takes the value
/// away, so the Blocks are those from before, and the next Author Undo reaches the rename.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_first_line_takes_the_edit_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, 0xddc0).await;
    let rename = page.update_chapter(&chapter_b, "Renamed", 2).await;
    let before = read_blocks(&store, &page.scope, &page.chapter_id).await;
    let (flush, _) = page.save_first_line(Some(FirstLine::Flush), None).await;
    let flushed = read_blocks(&store, &page.scope, &page.chapter_id).await;
    let (back, frontier) = page.save_first_line(None, Some(flush)).await;
    assert_eq!(
        (before[0].first_line, flushed[0].first_line),
        (None, Some(FirstLine::Flush))
    );
    assert_eq!(
        (page.action(back).await, frontier),
        (compensation(flush), Some(rename))
    );
    assert_eq!(
        read_blocks(&store, &page.scope, &page.chapter_id).await,
        before
    );
    assert_eq!(page.author_undo().await, rename);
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

/// A structure change and the undo of a letter come at the same time. When PostgreSQL ends one of
/// them, the page sends it again, so it sees the other one. The structure change is open in each
/// order.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_never_takes_back_an_action_that_came_at_the_same_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for base in [0xff10, 0xffc0, 0xffd0] {
        let (mut page, _chapter_b) = Page::open(&store, &admin, base).await;
        let (letter, _) = page.save((0, 0, "a"), None).await;
        let command = page.save_command((0, 1, ""), Some(letter)).await;
        let input = CreateVolumeInput {
            title: "Volume".to_owned(),
            expected_tree_revision: page.tree_revision().await,
        };
        let suffix = page.next_suffix();
        let call = issued(&store, &page.scope, suffix, &CREATE_VOLUME, input).await;
        let volume = async {
            for _ in 0..10 {
                if create_volume(&store, &call).await.is_ok() {
                    return;
                }
            }
            panic!("the structure change must apply");
        };
        let ((), saved) = tokio::join!(volume, settled_or_recovered(&store, &command));
        let (sequence, _) = page.saved(&saved);
        let undone = [page.author_undo().await, page.author_undo().await];
        let (action, open) = if sequence == letter + 1 {
            (compensation(letter), [letter + 2, letter - 1])
        } else {
            (forward(), [letter + 2, letter + 1])
        };
        assert_eq!((page.action(sequence).await, undone), (action, open));
    }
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

/// A save got no answer, so the page sends its stored request again, also while the first request
/// still runs (ADR 0159). The Server does the save one time, and each request has the same result.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn one_save_that_arrives_two_times_is_one_author_action() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, _chapter_b) = Page::open(&store, &admin, 0x1180).await;
    let before = page.text().await;
    let first = page.save_command((0, 0, "a"), None).await;
    let again = || {
        let mut again = first.clone();
        again.ids = AuthorCommandAdmissionIds {
            command_id: Uuid::now_v7().to_string(),
            author_command_admission_id: Uuid::now_v7().to_string(),
            receipt_id: Uuid::now_v7().to_string(),
        };
        again
    };
    let (second, later) = (again(), again());
    let (left, right) = tokio::join!(
        settled_or_recovered(&store, &first),
        settled_or_recovered(&store, &second)
    );
    let late = settled_or_recovered(&store, &later).await;
    assert_eq!(
        [&right.ids.receipt_id, &late.ids.receipt_id],
        [&left.ids.receipt_id; 2]
    );
    let (action, _) = page.saved(&left);
    assert_eq!(
        (page.frontier().await, page.text().await),
        (Some(action), format!("a{before}"))
    );
}

/// The Author Undo Frontier names the Chapter of its action, and a command of the tree has none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_frontier_names_the_chapter_of_a_save_after_a_switch() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, /*base*/ 0xdd60).await;
    let chapter_a = page.chapter_id.clone();
    let (letter, _) = page.save((0, 0, "x"), None).await;
    page.switch(&chapter_a, &chapter_b).await;
    assert_eq!(
        page.frontier_place().await,
        Some(AuthorUndoFrontierPlace {
            sequence: letter,
            chapter_id: Some(chapter_a),
        })
    );
    let volume = page.create_volume().await;
    assert_eq!(
        page.frontier_place().await,
        Some(AuthorUndoFrontierPlace {
            sequence: volume,
            chapter_id: None,
        })
    );
}

/// The Author Undo Frontier names the Chapter of a change of its text or of a candidate in it. A
/// command of the tree names none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_frontier_names_the_chapter_of_each_kind_of_action() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let place = async |scope: &ProjectScope, chapter: &str| {
        let frontier = latest_open_author_action(&admin, scope).await.unwrap();
        let named = frontier.expect("an open Author Action").chapter_id;
        named.map(|named| named == chapter)
    };
    for (kind, base) in [
        ("a candidate edit", 0xfcb0),
        ("a Withdrawal", 0xfcc0),
        ("a Rejection", 0xfcd0),
    ] {
        let proposal = one_operation_proposal(&store, &admin, base).await;
        let mut page = Page::beside_candidate(&store, &admin, &proposal, base);
        let suffix = page.next_suffix();
        match kind {
            "a candidate edit" => {
                let edit = on(
                    /*operation*/ 0, suffix, /*local_intent_sequence*/ 90,
                );
                edit_operation_candidate(&store, &admin, &proposal, edit).await;
            }
            "a Withdrawal" => {
                withdraw(&store, &admin, &proposal, suffix).await;
            }
            _ => page.reject(&proposal, suffix).await,
        }
        observed.push((kind, place(&proposal.scope, &proposal.chapter_id).await));
    }

    let base = 0xfce0;
    let (scope, input, _head) = acceptable_proposal(&store, &admin, base).await;
    let proposal_id = input.proposal_id.clone();
    let call = issued(&store, &scope, base + 9, &ACCEPT_PROPOSAL, input).await;
    accept_proposal(&store, &call).await.unwrap();
    let chapter_id: String = admin
        .query_one(
            "SELECT chapter_id::text FROM storyos.proposals WHERE proposal_id = $1::text::uuid",
            &[&proposal_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    observed.push(("an Acceptance", place(&scope, &chapter_id).await));

    let (mut page, chapter_b) = Page::open(&store, &admin, /*base*/ 0xfcf0).await;
    page.update_chapter(&chapter_b, "Renamed", /*order*/ 2)
        .await;
    observed.push(("a rename", place(&page.scope, &chapter_b).await));
    page.update_chapter(&chapter_b, "Renamed", /*order*/ 1)
        .await;
    observed.push(("a move", place(&page.scope, &chapter_b).await));
    page.delete_chapter(&chapter_b).await;
    observed.push(("a delete", place(&page.scope, &chapter_b).await));
    assert_eq!(
        observed,
        [
            ("a candidate edit", Some(true)),
            ("a Withdrawal", Some(true)),
            ("a Rejection", Some(true)),
            ("an Acceptance", Some(true)),
            ("a rename", None),
            ("a move", None),
            ("a delete", None),
        ]
    );
}

/// The author looks at a new Chapter and takes its creation back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_the_shown_new_chapter_opens_the_chapter_from_before_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, /*base*/ 0xdd80).await;
    let chapter_a = page.chapter_id.clone();
    let head_a = page.head.clone();
    page.switch(&chapter_a, &chapter_b).await;
    page.author_undo().await;
    assert_eq!(page.shown().await, [chapter_a.clone(), chapter_a, head_a]);
}

/// The author goes on from the new Chapter to another one, and the undo of the creation keeps it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_new_chapter_keeps_a_chapter_that_the_author_opened_after_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, /*base*/ 0xffe0).await;
    let chapter_a = page.chapter_id.clone();
    let chapter_c = page.add_chapter().await;
    page.switch(&chapter_a, &chapter_c).await;
    page.switch(&chapter_c, &chapter_b).await;
    page.author_undo().await;
    assert_eq!(page.shown().await[..2], [chapter_b.as_str(); 2]);
}

/// The undo of a removal opens its Chapter only in place of the Chapter that the removal opened.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_removal_keeps_a_chapter_that_the_author_opened_after_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut page, chapter_b) = Page::open(&store, &admin, /*base*/ 0xdda0).await;
    let chapter_a = page.chapter_id.clone();
    let chapter_c = page.add_chapter().await;

    page.delete_chapter(&chapter_a).await;
    assert_eq!(page.shown().await[0], chapter_b);
    page.author_undo().await;
    assert_eq!(page.shown().await[0], chapter_a);

    page.delete_chapter(&chapter_a).await;
    page.switch(&chapter_b, &chapter_c).await;
    let removal = page.author_undo().await;
    assert_eq!(page.action(removal).await, forward());
    assert_eq!(page.shown().await[..2], [chapter_c.as_str(); 2]);
    let removals: i64 = admin
        .query_one(
            "SELECT count(*) FROM storyos.chapter_removal_decisions
              WHERE chapter_id = $1::text::uuid",
            &[&chapter_a],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    assert_eq!(removals, 0);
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
