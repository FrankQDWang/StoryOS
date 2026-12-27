//! The declared surface of a project command: the facts and the steps that the sequence reads
//! from each command.

use std::future::Future;
use std::pin::Pin;

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandEnvelope, ProjectCommandError, ProjectCommandSettlement};
use storyos_core::TransitionOutcome;

use super::{
    Admission, AppliedVariant, CommandError, CommandResponse, CommitCounters, LockedProject,
    NoZeroAuthority, ProjectActionClass, ReceiptHeads, ReceiptRefs, ReplayEffect, SelectsRecords,
    SettlementProfile, SettlementShape, ZeroAuthority, ZeroReceipt,
};
use crate::command_replay::{CommandReplay, ReplayFault};

/// The declared facts of one command that the sequence reads. `E` is the settlement
/// error of the command.
pub(crate) struct CommandSpec<E = ProjectCommandError> {
    pub(crate) kind: storyos_contracts::CommandKind,
    /// The closed set of applied variants. A command of one variant names only it.
    pub(crate) applied: &'static [AppliedVariant],
    pub(crate) activity_kind: &'static str,
    pub(crate) replay_effect: ReplayEffect,
    pub(crate) response: CommandResponse,
    /// The refusal of a serialization failure, a unique violation, or a deadlock of the first-use
    /// transaction, including its commit. `None` keeps such a failure a store fault.
    pub(crate) contention_refusal: Option<fn() -> E>,
    /// The Domain Receipt payload of an applied outcome that the default `applied_receipt` gives.
    pub(crate) receipt_payload: &'static str,
}

/// The parameters of the settlement type of one command.
pub(crate) type Effect<C> = <<C as ProjectCommand>::Settlement as SettlementShape>::Effect;
pub(crate) type NoEffect<C> = <<C as ProjectCommand>::Settlement as SettlementShape>::NoEffect;
pub(crate) type Conflict<C> = <<C as ProjectCommand>::Settlement as SettlementShape>::Conflict;
pub(crate) type Refusal<C> = <<C as ProjectCommand>::Settlement as SettlementShape>::Refusal;
pub(crate) type ZeroEffect<C> = <<C as ProjectCommand>::Settlement as SettlementShape>::ZeroEffect;

/// A Core Transition Outcome whose applied value carries the locked facts that `apply` reuses.
pub(crate) type Classified<C> = TransitionOutcome<
    (<C as ProjectCommand>::Applied, <C as ProjectCommand>::Plan),
    NoEffect<C>,
    Conflict<C>,
    Refusal<C>,
>;

/// The Core Transition Outcome of one command and the facts that the sequence records with it.
pub(crate) struct Classification<C: ProjectCommand + ?Sized> {
    pub(crate) outcome: Classified<C>,
    pub(crate) admission: Admission,
    pub(crate) heads: ReceiptHeads,
    pub(crate) zero_receipt: ZeroReceipt<ZeroEffect<C>>,
    /// The rows that a zero-authority outcome writes after its Receipt, with no Activity record.
    pub(crate) zero_rows: Option<ZeroRowsWrite>,
}

impl<C: ProjectCommand + ?Sized> Classification<C> {
    /// An explicit project command whose Receipt has empty head arrays.
    pub(crate) fn project_command(outcome: Classified<C>) -> Self {
        Self {
            outcome,
            admission: Admission::Project(ProjectActionClass::ExplicitProjectCommand),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
            zero_rows: None,
        }
    }
}

/// The scope sequences that one command's settlement profile allocates.
pub(crate) type ProfileSequences<C> =
    <<C as ProjectCommand>::Profile as SettlementProfile>::Sequences;

/// The applied writes that one command returns for its settlement profile.
pub(crate) type ProfileWrite<C> =
    <<C as ProjectCommand>::Profile as SettlementProfile>::Write<Effect<C>>;

/// The applied value that one command's settlement profile returns after its authority records.
pub(crate) type ProfileApplied<C> =
    <<C as ProjectCommand>::Profile as SettlementProfile>::Applied<Effect<C>>;

/// The Domain Receipt variant, payload, and references of one applied outcome.
pub(crate) struct AppliedReceipt {
    pub(crate) variant: AppliedVariant,
    pub(crate) payload: String,
    pub(crate) refs: ReceiptRefs,
}

/// The writes of the effect rows of a command. The sequence sends them before the profile records.
pub(crate) type RowsWrite<'c, C> = Box<
    dyn for<'a> FnOnce(&'a C, &'a Client, &'a ProjectCommandEnvelope) -> AuthorityWrite<'a>
        + Send
        + 'c,
>;

/// The writes of the effect rows of a zero-authority outcome. They own their input, because an Author
/// Edit borrows its command.
pub(crate) type ZeroRowsWrite =
    Box<dyn for<'a> FnOnce(&'a Client, &'a ProjectCommandEnvelope) -> AuthorityWrite<'a> + Send>;

/// The future of a write of effect rows.
pub(crate) type AuthorityWrite<'c> =
    Pin<Box<dyn Future<Output = Result<(), ProjectCommandError>> + Send + 'c>>;

/// A write of the effect rows that refer to the authority records of the profile. The sequence
/// runs it after the profile writes those records.
pub(crate) type AfterAuthority<'c, C> = Box<
    dyn for<'a> FnOnce(
            &'a C,
            &'a Client,
            &'a ProjectCommandEnvelope,
            &'a ProfileApplied<C>,
        ) -> AuthorityWrite<'a>
        + Send
        + 'c,
>;

/// The applied writes that one command returns.
pub(crate) struct CommandWrite<'c, C: ProjectCommand + ?Sized> {
    /// The writes of a command that settles `IN_ONE_GROUP`. A command that does not writes its rows
    /// in `apply`.
    pub(crate) rows: Option<RowsWrite<'c, C>>,
    /// The writes that the settlement profile records.
    pub(crate) profile: ProfileWrite<C>,
    pub(crate) after_authority: Option<AfterAuthority<'c, C>>,
}

impl<'c, C: ProjectCommand + ?Sized> CommandWrite<'c, C> {
    /// The applied writes of a command that has no other rows, or that wrote them in `apply`.
    pub(crate) fn new(profile: ProfileWrite<C>) -> Self {
        Self {
            rows: None,
            profile,
            after_authority: None,
        }
    }

    /// The applied writes of a command that sends `rows` before the profile records.
    pub(crate) fn with_rows(
        profile: ProfileWrite<C>,
        rows: impl for<'a> FnOnce(&'a C, &'a Client, &'a ProjectCommandEnvelope) -> AuthorityWrite<'a>
        + Send
        + 'c,
    ) -> Self {
        Self {
            rows: Some(Box::new(rows)),
            ..Self::new(profile)
        }
    }

    /// The applied writes of a command that runs `write` after the profile records.
    pub(crate) fn after_authority(
        profile: ProfileWrite<C>,
        write: impl for<'a> FnOnce(
            &'a C,
            &'a Client,
            &'a ProjectCommandEnvelope,
            &'a ProfileApplied<C>,
        ) -> AuthorityWrite<'a>
        + Send
        + 'c,
    ) -> Self {
        Self {
            after_authority: Some(Box::new(write)),
            ..Self::new(profile)
        }
    }
}

/// One project command: its declared profile, its settlement type, its locked facts, its own
/// effect rows, and its applied effect decoder.
///
/// Implementations never run transaction control (ADR 0031) and never write the Admission,
/// Receipt, settlement link, authority, or idempotency rows. `settle_project_command` writes
/// those rows in one fixed order.
pub(crate) trait ProjectCommand: Sync {
    const SPEC: CommandSpec<Self::Error>;
    /// The settlement error. A command that refuses before its Admission declares
    /// `RefusableCommandError` with its refusal type. The other commands declare
    /// `ProjectCommandError`.
    type Error: CommandError;
    type Profile: SettlementProfile;
    type Plan: Send + SelectsRecords<Self::Profile>;
    type Applied: Send;
    /// The settlement type that the application crate declares for the command.
    type Settlement: SettlementShape;
    /// The facts that `read` gives to `classify`.
    type Reads: Send;
    /// The command settles in three round trips: its reads go with the claim of its key, its writes
    /// go in one group, and the `COMMIT` goes alone. `apply` then sends no statement, and no write
    /// waits for the answer of another one: a `CommandResponse::Project` is the last statement of the
    /// group, and it reads the Project after the writes before it. An Author Undo has a fourth trip,
    /// for the evidence that `classify` reads. A save of a candidate has a second group of reads
    /// (ADR 0163), and its response is no Project. The creation of a Run sends its rows in `apply`,
    /// so its Activity is a fourth trip: no row of a Run changes the Project of the response.
    const IN_ONE_GROUP: bool = false;

    /// Reads the facts that need no earlier answer, under their locks, with the claim of the key.
    /// The sequence does not use the result when the key has an effect or is closed.
    fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> impl Future<Output = Result<Self::Reads, Self::Error>> + Send;

    /// Classifies the facts through Core. A command that is not `IN_ONE_GROUP` also reads and locks
    /// facts here, and an Author Undo reads the evidence of its action. A refusal before Admission
    /// rolls back the transaction.
    fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        reads: Self::Reads,
    ) -> impl Future<Output = Result<Classification<Self>, Self::Error>> + Send;

    /// The error of an Admission insert that inserts no row.
    fn missing_admission() -> Self::Error {
        ProjectCommandError::InvalidChallenge.into()
    }

    /// The Domain Receipt of an applied outcome. The default gives the first applied variant, the
    /// constant payload of the `CommandSpec`, and no references. `counters` has the last used numbers
    /// before the command.
    fn applied_receipt(
        &self,
        _applied: &Self::Applied,
        _plan: &Self::Plan,
        _counters: &CommitCounters,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: Self::SPEC.receipt_payload.to_owned(),
            refs: ReceiptRefs::default(),
        }
    }

    /// Gives the writes of an applied outcome after its profile sequences are allocated. A command
    /// that is not `IN_ONE_GROUP` writes its effect rows here.
    fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        sequences: &ProfileSequences<Self>,
        plan: Self::Plan,
        applied: Self::Applied,
    ) -> impl Future<Output = Result<CommandWrite<'_, Self>, ProjectCommandError>> + Send;

    /// Checks the stored facts that bind the acknowledgement to this request. The sequence runs
    /// it before every other replay check, so a binding conflict comes before damaged evidence.
    fn check_replay_binding(&self, _replay: &CommandReplay) -> Result<(), ReplayFault> {
        Ok(())
    }

    /// Decodes the applied effect from the stored acknowledgement evidence.
    fn decode(&self, replay: &CommandReplay) -> Result<Effect<Self>, ReplayFault>;

    /// The zero-authority side of a command that returns an effect or writes an Activity record there.
    /// The default has none.
    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        None::<&NoZeroAuthority>
    }
}

pub(crate) type SettledCommand<C> = ProjectCommandSettlement<
    ProfileApplied<C>,
    NoEffect<C>,
    Conflict<C>,
    Refusal<C>,
    <<C as ProjectCommand>::Settlement as SettlementShape>::Response,
    ZeroEffect<C>,
>;
