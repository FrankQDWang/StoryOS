//! The one skeleton of the entry points that consume a Command Challenge (ADR 0076).

use std::future::Future;

use crate::statement_cache::Client;
use storyos_application::{
    AdmittedProjectCommand, DiagnosticField as _, DiagnosticId, ProjectCommandChallengeError,
    ProjectCommandChallengeUse, ProjectCommandEnvelope, ProjectCommandError,
    ProjectCommandSettlement,
};

use super::LockedProject;
use super::contention::{CommandError, contended};
use super::records::{ProjectRead, read_project};
use super::unavailable;
use crate::command_replay::ReplayFault;
use crate::{PostgresProjectCommandTransaction, PostgresProjectReader};

/// The first use of one entry point: the rows that it writes in the Challenge transaction.
///
/// `consume_challenge` runs it after the Challenge use and before the commit. An implementation
/// never runs transaction control.
pub(super) trait FirstUse: Sync {
    /// The read of the Project row that `consume_challenge` sends with the Challenge read.
    const PROJECT_READ: ProjectRead;
    type Output: Send;
    type Error: CommandError;
    /// The refusal of a serialization failure, a unique violation, or a deadlock from the mark of
    /// the Challenge use to the commit. `None` keeps such a failure a store fault.
    const REFUSAL_ON_CONTENTION: Option<fn() -> Self::Error> = None;

    fn write(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: LockedProject,
    ) -> impl Future<Output = Result<Self::Output, Self::Error>> + Send;
}

/// The result of one Command Challenge use.
pub(super) enum ChallengeUse<T> {
    /// The committed first use.
    Committed(T),
    /// An exact retry of a settled command, with the result reference of its fence.
    ExactRetrySettled(String),
    /// An exact retry whose fence is still `in_progress`.
    ExactRetryInProgress,
}

/// Begins the Serializable transaction of one command, consumes its Command Challenge, and runs
/// its first use. Commits a first use that succeeded, and rolls back every other path. An exact
/// retry of a settled command records `replayed` on the command span.
///
/// The read of the Challenge and the Project read of the first use go together. A refusal of the
/// Challenge and an exact retry do not use the Project read, so its error does not change them.
pub(super) async fn consume_challenge<F: FirstUse>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    first_use: &F,
) -> Result<ChallengeUse<F::Output>, F::Error> {
    let transaction = begin_command_transaction(store, envelope).await?;
    let (challenge_use, project) = tokio::join!(
        biased;
        transaction.read_challenge(&envelope.challenge_binding, &envelope.nonce_digest),
        read_project(&transaction.client, envelope, F::PROJECT_READ),
    );
    match challenge_use.map_err(challenge_problem)? {
        ProjectCommandChallengeUse::ExactRetrySettled { result_reference } => {
            transaction.rollback().await.map_err(challenge_problem)?;
            tracing::Span::current().record("outcome", "replayed");
            Ok(ChallengeUse::ExactRetrySettled(result_reference))
        }
        ProjectCommandChallengeUse::ExactRetryInProgress => {
            transaction.rollback().await.map_err(challenge_problem)?;
            Ok(ChallengeUse::ExactRetryInProgress)
        }
        ProjectCommandChallengeUse::FirstUse => {
            let written = match project {
                Ok(project) => {
                    transaction
                        .mark_consumed(&envelope.challenge_binding)
                        .await
                        .map_err(|error| {
                            refused_on_contention::<F>(challenge_problem(error).into())
                        })?;
                    // A boxed first use keeps the future of each command small on the stack.
                    Box::pin(first_use.write(&transaction.client, envelope, project)).await
                }
                Err(error) => Err(error.into()),
            };
            match written {
                Ok(output) => transaction
                    .commit()
                    .await
                    .map(|()| ChallengeUse::Committed(output))
                    .map_err(|error| challenge_problem(error).into()),
                Err(error) => {
                    transaction.rollback().await.map_err(challenge_problem)?;
                    Err(error)
                }
            }
            .map_err(refused_on_contention::<F>)
        }
    }
}

/// The contention refusal of `F` when `error` is a serialization failure, a unique violation, or
/// a deadlock, and `error` in each other case.
fn refused_on_contention<F: FirstUse>(error: F::Error) -> F::Error {
    match F::REFUSAL_ON_CONTENTION {
        Some(refusal) if error.sequence_error().is_some_and(contended) => refusal(),
        Some(_) | None => error,
    }
}

/// Begins the Serializable transaction of one command and sets its Project Scope.
pub(super) async fn begin_command_transaction(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
) -> Result<PostgresProjectCommandTransaction, ProjectCommandError> {
    let client = store.connect_challenge().await.map_err(challenge_problem)?;
    // The prefix identifies a command lock wait. The original name returns at transaction end.
    let begin = client.batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE;
        SELECT set_config('application_name', 'storyos_command:' || current_setting('application_name'), true)");
    store
        .scope_command_transaction(&client, begin, &envelope.project_scope)
        .await
        .map_err(challenge_problem)?;
    Ok(PostgresProjectCommandTransaction { client })
}

/// The command and Admission identities of one sequence result.
pub(super) trait CommandIds {
    fn command_ids(&self) -> (&str, &str);
}

impl<A, N, F, R, P, Z> CommandIds for ProjectCommandSettlement<A, N, F, R, P, Z> {
    fn command_ids(&self) -> (&str, &str) {
        (&self.ids.command_id, &self.ids.author_command_admission_id)
    }
}

impl<W, P> CommandIds for AdmittedProjectCommand<W, P> {
    fn command_ids(&self) -> (&str, &str) {
        (&self.command_id, &self.author_command_admission_id)
    }
}

/// Records the identifiers that a result returns, so that a replay records the stored
/// identifiers, or the reason code of a failed or refused command.
pub(super) fn record_result(result: &Result<impl CommandIds, impl CommandError>) {
    match result {
        Ok(output) => {
            let (command_id, author_command_admission_id) = output.command_ids();
            record_ids(command_id, author_command_admission_id);
        }
        Err(error) => {
            tracing::Span::current().record("outcome", error.reason_code().diagnostic());
        }
    }
}

/// Records the command identifiers on the current command span.
pub(super) fn record_ids(command_id: &str, author_command_admission_id: &str) {
    tracing::Span::current().record("command_id", DiagnosticId(command_id).diagnostic());
    tracing::Span::current().record(
        "author_command_admission_id",
        DiagnosticId(author_command_admission_id).diagnostic(),
    );
}

pub(super) fn replay_problem(fault: ReplayFault) -> ProjectCommandError {
    match fault {
        ReplayFault::BindingConflict => ProjectCommandError::BindingConflict,
        ReplayFault::HistoricalAcknowledgementUnavailable => {
            ProjectCommandError::HistoricalAcknowledgementUnavailable
        }
        ReplayFault::Unavailable(source) => ProjectCommandError::Unavailable(source),
    }
}

/// Maps an error of the Challenge transaction. Only a Challenge issue applies the rate limit and
/// proves the Project, so a `RateLimited` or `MissingProject` error here is a store fault.
pub(super) fn challenge_problem(error: ProjectCommandChallengeError) -> ProjectCommandError {
    match error {
        ProjectCommandChallengeError::BindingConflict => ProjectCommandError::BindingConflict,
        ProjectCommandChallengeError::InvalidOrExpired => ProjectCommandError::InvalidChallenge,
        ProjectCommandChallengeError::MissingProject
        | ProjectCommandChallengeError::RateLimited { .. }
        | ProjectCommandChallengeError::Unavailable(_) => unavailable(error),
    }
}
