//! The one skeleton of the entry points that claim an idempotency key (ADR 0076, ADR 0165).

use std::future::Future;

use crate::statement_cache::Client;
use storyos_application::{
    AdmittedProjectCommand, DiagnosticField as _, DiagnosticId, ProjectCommandEnvelope,
    ProjectCommandError, ProjectCommandSettlement,
};

use super::LockedProject;
use super::contention::{CommandError, contended};
use super::idempotency_key::{KeyState, claim_key};
use super::records::{ProjectRead, read_project};
use super::unavailable;
use crate::command_replay::ReplayFault;
use crate::project_command_transaction::TransactionKind;
use crate::storage_activation_proof::require_release1_storage_activation_proof_on;
use crate::{PostgresProjectCommandTransaction, PostgresProjectReader};

/// The first use of one entry point: the rows that it writes in the transaction that claimed the
/// key.
///
/// `use_key` runs it after the claim and before the commit. An implementation never runs
/// transaction control.
pub(super) trait FirstUse: Sync {
    type Output: Send;
    type Error: CommandError;
    /// The answers of the reads that go with the claim.
    type Reads: Send;
    /// The refusal of a serialization failure, a unique violation, or a deadlock from the first
    /// write of the command to the commit. `None` keeps such a failure a store fault.
    const REFUSAL_ON_CONTENTION: Option<fn() -> Self::Error> = None;

    fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> impl Future<Output = Self::Reads> + Send;

    fn write(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: LockedProject,
        reads: Self::Reads,
    ) -> impl Future<Output = Result<Self::Output, Self::Error>> + Send;
}

/// The result of one use of an idempotency key.
pub(super) enum KeyUse<T> {
    /// The committed first use.
    Committed(T),
    /// A repeat of a settled command, with the result reference of its key.
    Settled(String),
    /// A repeat of an admitted command that a later step settles.
    InProgress,
}

/// The most runs of one command that loses a race with another command or with the Worker.
const MOST_RUNS: usize = 3;

/// Claims the key of one command and runs its first use in one Serializable transaction. Commits a
/// first use that succeeded, and rolls back every other path. A repeat of a settled command records
/// `replayed` on the command span.
///
/// The snapshot of the transaction comes before its locks, so a command that waited for another one
/// can fail to serialize. Its rollback leaves the key with no effect, and it then runs again in a
/// new transaction that sees the committed state (#1484).
pub(super) async fn use_key<F: FirstUse>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    first_use: &F,
) -> Result<KeyUse<F::Output>, F::Error> {
    let mut runs = 1;
    loop {
        match Box::pin(use_key_once(store, envelope, first_use)).await {
            Err(error) if runs < MOST_RUNS && error.sequence_error().is_some_and(contended) => {
                runs += 1;
            }
            used => return used,
        }
    }
}

async fn use_key_once<F: FirstUse>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    first_use: &F,
) -> Result<KeyUse<F::Output>, F::Error> {
    let (transaction, project, key, reads) = Box::pin(claim(store, envelope, first_use)).await?;
    let used = match key {
        KeyState::FirstUse => {
            // A boxed first use keeps the future of each command small on the stack.
            Box::pin(first_use.write(&transaction.client, envelope, project, reads)).await
        }
        KeyState::Settled { receipt_id } => {
            transaction.rollback().await.map_err(unavailable)?;
            tracing::Span::current().record("outcome", "replayed");
            return Ok(KeyUse::Settled(receipt_id));
        }
        KeyState::InProgress => {
            transaction.rollback().await.map_err(unavailable)?;
            return Ok(KeyUse::InProgress);
        }
        KeyState::Closed => Err(ProjectCommandError::InvalidChallenge.into()),
    };
    match used {
        Ok(output) => transaction
            .commit()
            .await
            .map(|()| KeyUse::Committed(output))
            .map_err(|error| unavailable(error).into()),
        Err(error) => {
            transaction.rollback().await.map_err(unavailable)?;
            Err(error)
        }
    }
    .map_err(refused_on_contention::<F>)
}

/// Begins the transaction of one command, locks its Project, claims its key, and reads the facts of
/// its first use, in one group. The lock of the Project comes first: the insert of a key takes a key
/// share of the Project, and two commands that both hold one cannot both lock the row. A save claims
/// its key first, because it never locks the row, so its key share stops this lock only until the
/// save ends.
async fn claim<F: FirstUse>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    first_use: &F,
) -> Result<
    (
        PostgresProjectCommandTransaction,
        LockedProject,
        KeyState,
        F::Reads,
    ),
    ProjectCommandError,
> {
    let transaction = store.unstarted_transaction().await.map_err(unavailable)?;
    let client = &transaction.client;
    // The results come in the order of the statements, so the first problem is the answer.
    let (begun, proof, project, key, reads) = tokio::join!(
        biased;
        store.begin(client, &envelope.project_scope, TransactionKind::AuthorCommand),
        require_release1_storage_activation_proof_on(client),
        read_project(client, envelope, ProjectRead::Locked),
        claim_key(client, &envelope.challenge_binding),
        first_use.read(client, envelope),
    );
    let claimed = begun
        .map_err(unavailable)
        .and_then(|()| proof.map_err(unavailable))
        .and_then(|()| Ok((project?, key?)));
    match claimed {
        Ok((project, key)) => Ok((transaction, project, key, reads)),
        Err(error) => {
            transaction.rollback().await.map_err(unavailable)?;
            Err(error)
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

pub(crate) fn replay_problem(fault: ReplayFault) -> ProjectCommandError {
    match fault {
        ReplayFault::BindingConflict => ProjectCommandError::BindingConflict,
        ReplayFault::HistoricalAcknowledgementUnavailable => {
            ProjectCommandError::HistoricalAcknowledgementUnavailable
        }
        ReplayFault::Unavailable(source) => ProjectCommandError::Unavailable(source),
    }
}
