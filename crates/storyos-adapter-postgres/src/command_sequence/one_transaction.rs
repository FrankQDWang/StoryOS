//! One command in one Serializable transaction with no Command Challenge (ADR 0163).

use storyos_application::{
    CommandCorrelation, DiagnosticField as _, ProjectCommandEnvelope, ProjectCommandError,
};

use super::admission::insert_admission;
use super::contention::contended;
use super::idempotency_key::{KeyState, claim_key};
use super::records::{ProjectRead, read_project};
use super::skeleton::{begin_command_transaction, challenge_problem, record_ids, record_result};
use super::{
    AppliedVariant, Classification, CommandError as _, ProjectCommand, SettledCommand,
    replay_receipt, settle_classified, unavailable,
};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;
use crate::storage_activation_proof::require_release1_storage_activation_proof_on;

/// Settles one command in one transaction, or replays the Receipt of its key. The snapshot of the
/// transaction comes before its locks, so a command that waited for another one can fail to
/// serialize. It then runs one more time and sees the committed state. An Admission that writes no
/// row is always a binding conflict, and `CommandSpec::contention_refusal` has no use here.
#[tracing::instrument(skip_all, fields(
    command_kind = C::SPEC.kind.diagnostic(),
    project_id = envelope.project_scope.project_id.diagnostic(),
    command_id = tracing::field::Empty,
    author_command_admission_id = tracing::field::Empty,
    correlation_id = CommandCorrelation::from(envelope).diagnostic(),
    outcome = tracing::field::Empty,
))]
pub(crate) async fn settle_in_one_transaction<C: ProjectCommand>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    command: &C,
) -> Result<SettledCommand<C>, C::Error> {
    const {
        assert!(
            AppliedVariant::all_name_kind(C::SPEC.applied, C::SPEC.kind),
            "a Forward applied variant names the Forward command of the command kind"
        );
    }
    record_ids(
        &envelope.ids.command_id,
        &envelope.ids.author_command_admission_id,
    );
    let settled = match run_transaction(store, envelope, command).await {
        Err(error) if error.sequence_error().is_some_and(contended) => {
            run_transaction(store, envelope, command).await
        }
        settled => settled,
    };
    record_result(&settled);
    settled
}

async fn run_transaction<C: ProjectCommand>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    command: &C,
) -> Result<SettledCommand<C>, C::Error> {
    let transaction = begin_command_transaction(store, envelope).await?;
    // A boxed settlement keeps the future of each command small on the stack.
    match Box::pin(claim_and_settle(&transaction.client, envelope, command)).await {
        Ok(Claimed::Settled(settlement)) => {
            transaction.commit().await.map_err(challenge_problem)?;
            Ok(settlement)
        }
        Ok(Claimed::Used { receipt_id }) => {
            transaction.rollback().await.map_err(challenge_problem)?;
            tracing::Span::current().record("outcome", "replayed");
            replay_receipt(store, envelope, command, &receipt_id).await
        }
        Err(error) => {
            transaction.rollback().await.map_err(challenge_problem)?;
            Err(error)
        }
    }
}

enum Claimed<T> {
    Settled(T),
    /// A command of the key has this Domain Receipt.
    Used {
        receipt_id: String,
    },
}

async fn claim_and_settle<C: ProjectCommand>(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &C,
) -> Result<Claimed<SettledCommand<C>>, C::Error> {
    require_release1_storage_activation_proof_on(client)
        .await
        .map_err(unavailable)?;
    match claim_key(client, &envelope.challenge_binding).await? {
        KeyState::FirstUse => {}
        KeyState::Settled { receipt_id } => return Ok(Claimed::Used { receipt_id }),
        KeyState::Closed => return Err(ProjectCommandError::InvalidChallenge.into()),
    }
    let project = read_project(client, envelope, ProjectRead::Unlocked).await?;
    let Classification {
        outcome,
        admission,
        heads,
        zero_receipt: zero,
    } = command.classify(client, envelope, &project).await?;
    if !insert_admission(client, envelope, C::SPEC.kind, &admission).await? {
        return Err(ProjectCommandError::BindingConflict.into());
    }
    settle_classified(client, envelope, command, &project, outcome, heads, zero)
        .await
        .map(Claimed::Settled)
}
