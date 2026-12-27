//! `undoLatestAuthorAction`: one Author Undo through the command sequence (ADR 0076). The
//! compensation adapter of the Forward command kind writes its Compensation records.

use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AuthorUndoFrontierPosition, ProjectCommandEnvelope, ProjectCommandError,
    UndoLatestAuthorActionInput, UndoLatestAuthorActionSettlement,
};
use storyos_core::{
    AuthorUndoFrontier, ReceiptResult, TransitionOutcome, UndoLatestAuthorAction as CoreUndo,
    UndoLatestAuthorActionUnavailable, undo_latest_author_action as classify_undo,
};

use crate::PostgresProjectReader;
use crate::accept_proposal::unavailable_rows;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    Admission, AppliedReceipt, AppliedVariant, Classification, CommandResponse, CommandSpec,
    CommandWrite, CommitCounters, EditorAdmission, LockedProject, ProfileSequences,
    ProjectActionClass, ProjectCommand, ReceiptHeads, ReceiptRefs, ReplayEffect, ZeroAuthority,
    ZeroReceipt, settle_project_command, unavailable,
};
use crate::open_author_action::{OpenAuthorAction, read_open_author_action};
use crate::undo_compensation::{ForwardCommand, UndoDisposition, UndoRequest};
use crate::undo_frontier::{ObservedFrontier, editor_session_chapter, load_observed_frontier};

mod profile;
mod replay;
pub(crate) use profile::{UndoCompensation, UndoPlan, UndoWrite};

impl PostgresProjectReader {
    /// Settles one Undo Latest Author Action.
    pub async fn undo_latest_author_action(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &UndoLatestAuthorActionInput,
    ) -> Result<UndoLatestAuthorActionSettlement, ProjectCommandError> {
        settle_project_command(
            self,
            envelope,
            &UndoLatestAuthorAction {
                input: input.clone(),
            },
        )
        .await
    }
}

/// The latest open action with the Chapter of the Editor Session, and then its evidence.
pub(crate) struct UndoReads {
    action: Option<OpenAuthorAction>,
    session_chapter: Option<String>,
    /// `None` when no action is open.
    observed: Option<ObservedFrontier>,
}

/// One Author Undo of the latest Forward Author Action.
#[derive(Clone)]
pub(crate) struct UndoLatestAuthorAction {
    pub(crate) input: UndoLatestAuthorActionInput,
}

impl ProjectCommand for UndoLatestAuthorAction {
    const SPEC: CommandSpec<ProjectCommandError> = CommandSpec {
        kind: CommandKind::UndoLatestAuthorAction,
        applied: &[
            AppliedVariant::Compensation,
            AppliedVariant::Forward(ForwardCommand::UndoReversalRequired),
        ],
        // The compensation adapters write their own Activity records.
        activity_kind: "",
        replay_effect: ReplayEffect::Query(replay::UNDO_REPLAY_EFFECT),
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = UndoCompensation;
    type Plan = UndoPlan;
    type Applied = ();
    type Settlement = UndoLatestAuthorActionSettlement;
    type Reads = UndoReads;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<UndoReads, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let (action, session_chapter) = tokio::join!(
            biased;
            read_open_author_action(client, scope),
            async {
                match &self.input.editor {
                    Some(editor) => {
                        editor_session_chapter(client, scope, &editor.editor_session_id).await
                    }
                    None => Ok(None),
                }
            },
        );
        Ok(UndoReads {
            action: action.map_err(unavailable)?,
            session_chapter: session_chapter?,
            observed: None,
        })
    }

    /// Reads the evidence of the latest open action. Its stored Admission names the Chapter of that
    /// action, so a stale Undo reads it too, but not for a command of the tree.
    async fn read_again(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        mut reads: UndoReads,
    ) -> Result<UndoReads, ProjectCommandError> {
        let Some(action) = &reads.action else {
            return Ok(reads);
        };
        let request = UndoRequest::new(envelope, &self.input);
        let refused = request.editor.is_none() && project.current_chapter_id.is_some();
        let stale = action.sequence != request.expected_author_undo_frontier_sequence;
        let of_the_tree = matches!(action.disposition(), UndoDisposition::Structure(_));
        reads.observed = Some(match refused || (stale && of_the_tree) {
            true => ObservedFrontier::Barrier {
                sequence: action.sequence,
            },
            // The box keeps the future of the command small on the stack.
            false => Box::pin(load_observed_frontier(client, &request, action)).await?,
        });
        Ok(reads)
    }

    async fn classify(
        &self,
        _client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        reads: UndoReads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let request = UndoRequest::new(envelope, &self.input);
        let observed = reads.observed;
        let revision = observed.as_ref().and_then(ObservedFrontier::revision);
        let (current_head, current_head_lineage) = revision
            .map(|revision| {
                (
                    revision.current_head_revision_id.clone(),
                    revision.head_lineage_revision_id.clone(),
                )
            })
            .unwrap_or_default();
        let outcome = classify_undo(&CoreUndo {
            expected_author_undo_frontier_sequence: request.expected_author_undo_frontier_sequence,
            current_author_undo_frontier: observed.as_ref().map(|frontier| AuthorUndoFrontier {
                sequence: frontier.sequence(),
                kind: frontier.kind(),
            }),
            expected_head_revision_id: request.expected_head().map(str::to_owned),
            project_has_current_chapter: project.current_chapter_id.is_some(),
            current_head_revision_id: current_head,
            current_head_lineage_revision_id: current_head_lineage,
        });
        let zero_rows = match &observed {
            Some(ObservedFrontier::Acceptance(loaded)) => {
                unavailable_rows(loaded, UndoRequest::new(envelope, &self.input))
            }
            _ => None,
        };
        let expected = request.expected_head();
        // With no Editor Session, the Receipt has no heads, as the Receipt of a command of the tree.
        let zero_heads = expected.map_or_else(ReceiptHeads::default, |expected| {
            let head = revision
                .map_or(expected, |revision| &revision.current_head_revision_id)
                .to_owned();
            ReceiptHeads {
                expected: vec![expected.to_owned()],
                prior: vec![head.clone()],
                resulting: vec![head],
            }
        });
        let frontier = AuthorUndoFrontierPosition {
            current_author_undo_frontier_sequence: observed
                .as_ref()
                .map(ObservedFrontier::sequence),
        };
        let admission = undo_admission(&request, observed.as_ref(), reads.session_chapter);
        let outcome = match outcome {
            TransitionOutcome::Applied(applied) => match UndoPlan::new(applied, observed)? {
                Some(plan) => TransitionOutcome::Applied(((), plan)),
                None => {
                    TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable)
                }
            },
            TransitionOutcome::NoEffect(reason) => match reason {},
            TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
            TransitionOutcome::Refused(reason) => TransitionOutcome::Refused(reason),
        };
        let heads = match &outcome {
            TransitionOutcome::Applied(((), plan)) => plan.heads(expected),
            TransitionOutcome::NoEffect(_)
            | TransitionOutcome::Conflicted(_)
            | TransitionOutcome::Refused(_) => zero_heads,
        };
        // An unavailable Undo of an Acceptance writes its child Receipt.
        let zero_rows = zero_rows.filter(|_| outcome.receipt_result() == ReceiptResult::Refused);
        Ok(Classification {
            outcome,
            admission,
            heads,
            zero_receipt: ZeroReceipt::Observed {
                fields: serde_json::Map::new(),
                refs: ReceiptRefs::default(),
                effect: frontier,
            },
            zero_rows,
        })
    }

    fn applied_receipt(
        &self,
        (): &(),
        plan: &UndoPlan,
        counters: &CommitCounters,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: plan.variant(),
            payload: serde_json::Value::Object(
                plan.receipt_payload(counters.project_activity_position),
            )
            .to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    async fn apply(
        &self,
        _client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ProfileSequences<Self>,
        plan: UndoPlan,
        (): (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        Ok(CommandWrite::new(UndoWrite {
            effect: (),
            request: UndoRequest::new(envelope, &self.input),
            plan,
        }))
    }

    fn decode(&self, _replay: &CommandReplay) -> Result<(), ReplayFault> {
        Ok(())
    }

    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        Some(self)
    }
}

impl ZeroAuthority<UndoLatestAuthorAction> for UndoLatestAuthorAction {
    fn decode_zero_authority_effect(
        &self,
        replay: &CommandReplay,
    ) -> Result<Option<AuthorUndoFrontierPosition>, ReplayFault> {
        Ok(Some(AuthorUndoFrontierPosition {
            current_author_undo_frontier_sequence: replay::frontier_as_of_receipt(replay)?,
        }))
    }
}

/// The Admission of an Author Undo: the Chapter and the expected Revision of its frontier. An Undo
/// with no Editor Session has the Admission of a command of the tree.
fn undo_admission(
    request: &UndoRequest,
    observed: Option<&ObservedFrontier>,
    session_chapter: Option<String>,
) -> Admission {
    let Some(editor) = request.editor.as_ref() else {
        return Admission::Project(ProjectActionClass::ExplicitProjectCommand);
    };
    let expected = editor.expected_authoritative_revision_id.as_str();
    let (chapter, expected_revision) = match observed {
        Some(ObservedFrontier::Acceptance(frontier)) => {
            (Some(frontier.revision.chapter_id.as_str()), Some(expected))
        }
        Some(ObservedFrontier::Prose(frontier)) => (
            Some(frontier.chapter_id.as_str()),
            Some(frontier.resulting_revision_id.as_str()),
        ),
        Some(ObservedFrontier::Proposal(frontier)) => {
            (Some(frontier.chapter_id.as_str()), Some(expected))
        }
        Some(ObservedFrontier::AuthorWithdrawal(frontier)) => {
            (Some(frontier.chapter_id.as_str()), Some(expected))
        }
        Some(ObservedFrontier::Rejection(frontier)) => {
            (Some(frontier.chapter_id.as_str()), Some(expected))
        }
        Some(ObservedFrontier::Structure(_) | ObservedFrontier::Barrier { .. }) | None => {
            match session_chapter.as_deref() {
                Some(chapter) if !expected.is_empty() => (Some(chapter), Some(expected)),
                Some(_) | None => (None, None),
            }
        }
    };
    Admission::ExplicitEditorCommand(EditorAdmission {
        editor_session_id: editor.editor_session_id.as_ref().to_owned(),
        chapter_object_id: chapter.map(str::to_owned),
        expected_authoritative_revision_id: expected_revision.map(str::to_owned),
        target_refs: Vec::new(),
    })
}
