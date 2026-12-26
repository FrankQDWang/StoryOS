//! `undoLatestAuthorAction`: one Author Undo through the command sequence (ADR 0076). The
//! compensation adapter of the Forward command kind writes its Compensation records.

use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AuthorUndoFrontierPosition, ProjectCommandEnvelope, ProjectCommandError,
    UndoLatestAuthorActionInput, UndoLatestAuthorActionSettlement,
};
use storyos_core::{
    AuthorUndoFrontier, TransitionOutcome, UndoLatestAuthorAction as CoreUndo,
    UndoLatestAuthorActionUnavailable, undo_latest_author_action as classify_undo,
};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    Admission, AppliedReceipt, AppliedVariant, Classification, CommandResponse, CommandSpec,
    CommandWrite, EditorAdmission, LockedProject, ProfileSequences, ProjectActionClass,
    ProjectCommand, ReceiptHeads, ReceiptRefs, ReplayEffect, ZeroAuthority, ZeroAuthorityRows,
    ZeroOutcome, ZeroReceipt, settle_project_command, unavailable,
};
use crate::undo_compensation::{ForwardCommand, UndoRequest};
use crate::undo_frontier::{ObservedFrontier, head_lineage_revision, load_observed_frontier};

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
    type Reads = ();

    async fn read(&self, _: &Client, _: &ProjectCommandEnvelope) -> Result<(), Self::Error> {
        Ok(())
    }

    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        (): (),
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let request = UndoRequest::new(envelope, &self.input);
        let observed = load_observed_frontier(client, &request).await?;
        let current_head = observed
            .as_ref()
            .and_then(ObservedFrontier::prose_head)
            .unwrap_or_default()
            .to_owned();
        let current_head_lineage = match observed.as_ref().and_then(ObservedFrontier::revision_head)
        {
            Some((chapter_id, head)) => {
                head_lineage_revision(client, &request, chapter_id, head).await?
            }
            None => current_head.clone(),
        };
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
        let admission = undo_admission(client, &request, observed.as_ref()).await?;
        let expected = request.expected_head();
        // With no Editor Session, the Receipt has no heads, as the Receipt of a command of the tree.
        let zero_heads = expected.map_or_else(ReceiptHeads::default, |expected| {
            let head = observed
                .as_ref()
                .and_then(ObservedFrontier::prose_head)
                .unwrap_or(expected)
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
        let outcome = match outcome {
            TransitionOutcome::Applied(applied) => {
                match UndoPlan::new(client, &request, applied, observed).await? {
                    Some(plan) => TransitionOutcome::Applied(((), plan)),
                    None => TransitionOutcome::Refused(
                        UndoLatestAuthorActionUnavailable::SourceUnavailable,
                    ),
                }
            }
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
        Ok(Classification {
            outcome,
            admission,
            heads,
            zero_receipt: ZeroReceipt::Observed {
                fields: serde_json::Map::new(),
                refs: ReceiptRefs::default(),
                effect: frontier,
            },
        })
    }

    fn applied_receipt(&self, (): &(), plan: &UndoPlan) -> AppliedReceipt {
        AppliedReceipt {
            variant: plan.variant(),
            payload: serde_json::Value::Object(plan.receipt_payload()).to_string(),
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
        Ok(CommandWrite {
            rows: None,
            profile: UndoWrite {
                effect: (),
                request: UndoRequest::new(envelope, &self.input),
                plan,
            },
            after_authority: None,
        })
    }

    fn decode(&self, _replay: &CommandReplay) -> Result<(), ReplayFault> {
        Ok(())
    }

    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        Some(self)
    }
}

impl ZeroAuthority<UndoLatestAuthorAction> for UndoLatestAuthorAction {
    fn zero_authority_rows(&self, outcome: &ZeroOutcome<'_, Self>) -> ZeroAuthorityRows {
        match outcome {
            ZeroOutcome::Refused(_) => ZeroAuthorityRows::Effect,
            ZeroOutcome::NoEffect(_) | ZeroOutcome::Conflicted(_) => ZeroAuthorityRows::None,
        }
    }

    /// An unavailable Undo of an Acceptance writes its child Receipt. The frontier is the one
    /// that classification observed, because the transaction holds the Project lock.
    async fn write_zero_authority_effect(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        outcome: &ZeroOutcome<'_, Self>,
    ) -> Result<AuthorUndoFrontierPosition, ProjectCommandError> {
        let request = UndoRequest::new(envelope, &self.input);
        let observed = load_observed_frontier(client, &request).await?;
        // A request that must have an Editor Session says nothing about the Acceptance.
        let judged = !matches!(
            outcome,
            ZeroOutcome::Refused(UndoLatestAuthorActionUnavailable::EditorSessionRequired)
        );
        if judged && let Some(ObservedFrontier::Acceptance(loaded)) = &observed {
            crate::accept_proposal::record_unavailable(client, &request, loaded).await?;
        }
        Ok(AuthorUndoFrontierPosition {
            current_author_undo_frontier_sequence: observed
                .as_ref()
                .map(ObservedFrontier::sequence),
        })
    }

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
async fn undo_admission(
    client: &Client,
    request: &UndoRequest,
    observed: Option<&ObservedFrontier>,
) -> Result<Admission, ProjectCommandError> {
    let Some(editor) = request.editor.as_ref() else {
        return Ok(Admission::Project(
            ProjectActionClass::ExplicitProjectCommand,
        ));
    };
    let expected = editor.expected_authoritative_revision_id.as_str();
    let session_chapter;
    let (chapter, expected_revision) = match observed {
        Some(ObservedFrontier::Acceptance(frontier)) => {
            (Some(frontier.chapter_id.as_str()), Some(expected))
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
            session_chapter = crate::undo_frontier::editor_session_chapter(
                client,
                &request.project_scope,
                &editor.editor_session_id,
            )
            .await?;
            match session_chapter.as_deref() {
                Some(chapter) if !expected.is_empty() => (Some(chapter), Some(expected)),
                Some(_) | None => (None, None),
            }
        }
    };
    Ok(Admission::ExplicitEditorCommand(EditorAdmission {
        editor_session_id: editor.editor_session_id.as_ref().to_owned(),
        chapter_object_id: chapter.map(str::to_owned),
        expected_authoritative_revision_id: expected_revision.map(str::to_owned),
        target_refs: Vec::new(),
    }))
}

pub(crate) fn undo_database_error(error: tokio_postgres::Error) -> ProjectCommandError {
    unavailable(error)
}
