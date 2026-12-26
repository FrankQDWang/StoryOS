//! One command in one Serializable transaction with no Command Challenge, in three round trips to
//! the database: the reads, the writes, and the `COMMIT` (ADR 0163).

use crate::statement_cache::Client;
use storyos_application::{
    CommandCorrelation, DiagnosticField as _, ProjectCommandEnvelope, ProjectCommandError,
};

use super::contention::contended;
use super::idempotency_key::{KeyState, SAVE_IN_PROGRESS, claim_key};
use super::records::{ProjectRead, read_project};
use super::skeleton::{record_ids, record_result};
use super::{
    AdmissionWrite, AppliedVariant, Classification, CommandError as _, ProjectCommand,
    SettledCommand, replay_receipt, settle_classified, unavailable,
};
use crate::PostgresProjectReader;
use crate::project_command_transaction::TransactionKind;
use crate::storage_activation_proof::require_release1_storage_activation_proof_on;

/// A command whose reads need no earlier answer, so they go with the claim of its key.
pub(crate) trait ReadsWithItsKey: ProjectCommand {
    type Reads: Send;

    /// Reads the facts of the command under their locks. The sequence does not use the result when
    /// the key has an effect or is closed.
    fn read_with_key(
        &self,
        client: &Client,
    ) -> impl Future<Output = Result<Self::Reads, Self::Error>> + Send;

    /// Classifies the facts through Core, after the sequence examined the key.
    fn classify_reads(
        &self,
        client: &Client,
        reads: Self::Reads,
    ) -> impl Future<Output = Result<Classification<Self>, Self::Error>> + Send;
}

enum Claimed<T> {
    Settled(T),
    /// A command of the key has this Domain Receipt.
    Used {
        receipt_id: String,
    },
}

/// Settles one command in one transaction, or replays the Receipt of its key. The snapshot of the
/// transaction comes before the locks of its reads, so a transaction that waited for another
/// command, or for another request with its key, can fail to serialize. It then runs one more time
/// and sees the committed state. An Admission that writes no row is always a binding conflict, and
/// `CommandSpec::contention_refusal` has no use here.
#[tracing::instrument(skip_all, fields(
    command_kind = C::SPEC.kind.diagnostic(),
    project_id = envelope.project_scope.project_id.diagnostic(),
    command_id = tracing::field::Empty,
    author_command_admission_id = tracing::field::Empty,
    correlation_id = CommandCorrelation::from(envelope).diagnostic(),
    outcome = tracing::field::Empty,
))]
pub(crate) async fn settle_in_one_transaction<C: ReadsWithItsKey>(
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
    // A boxed settlement keeps the future of each command small on the stack.
    let settled = match Box::pin(claim_and_settle(store, envelope, command)).await {
        Err(error) if error.sequence_error().is_some_and(contended) => {
            Box::pin(claim_and_settle(store, envelope, command)).await
        }
        settled => settled,
    };
    record_result(&settled);
    settled
}

async fn claim_and_settle<C: ReadsWithItsKey>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    command: &C,
) -> Result<SettledCommand<C>, C::Error> {
    let transaction = store.unstarted_transaction().await.map_err(unavailable)?;
    let client = &transaction.client;
    // The results come in the order of the statements, so the first problem is the answer.
    let (begun, proof, key, project, reads) = Box::pin(async {
        tokio::join!(
            biased;
            store.begin(client, &envelope.project_scope, TransactionKind::AuthorCommand),
            require_release1_storage_activation_proof_on(client),
            claim_key(client, &envelope.challenge_binding),
            read_project(client, envelope, ProjectRead::Unlocked),
            command.read_with_key(client),
        )
    })
    .await;
    let settled = async {
        begun.map_err(unavailable)?;
        proof.map_err(unavailable)?;
        match key? {
            KeyState::FirstUse => {}
            KeyState::Settled { receipt_id } => return Ok(Claimed::Used { receipt_id }),
            KeyState::InProgress => return Err(unavailable(SAVE_IN_PROGRESS).into()),
            KeyState::Closed => return Err(ProjectCommandError::InvalidChallenge.into()),
        }
        let project = project?;
        let classification = command.classify_reads(client, reads?).await?;
        let admission = AdmissionWrite::WithTheReceipt;
        Box::pin(settle_classified(
            client,
            envelope,
            command,
            &project,
            classification,
            admission,
        ))
        .await
        .map(Claimed::Settled)
    }
    .await;
    match settled {
        Ok(Claimed::Settled(settlement)) => {
            transaction.commit().await.map_err(unavailable)?;
            Ok(settlement)
        }
        Ok(Claimed::Used { receipt_id }) => {
            transaction.rollback().await.map_err(unavailable)?;
            tracing::Span::current().record("outcome", "replayed");
            replay_receipt(store, envelope, command, &receipt_id).await
        }
        Err(error) => {
            transaction.rollback().await.map_err(unavailable)?;
            Err(error)
        }
    }
}
