//! The permanent delete of one Project (ADR 0120). The command uses no command sequence: the delete removes the
//! admission, idempotency, and Receipt rows of the Project, so no settlement can stay after it.

use storyos_application::{
    DeleteProjectInput, DeleteProjectOutcome, ProjectCommandEnvelope, ProjectCommandError,
};
use tokio_postgres::error::SqlState;
use tokio_postgres::types::ToSql;

use crate::PostgresProjectReader;
use crate::command_sequence::unavailable;
use crate::project_command_transaction::TransactionKind;
use crate::storage_activation_proof::require_release1_storage_activation_proof_on;

/// A Worker transaction can add a row of the Project while the delete waits for its lock. The delete then fails on a
/// foreign key or a deadlock, and a new attempt sees that row.
const DELETE_ATTEMPTS: usize = 3;

impl PostgresProjectReader {
    /// Deletes one Project and each of its rows in one transaction, after a check of the revision that
    /// the author saw. It claims no idempotency key, because the delete removes each key of the Project: a repeat after a
    /// delete finds no Project and gives `MissingProject`.
    pub async fn delete_project(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &DeleteProjectInput,
    ) -> Result<DeleteProjectOutcome, ProjectCommandError> {
        let mut attempt = 1;
        loop {
            match self.delete_project_once(envelope, input).await {
                Err(error) if attempt < DELETE_ATTEMPTS && retryable(&error) => attempt += 1,
                result => return result,
            }
        }
    }

    async fn delete_project_once(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &DeleteProjectInput,
    ) -> Result<DeleteProjectOutcome, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let transaction = self.unstarted_transaction().await.map_err(unavailable)?;
        let client = &transaction.client;
        let user_and_project: [&(dyn ToSql + Sync); 2] =
            [&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()];
        let (begun, proof, project) = tokio::join!(
            biased;
            self.begin(client, scope, TransactionKind::Project),
            require_release1_storage_activation_proof_on(client),
            client.query_opt(
                "SELECT revision FROM storyos.projects
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid FOR UPDATE",
                &user_and_project,
            ),
        );
        let result = async {
            begun.map_err(unavailable)?;
            proof.map_err(unavailable)?;
            let project = project.map_err(unavailable)?;
            let revision = project
                .ok_or(ProjectCommandError::MissingProject)?
                .get::<_, i64>(0);
            let revision = u64::try_from(revision)
                .map_err(|error| ProjectCommandError::Unavailable(Box::new(error)))?;
            if storyos_application::delete_project(input, revision)
                == DeleteProjectOutcome::StaleProjectRevision
            {
                return Ok(DeleteProjectOutcome::StaleProjectRevision);
            }
            client
                .execute("SELECT storyos.delete_project()", &[])
                .await
                .map_err(unavailable)?;
            Ok(DeleteProjectOutcome::Deleted)
        }
        .await;
        match result {
            Ok(DeleteProjectOutcome::Deleted) => {
                transaction.commit().await.map_err(unavailable)?;
            }
            Ok(DeleteProjectOutcome::StaleProjectRevision) | Err(_) => {
                transaction.rollback().await.map_err(unavailable)?;
            }
        }
        result
    }
}

/// Whether a store fault comes from a foreign key, a serialization failure, or a deadlock.
fn retryable(error: &ProjectCommandError) -> bool {
    let ProjectCommandError::Unavailable(source) = error else {
        return false;
    };
    let mut next: Option<&(dyn std::error::Error + 'static)> = Some(source.as_ref());
    while let Some(error) = next {
        if let Some(
            &SqlState::FOREIGN_KEY_VIOLATION
            | &SqlState::T_R_SERIALIZATION_FAILURE
            | &SqlState::T_R_DEADLOCK_DETECTED,
        ) = error
            .downcast_ref::<tokio_postgres::Error>()
            .and_then(tokio_postgres::Error::code)
        {
            return true;
        }
        next = error.source();
    }
    false
}

#[cfg(test)]
#[path = "delete_project_tests.rs"]
mod tests;
