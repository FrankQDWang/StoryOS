//! The close of the idempotency key of an Author Edit (ADR 0159).

use storyos_application::{
    ApplyAuthorEditOutcome, EditorClientBinding, ProjectCommandError, ProjectScope,
    author_edit_binding,
};

use super::*;
use crate::author_edit::read_settled_author_edit;
use crate::command_sequence::replay_problem;

impl PostgresProjectReader {
    /// Closes the key of the Author Edit with this digest, and gives its outcome: the Receipt of an
    /// Author Edit that applied first, or `Closed`.
    pub async fn close_author_edit_key(
        &self,
        scope: &ProjectScope,
        client_binding: &EditorClientBinding,
        idempotency_key: &str,
        canonical_command_digest: String,
    ) -> Result<ApplyAuthorEditOutcome, ProjectCommandError> {
        let binding = author_edit_binding(
            scope,
            client_binding,
            canonical_command_digest,
            idempotency_key,
        );
        let committed = self
            .close_command_key(&binding, async |client, receipt_id| {
                read_settled_author_edit(client, &binding, receipt_id)
                    .await
                    .map_err(replay_problem)
            })
            .await?;
        Ok(
            committed.map_or(ApplyAuthorEditOutcome::Closed, |committed| {
                ApplyAuthorEditOutcome::Committed(Box::new(committed))
            }),
        )
    }
}
