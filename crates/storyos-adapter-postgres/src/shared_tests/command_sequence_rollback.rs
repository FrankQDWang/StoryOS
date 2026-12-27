//! The shared test support from `command_sequence_tests/rollback_tests.rs`.

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::tests::{Effect, RowsWrite};
use crate::command_sequence::{
    ActivitySequences, AppliedReceipt, Classification, CommandSpec, CommandWrite, CommitCounters,
    LockedProject, ProfileSequences, ProjectCommand, ZeroAuthority, ZeroAuthorityWrite, ZeroEffect,
    ZeroOutcome, ZeroRowsWrite, settle_project_command, unavailable,
};
use crate::shared_tests::command_sequence_support::{CommandCall, SequenceError, settlement_rows};
use crate::statement_cache::Client;
use std::fmt::Debug;
use storyos_application::{ProjectCommandEnvelope, ProjectCommandError};
use storyos_core::ReceiptResult;

#[derive(Clone, Copy, Debug)]
pub(crate) enum FailurePoint {
    Classify,
    Apply,
    AfterAuthority,
    /// A serialization failure of the store after the classify step.
    ContendedClassify,
}

/// The failure that `Failing` injects, identified by its step.
#[derive(Debug)]
pub(crate) struct Injected(&'static str);

impl std::fmt::Display for Injected {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "injected {} failure", self.0)
    }
}

impl std::error::Error for Injected {}

/// A project command that fails after one step has written its rows.
pub(crate) struct Failing<C> {
    pub(crate) command: C,
    pub(crate) at: FailurePoint,
}

impl<C: ProjectCommand> Failing<C> {
    async fn after_classify(
        &self,
        client: &Client,
        classified: Classification<C>,
    ) -> Result<Classification<Self>, C::Error> {
        match self.at {
            FailurePoint::Classify => Err(unavailable(Injected("classify")).into()),
            FailurePoint::ContendedClassify => Err(serialization_failure(client).await.into()),
            FailurePoint::Apply | FailurePoint::AfterAuthority => Ok(Classification {
                outcome: classified.outcome,
                admission: classified.admission,
                heads: classified.heads,
                zero_receipt: classified.zero_receipt,
                zero_rows: classified.zero_rows.map(failing_rows),
            }),
        }
    }
}

impl<C: ProjectCommand> ProjectCommand for Failing<C> {
    const SPEC: CommandSpec<C::Error> = C::SPEC;
    type Error = C::Error;
    type Profile = C::Profile;
    type Plan = C::Plan;
    type Applied = C::Applied;
    type Settlement = C::Settlement;
    type Reads = C::Reads;
    const IN_ONE_GROUP: bool = C::IN_ONE_GROUP;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<C::Reads, C::Error> {
        self.command.read(client, envelope).await
    }

    async fn read_again(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        reads: C::Reads,
    ) -> Result<C::Reads, C::Error> {
        self.command
            .read_again(client, envelope, project, reads)
            .await
    }

    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        reads: C::Reads,
    ) -> Result<Classification<Self>, Self::Error> {
        let classified = self
            .command
            .classify(client, envelope, project, reads)
            .await?;
        self.after_classify(client, classified).await
    }

    fn missing_admission() -> Self::Error {
        C::missing_admission()
    }

    fn applied_receipt(
        &self,
        applied: &Self::Applied,
        plan: &Self::Plan,
        counters: &CommitCounters,
    ) -> AppliedReceipt {
        self.command.applied_receipt(applied, plan, counters)
    }

    async fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        sequences: &ProfileSequences<Self>,
        plan: Self::Plan,
        applied: Self::Applied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let CommandWrite {
            rows,
            profile,
            after_authority,
        } = self
            .command
            .apply(client, envelope, project, sequences, plan, applied)
            .await?;
        match self.at {
            FailurePoint::Apply => {
                if let Some(rows) = rows {
                    rows(&self.command, client, envelope).await?;
                }
                Err(unavailable(Injected("apply")))
            }
            FailurePoint::Classify
            | FailurePoint::AfterAuthority
            | FailurePoint::ContendedClassify => {
                let mut write = CommandWrite::after_authority(
                    profile,
                    move |failing: &Self, client, envelope, applied| {
                        // The applied value need not be `Sync`, so only the inner future holds it.
                        let written = after_authority
                            .map(|write| write(&failing.command, client, envelope, applied));
                        let at = failing.at;
                        Box::pin(async move {
                            if let Some(written) = written {
                                written.await?;
                            }
                            match at {
                                FailurePoint::AfterAuthority => {
                                    Err(unavailable(Injected("after authority")))
                                }
                                FailurePoint::Classify
                                | FailurePoint::Apply
                                | FailurePoint::ContendedClassify => Ok(()),
                            }
                        })
                    },
                );
                write.rows = rows.map(inner_rows);
                Ok(write)
            }
        }
    }

    fn check_replay_binding(&self, replay: &CommandReplay) -> Result<(), ReplayFault> {
        self.command.check_replay_binding(replay)
    }

    fn decode(&self, replay: &CommandReplay) -> Result<Effect<Self>, ReplayFault> {
        self.command.decode(replay)
    }

    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        Some(self)
    }
}

impl<C: ProjectCommand> ZeroAuthority<Self> for Failing<C> {
    fn writes_activity(&self, outcome: &ZeroOutcome<'_, Self>) -> bool {
        self.command
            .zero_authority()
            .is_some_and(|zero| zero.writes_activity(&inner_outcome(outcome)))
    }

    async fn write_zero_authority_activity(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        activity: &ActivitySequences,
    ) -> Result<ZeroAuthorityWrite<ZeroEffect<Self>>, ProjectCommandError> {
        if let Some(zero) = self.command.zero_authority() {
            zero.write_zero_authority_activity(client, envelope, project, activity)
                .await?;
        }
        Err(unavailable(Injected("zero-authority write")))
    }

    fn decode_zero_authority_effect(
        &self,
        replay: &CommandReplay,
    ) -> Result<Option<ZeroEffect<Self>>, ReplayFault> {
        self.command
            .zero_authority()
            .map_or(Ok(None), |zero| zero.decode_zero_authority_effect(replay))
    }
}

/// The rows of the wrapped command.
fn inner_rows<'c, C: ProjectCommand + 'c>(rows: RowsWrite<'c, C>) -> RowsWrite<'c, Failing<C>> {
    Box::new(move |failing, client, envelope| rows(&failing.command, client, envelope))
}

/// The zero-authority rows of the wrapped command, and then the injected failure.
fn failing_rows(rows: ZeroRowsWrite) -> ZeroRowsWrite {
    Box::new(move |client, envelope| {
        Box::pin(async move {
            rows(client, envelope).await?;
            Err(unavailable(Injected("zero-authority write")))
        })
    })
}

/// Raises a serialization failure in the command transaction, and returns it as a store fault.
async fn serialization_failure(client: &Client) -> ProjectCommandError {
    match client
        .batch_execute(
            "DO $$ BEGIN RAISE EXCEPTION 'injected contention'
             USING ERRCODE = 'serialization_failure'; END $$",
        )
        .await
    {
        Err(error) => unavailable(error),
        Ok(()) => panic!("the injected statement must fail"),
    }
}

/// The zero-authority outcome of the wrapped command.
pub(crate) fn inner_outcome<'a, C: ProjectCommand>(
    outcome: &ZeroOutcome<'a, Failing<C>>,
) -> ZeroOutcome<'a, C> {
    match outcome {
        ZeroOutcome::NoEffect(reason) => ZeroOutcome::NoEffect(*reason),
        ZeroOutcome::Conflicted(reason) => ZeroOutcome::Conflicted(*reason),
        ZeroOutcome::Refused(reason) => ZeroOutcome::Refused(*reason),
    }
}

/// Fails the call at each failure point, and then settles it for real.
///
/// Returns, for each failure, the step of the injected failure and the rows of its Receipt, then
/// the Receipt result kind of the real settlement.
pub(crate) async fn failed_then_settled<C: ProjectCommand<Error: SequenceError> + Clone>(
    store: &PostgresProjectReader,
    admin: &Client,
    call: &CommandCall<C>,
) -> (Vec<(Option<&'static str>, [i64; 5])>, ReceiptResult) {
    let mut failures = Vec::new();
    for at in [
        FailurePoint::Classify,
        FailurePoint::Apply,
        FailurePoint::AfterAuthority,
    ] {
        let failing = Failing {
            command: call.input.clone(),
            at,
        };
        let injected = match settle_project_command(store, &call.envelope, &failing)
            .await
            .map_err(SequenceError::sequence)
        {
            Err(ProjectCommandError::Unavailable(source)) => source
                .downcast_ref::<Injected>()
                .map(|Injected(step)| *step),
            Err(
                ProjectCommandError::BindingConflict
                | ProjectCommandError::HistoricalAcknowledgementUnavailable
                | ProjectCommandError::InvalidChallenge
                | ProjectCommandError::MissingProject,
            )
            | Ok(_) => None,
        };
        failures.push((
            injected,
            settlement_rows(admin, &call.envelope.ids.receipt_id).await,
        ));
    }
    let Ok(settled) = settle_project_command(store, &call.envelope, &call.input).await else {
        panic!("the unused key must still settle");
    };
    (failures, settled.outcome.receipt_result())
}
