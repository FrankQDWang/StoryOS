//! The permanent delete of one Project (ADR 0120). The command uses no command sequence: the delete removes the
//! admission, idempotency, and Receipt rows of the Project, so no settlement can stay after it.

use storyos_application::{
    DeleteProjectInput, DeleteProjectOutcome, ProjectCommandChallengeError,
    ProjectCommandChallengeUse, ProjectCommandEnvelope, ProjectCommandError,
};
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::command_sequence::unavailable;

/// A Worker transaction can add a row of the Project while the delete waits for its lock. The delete then fails on a
/// foreign key or a deadlock, and a new attempt sees that row.
const DELETE_ATTEMPTS: usize = 3;

impl PostgresProjectReader {
    /// Deletes one Project and each of its rows in one transaction, after a check of its Command Challenge and of the
    /// revision that the author saw. A Project that is not there gives `MissingProject`.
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
        let transaction = self
            .begin_project_command_transaction(scope)
            .await
            .map_err(challenge_problem)?;
        let result = async {
            let revision = transaction
                .client
                .query_opt(
                    "SELECT revision FROM storyos.projects
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid FOR UPDATE",
                    &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
                )
                .await
                .map_err(unavailable)?
                .ok_or(ProjectCommandError::MissingProject)?
                .get::<_, i64>(0);
            // A delete that committed removed its Challenge, so each use that is not the first one is not exact.
            match transaction
                .read_challenge(&envelope.challenge_binding, &envelope.nonce_digest)
                .await
                .map_err(challenge_problem)?
            {
                ProjectCommandChallengeUse::FirstUse => {}
                ProjectCommandChallengeUse::ExactRetryInProgress
                | ProjectCommandChallengeUse::ExactRetrySettled { .. } => {
                    return Err(ProjectCommandError::InvalidChallenge);
                }
            }
            let revision = u64::try_from(revision).map_err(|error| ProjectCommandError::Unavailable(Box::new(error)))?;
            if storyos_application::delete_project(input, revision) == DeleteProjectOutcome::StaleProjectRevision {
                return Ok(DeleteProjectOutcome::StaleProjectRevision);
            }
            transaction
                .client
                .execute("SELECT storyos.delete_project()", &[])
                .await
                .map_err(unavailable)?;
            Ok(DeleteProjectOutcome::Deleted)
        }
        .await;
        match result {
            Ok(DeleteProjectOutcome::Deleted) => {
                transaction.commit().await.map_err(challenge_problem)?;
            }
            Ok(DeleteProjectOutcome::StaleProjectRevision) | Err(_) => {
                transaction.rollback().await.map_err(challenge_problem)?;
            }
        }
        result
    }
}

fn challenge_problem(error: ProjectCommandChallengeError) -> ProjectCommandError {
    match error {
        ProjectCommandChallengeError::InvalidOrExpired => ProjectCommandError::InvalidChallenge,
        ProjectCommandChallengeError::BindingConflict
        | ProjectCommandChallengeError::MissingProject
        | ProjectCommandChallengeError::RateLimited { .. }
        | ProjectCommandChallengeError::Unavailable(_) => unavailable(error),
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
