//! The zero-authority rows of a project command (ADR 0076).

use std::future::Future;

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandEnvelope, ProjectCommandError};

use super::{
    ActivitySequences, Conflict, LockedProject, NoEffect, ProjectCommand, ReceiptRefs, Refusal,
    ZeroEffect, unavailable,
};
use crate::command_replay::{CommandReplay, ReplayFault};

/// The Activity rows and the stored effect of the zero-authority outcomes of the command `C`.
///
/// Only a command that writes such rows implements it, and its `ProjectCommand::zero_authority`
/// returns the implementation. The sequence calls it after the Domain Receipt of a
/// zero-authority outcome, and on an exact retry of that outcome.
pub(crate) trait ZeroAuthority<C: ProjectCommand + ?Sized> {
    /// Whether this zero-authority outcome writes effect rows with one Activity record, at a position
    /// that the sequence allocates (ADR 0076). A `Classification` gives rows with no Activity.
    fn writes_activity(&self, _outcome: &ZeroOutcome<'_, C>) -> bool {
        false
    }

    /// Writes the effect rows of a zero-authority outcome that `writes_activity`, at its
    /// allocated Activity position.
    fn write_zero_authority_activity(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _activity: &ActivitySequences,
    ) -> impl Future<Output = Result<ZeroAuthorityWrite<ZeroEffect<C>>, ProjectCommandError>> + Send
    {
        async { Err(unavailable("the command writes no zero-authority Activity")) }
    }

    /// Decodes the effect of a zero-authority outcome from the stored effect rows.
    fn decode_zero_authority_effect(
        &self,
        _replay: &CommandReplay,
    ) -> Result<Option<ZeroEffect<C>>, ReplayFault> {
        Ok(None)
    }
}

/// The zero-authority side of a command that writes no zero-authority rows. It has no value.
pub(crate) enum NoZeroAuthority {}

impl<C: ProjectCommand + ?Sized> ZeroAuthority<C> for NoZeroAuthority {}

/// The Domain Receipt payload and references of a zero-authority outcome.
pub(crate) enum ZeroReceipt<Z> {
    /// The payload `{"reason": code}` and no references.
    Reason,
    /// The payload fields that the command observed, which the sequence completes with `reason`.
    ///
    /// The settlement returns `effect`, unless the outcome writes an Activity, which gives it.
    Observed {
        fields: serde_json::Map<String, serde_json::Value>,
        refs: ReceiptRefs,
        effect: Z,
    },
}

/// A zero-authority outcome, which a command can settle with effect rows (ADR 0076).
pub(crate) enum ZeroOutcome<'a, C: ProjectCommand + ?Sized> {
    NoEffect(&'a NoEffect<C>),
    Conflicted(&'a Conflict<C>),
    Refused(&'a Refusal<C>),
}

/// The effect and the whole Activity payload of a zero-authority outcome that writes effect rows.
pub(crate) struct ZeroAuthorityWrite<Z> {
    pub(crate) effect: Z,
    /// The complete payload, including its `kind`. The event kind is the command Activity kind.
    pub(crate) activity: serde_json::Value,
}
