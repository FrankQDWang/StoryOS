//! Start the transaction with its Project Scope. Only a command can signal a lock wait.

use std::sync::LazyLock;

use storyos_application::{ProjectCommandChallengeError, ProjectScope};

use super::{
    PooledClient, PostgresProjectCommandTransaction, PostgresProjectReader, challenge_error,
};
use crate::statement_cache::Client;

const PROJECT_SCOPE: &str = "SELECT set_config('storyos.user_id', $1, true),
                set_config('storyos.owner_user_id', $1, true),
                set_config('storyos.project_id', $2, true)";

// Use the existing scope statement. The name of the pooled connection returns at transaction end.
static COMMAND_SCOPE: LazyLock<String> = LazyLock::new(|| {
    format!(
        "{PROJECT_SCOPE}, set_config('application_name', 'storyos_command:' || current_setting('application_name'), true)"
    )
});

pub(super) enum TransactionKind {
    Project,
    Serializable,
    AuthorCommand,
}

impl PostgresProjectReader {
    pub(super) async fn begin_serializable_project_command_transaction(
        &self,
        scope: &ProjectScope,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        self.project_transaction(scope, TransactionKind::Serializable)
            .await
    }

    pub async fn begin_project_command_transaction(
        &self,
        scope: &ProjectScope,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        self.project_transaction(scope, TransactionKind::Project)
            .await
    }

    pub(super) async fn project_transaction(
        &self,
        scope: &ProjectScope,
        kind: TransactionKind,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        let transaction = self.unstarted_transaction().await?;
        self.begin(&transaction.client, scope, kind).await?;
        Ok(transaction)
    }

    /// The transaction of a connection before its `begin`, which can go with the first statements.
    pub(super) async fn unstarted_transaction(
        &self,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        let client = self.connect_challenge().await?;
        Ok(PostgresProjectCommandTransaction { client })
    }

    pub(super) async fn begin(
        &self,
        client: &PooledClient,
        scope: &ProjectScope,
        kind: TransactionKind,
    ) -> Result<(), ProjectCommandChallengeError> {
        let begin = match kind {
            TransactionKind::Project => client.batch_execute("BEGIN"),
            TransactionKind::Serializable | TransactionKind::AuthorCommand => {
                client.batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE")
            }
        };
        let settings = match kind {
            TransactionKind::AuthorCommand => COMMAND_SCOPE.as_str(),
            TransactionKind::Project | TransactionKind::Serializable => PROJECT_SCOPE,
        };
        // Local settings have no effect if the BEGIN before them fails.
        let (begun, scoped, registered) = Box::pin(async {
            tokio::join!(
                biased;
                begin,
                set_scope(client, scope, settings),
                self.set_embedding_registration(client),
            )
        })
        .await;
        begun.map_err(challenge_error)?;
        scoped?;
        registered
    }

    pub(super) async fn connect_challenge(
        &self,
    ) -> Result<PooledClient, ProjectCommandChallengeError> {
        self.pool.checkout().await.map_err(challenge_error)
    }
}

pub(super) async fn set_challenge_scope_on_client(
    client: &Client,
    scope: &ProjectScope,
) -> Result<(), ProjectCommandChallengeError> {
    set_scope(client, scope, PROJECT_SCOPE).await
}

async fn set_scope(
    client: &Client,
    scope: &ProjectScope,
    settings: &str,
) -> Result<(), ProjectCommandChallengeError> {
    client
        .execute(
            settings,
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map(|_| ())
        .map_err(challenge_error)
}
