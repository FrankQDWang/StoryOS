//! The shared test support from `open_blocks_tests.rs`.

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_read_chapter::{project, read_head, write_blocks};
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle};
use crate::shared_tests::chapter_list_context::{admitted, head, select};
use crate::shared_tests::command_sequence_acceptance::ACCEPT_PROPOSAL;
use crate::shared_tests::command_sequence_proposal_decision::REJECT_PROPOSAL_OPERATIONS;
use crate::shared_tests::command_sequence_support::issued;
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_application::{
    AcceptProposalInput, ConversationSelection, EditorSessionId, ProjectScope,
    RejectProposalOperationsInput, RejectionNote,
};
use storyos_core::{
    AuthorEditPrimitive, AuthorEditUnit, ProposalSelectionIntent, SelectionSnapshot,
    UTF16_COORDINATE_PROFILE,
};

/// The Project of `lead`: Chapter A with two Blocks and Fog with two Blocks. The Editor Session
/// selects Chapter A again after it wrote Fog.
pub(crate) struct Fixture {
    pub(crate) scope: ProjectScope,
    pub(crate) chapter_a: String,
    pub(crate) fog: String,
    pub(crate) session: String,
}

impl Fixture {
    pub(crate) async fn new(
        store: &PostgresProjectReader,
        admin: &Client,
        lead: &str,
        suffix: u16,
    ) -> Self {
        Self::with(store, admin, lead, suffix, &["Rain.", "Wind."]).await
    }

    /// The Project with the Blocks `sentences` in Chapter A.
    pub(crate) async fn with(
        store: &PostgresProjectReader,
        admin: &Client,
        lead: &str,
        suffix: u16,
        sentences: &[&str],
    ) -> Self {
        let (scope, chapter_a, fog, session) = project(store, admin, lead, suffix, sentences).await;
        let fixture = Self {
            scope,
            chapter_a,
            fog,
            session,
        };
        let (a, fog) = (&fixture.chapter_a, &fixture.fog);
        fixture.open(store, admin, suffix + 3, (a, fog)).await;
        let edit_suffix = format!("{:04x}", suffix + 4);
        let edit = (fixture.session.as_str(), 2, edit_suffix.as_str());
        let sentences = ["Fog came.", "Fog left."];
        let write = write_blocks(store, admin, &fixture.scope, edit, fog, &sentences).await;
        store.apply_author_edit(&write).await.unwrap();
        fixture.open(store, admin, suffix + 5, (fog, a)).await;
        fixture
    }

    /// The author leaves the open Chapter `from` and opens the Chapter `to`.
    pub(crate) async fn open(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        suffix: u16,
        (from, to): (&str, &str),
    ) {
        let writer = EditorSessionId::new(self.session.as_str());
        let call = select(store, admin, &self.scope, (&writer, suffix), to, from).await;
        (store.set_current_chapter(&call.envelope, &call.input))
            .await
            .unwrap();
    }

    /// The Block IDs of the head of `chapter_id`.
    pub(crate) async fn blocks(&self, admin: &Client, chapter_id: &str) -> Vec<String> {
        read_head(admin, chapter_id).await.block_ids
    }

    pub(crate) async fn run(
        &self,
        store: &PostgresProjectReader,
        prefix: &str,
        message: &str,
    ) -> String {
        let new = ConversationSelection::New;
        admitted(store, &self.scope, &self.chapter_a, prefix, message, new).await
    }

    /// The Author Edit of the head of `chapter_id`, which is the Current Chapter of the Project, with
    /// one unit of `primitives`. Its selection is the range of a first replacement, or the start.
    /// `sequence` is the local intent sequence of the Editor Session, from 3.
    pub(crate) async fn edit(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        (sequence, suffix): (u64, u16),
        chapter_id: &str,
        primitives: Vec<AuthorEditPrimitive>,
    ) -> AuthorAction {
        let (from, to) = match primitives.first() {
            Some(AuthorEditPrimitive::ReplaceBlockSelection { from, to, .. }) => (*from, *to),
            _ => (0, 0),
        };
        let edit = NamedEdit {
            editor_session_id: &self.session,
            chapter_id,
            expected_revision_id: &head(admin, chapter_id).await.0,
            suffix: &format!("{suffix:04x}"),
            local_intent_sequence: sequence,
            text: "",
            proposal_target: None,
        };
        let command = adjusted_edit_command(store, &self.scope, edit, |command| {
            command.author_edit_units = vec![AuthorEditUnit {
                normalized_primitives: primitives,
                selection_snapshot: SelectionSnapshot {
                    coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
                    from,
                    to,
                },
            }];
        })
        .await;
        AuthorAction::Edit(Box::new(command))
    }

    /// The author accepts or rejects the one suggestion of the Run `run_id` at the head of Chapter A.
    pub(crate) async fn decision(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        run_id: &str,
        intent: ProposalSelectionIntent,
        suffix: u16,
    ) -> AuthorAction {
        let row = admin
            .query_one(
                "SELECT proposal.proposal_id::text, head.current_revision_id::text,
                        receipt.validation_receipt_id::text, operation.operation_id::text
                   FROM storyos.proposals AS proposal
                   JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
                   JOIN storyos.validation_receipts AS receipt
                     ON receipt.proposal_revision_id = head.current_revision_id
                   JOIN storyos.proposal_operations AS operation
                     ON operation.proposal_id = proposal.proposal_id
                  WHERE proposal.source_run_id = $1::text::uuid",
                &[&run_id],
            )
            .await
            .unwrap();
        let editor_session_id = EditorSessionId::new(self.session.as_str());
        let (proposal_id, proposal_revision_id) = (row.get(/*idx*/ 0), row.get(/*idx*/ 1));
        let operations = vec![row.get(/*idx*/ 3)];
        let head = read_head(admin, &self.chapter_a).await.revision_id;
        match intent {
            ProposalSelectionIntent::Accept => {
                let input = AcceptProposalInput {
                    editor_session_id,
                    proposal_id,
                    proposal_revision_id,
                    validation_receipt_id: row.get(/*idx*/ 2),
                    selected_operation_ids: operations,
                    expected_authoritative_revision_id: head,
                };
                let call = issued(store, &self.scope, suffix, &ACCEPT_PROPOSAL, input).await;
                AuthorAction::Accept(Box::new(call))
            }
            ProposalSelectionIntent::Reject => {
                let input = RejectProposalOperationsInput {
                    editor_session_id,
                    proposal_id,
                    proposal_revision_id,
                    selected_pending_operation_ids: operations,
                    expected_authoritative_revision_id: head,
                    rejection_note: RejectionNote::Omitted,
                };
                let call = issued(
                    store,
                    &self.scope,
                    suffix,
                    &REJECT_PROPOSAL_OPERATIONS,
                    input,
                );
                AuthorAction::Reject(Box::new(call.await))
            }
        }
    }

    /// The author acts now, with no Run at work.
    pub(crate) async fn act(&self, store: &PostgresProjectReader, action: AuthorAction) {
        let now = Moment::BeforeRequest(1);
        AuthorAt::new(store, now, action).act().await;
    }

    /// Completes the Run `run_id`, and the author acts during its request `request`.
    pub(crate) async fn complete_during(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        run_id: &str,
        request: usize,
        action: AuthorAction,
    ) {
        let author = AuthorAt::new(store, Moment::DuringRequest(request), action);
        settle(store, admin, &self.scope, run_id, &author)
            .await
            .unwrap();
    }

    /// Completes the Run `run_id`. During its request `request`, the Run `other` of another
    /// Conversation completes and opens its suggestions.
    pub(crate) async fn complete_with(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        run_id: &str,
        request: usize,
        other: &str,
    ) {
        let action = AuthorAction::CompleteRun {
            scope: self.scope.clone(),
            run_id: other.to_owned(),
        };
        self.complete_during(store, admin, run_id, request, action)
            .await;
    }
}

/// The Chapter, the base revision, and the Block of each Operation of each Proposal of the Run,
/// in Chapter order and then Block order.
pub(crate) async fn opened_operations(admin: &Client, run_id: &str) -> Vec<Value> {
    admin
        .query(
            "SELECT jsonb_build_array(proposal.chapter_id, revision.base_authoritative_revision_id,
                                      operation.manuscript_block_id)::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_revisions AS revision USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_operations AS operation USING (owner_user_id, project_id, proposal_id)
              WHERE proposal.source_run_id = $1::text::uuid
              ORDER BY proposal.chapter_id, operation.operation_id",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect()
}

pub(crate) fn refused(position: u64, label: &str, reason: &str) -> Value {
    let text = match label {
        "unread_block" => format!(
            "The Host refused this call because {reason}, so no Proposal opened. Read that \
             Chapter with read_chapter first, and then name its blocks."
        ),
        _ => format!("The Host refused this call because {reason}, so no Proposal opened."),
    };
    json!([position, "refused", label, text])
}

/// The refusal of a call whose paragraphs changed after the model read them. `named` has each one as
/// `Chapter <number>, block <number>`.
pub(crate) fn changed(position: u64, label: &str, named: &str) -> Value {
    let reason = match label {
        "stale_candidate" => "the open suggestion changed after this request read it",
        _ => "it names a paragraph whose text changed after you read it in this conversation",
    };
    json!([
        position,
        "refused",
        label,
        format!(
            "The Host refused this call because {reason}, so no Proposal opened. Read these blocks \
             again with read_chapter: {named}. Then make this call again with all its changes, \
             and write the changes of these blocks on their current text."
        )
    ])
}

/// The author replaces the range of `block` with `text`.
pub(crate) fn replace(block: &str, (from, to): (u32, u32), text: &str) -> AuthorEditPrimitive {
    AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: block.to_owned(),
        from,
        to,
        text: text.to_owned(),
    }
}
