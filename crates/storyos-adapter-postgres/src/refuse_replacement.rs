//! `refuseReplacement`: the author does not want the replacement that the assistant suggests (ADR
//! 0170). It is one Author Action, and its Author Undo opens the suggestion again.

use std::convert::Infallible;

use storyos_application::{
    ProjectCommandEnvelope, ProjectCommandError, RefuseReplacementInput,
    RefuseReplacementSettlement, UndoRecords,
};
use storyos_contracts::CommandKind;
use storyos_core::{AuthorUndoFrontierKind, TransitionOutcome, refuse_replacement};

use crate::PostgresProjectReader;
use crate::author_edit_proposal::{decode_proposal_compensation, settle_proposal_compensation};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionOnly, ActionSequence, AppliedReceipt, AppliedVariant, Classification, CommandResponse,
    CommandSpec, CommandWrite, CommitCounters, LockedProject, ProjectCommand, ReceiptRefs,
    ReplayEffect, settle_project_command, unavailable,
};
use crate::replacement_card::{StoredSuggestion, read_suggestion};
use crate::statement_cache::Client;
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, ForwardCommand, UndoRequest,
};

impl PostgresProjectReader {
    /// Settles the refusal of one replacement suggestion.
    pub async fn refuse_replacement(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &RefuseReplacementInput,
    ) -> Result<RefuseReplacementSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for RefuseReplacementInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::RefuseReplacement,
        applied: &[AppliedVariant::Forward(ForwardCommand::RefuseReplacement)],
        // The ActionOnly profile writes no Activity record.
        activity_kind: "",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = ActionOnly;
    type Plan = ();
    type Applied = ();
    type Settlement = RefuseReplacementSettlement;
    type Reads = Option<StoredSuggestion>;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, ProjectCommandError> {
        read_suggestion(client, &envelope.project_scope, &self.tool_call_id)
            .await
            .map_err(unavailable)
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        stored: Option<StoredSuggestion>,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let stored = stored.ok_or(ProjectCommandError::MissingProject)?;
        let outcome: TransitionOutcome<_, Infallible, Infallible, _> =
            refuse_replacement(stored.decided()).map_applied(|()| ((), ()));
        Ok(Classification::project_command(outcome))
    }

    fn applied_receipt(
        &self,
        _applied: &(),
        _plan: &(),
        _counters: &CommitCounters,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: serde_json::json!({ "tool_call_id": self.tool_call_id }).to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequence: &ActionSequence,
        (): (),
        (): (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        Ok(CommandWrite::new(()))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<(), ReplayFault> {
        replay.require_receipt_text("tool_call_id", &self.tool_call_id)
    }
}

/// The Undo of a refusal. The state of the suggestion comes from its open actions, so the Compensation
/// writes only its Author Action.
pub(crate) struct RefusalCompensation;

pub(crate) struct ObservedRefusal {
    pub(crate) sequence: u64,
}

impl CompensationAdapter for RefusalCompensation {
    type Forward = ();
    type Evidence = ObservedRefusal;
    type Sequences = CompensationAction;

    async fn load(
        _client: &Client,
        _command: &UndoRequest,
        (): (),
        sequence: u64,
    ) -> Result<Option<ObservedRefusal>, ProjectCommandError> {
        Ok(Some(ObservedRefusal { sequence }))
    }

    fn frontier_kind(_evidence: &ObservedRefusal) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleStructureTransition
    }

    fn allocate(counters: &mut CommitCounters) -> CompensationAction {
        CompensationAction::new(counters)
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        _evidence: &ObservedRefusal,
        mut sequences: CompensationAction,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        // The empty payload keeps no Activity position, so an exact retry gives 0.
        sequences.project_activity_position = 0;
        settle_proposal_compensation(client, command, sequences, source_sequence, None).await
    }

    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        decode_proposal_compensation(replay, None)
    }
}
