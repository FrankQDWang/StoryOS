//! The outcome of an Author Edit from the row of its idempotency key, and the close of the key
//! (ADR 0163).

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, AuthorCommandAdmissionIds,
    CommittedApplyAuthorEdit, EditorClientBinding, ProjectCommandError, ProjectScope,
    author_edit_binding, author_edit_from_wire,
};
use storyos_contracts::{ApplyAuthorEditRequest, CommandKind};

use super::*;
use crate::author_edit::sha256_hex;
use crate::command_replay::{ReplayFault, read_snapshot};
use crate::command_sequence::{KeyState, close_key, key_state, replay_problem, unavailable};
use crate::project_command_transaction::TransactionKind;

impl PostgresProjectReader {
    /// The outcome of the Author Edit with this key, or `None` when no Author Edit of the key has an
    /// effect and one can still apply. It writes nothing.
    pub async fn author_edit_outcome(
        &self,
        scope: &ProjectScope,
        client: &EditorClientBinding,
        idempotency_key: &str,
    ) -> Result<Option<ApplyAuthorEditOutcome>, ProjectCommandError> {
        let Some(row) = self.read_author_edit_key(scope, idempotency_key).await? else {
            return Ok(None);
        };
        let receipt_id = match key_state(row.get(/*idx*/ 0), row.get(/*idx*/ 1))? {
            KeyState::FirstUse => return Ok(None),
            KeyState::Closed => return Ok(Some(ApplyAuthorEditOutcome::Closed)),
            KeyState::Settled { receipt_id } => receipt_id,
        };
        let binding = author_edit_binding(scope, client, row.get(/*idx*/ 2), idempotency_key);
        let command = stored_author_edit(&row, client, binding, &receipt_id)
            .ok_or_else(|| unavailable("the stored Author Edit is damaged"))?;
        let settlement = self
            .replay_author_edit(&command, &receipt_id)
            .await
            // Each fact of the command is a stored one, so a conflict is damaged evidence.
            .map_err(|error| match error {
                ProjectCommandError::Unavailable(_) => error,
                conflict => unavailable(conflict),
            })?;
        Ok(Some(ApplyAuthorEditOutcome::Committed(Box::new(
            CommittedApplyAuthorEdit {
                correlation_id: command.correlation_id,
                canonical_command_digest: command.challenge_binding.canonical_command_digest,
                idempotency_key: command.challenge_binding.idempotency_key,
                expected_authoritative_revision_id: command.expected_authoritative_revision_id,
                settlement,
            },
        ))))
    }

    /// Closes the key of the Author Edit with this digest, and gives its outcome: the Receipt of an
    /// Author Edit that applied first, or `Closed`.
    pub async fn close_author_edit_key(
        &self,
        scope: &ProjectScope,
        client: &EditorClientBinding,
        idempotency_key: &str,
        canonical_command_digest: String,
    ) -> Result<ApplyAuthorEditOutcome, ProjectCommandError> {
        let binding = author_edit_binding(scope, client, canonical_command_digest, idempotency_key);
        let transaction = self.unstarted_transaction().await.map_err(unavailable)?;
        let (begun, key) = tokio::join!(
            biased;
            self.begin(&transaction.client, scope, TransactionKind::Project),
            close_key(&transaction.client, &binding),
        );
        let key = match begun.map_err(unavailable).and(key) {
            Ok(key) => key,
            Err(error) => {
                transaction.rollback().await.map_err(unavailable)?;
                return Err(error);
            }
        };
        transaction.commit().await.map_err(unavailable)?;
        match key {
            KeyState::Closed => Ok(ApplyAuthorEditOutcome::Closed),
            KeyState::Settled { .. } => self
                .author_edit_outcome(scope, client, idempotency_key)
                .await?
                .ok_or_else(|| unavailable("the settled Author Edit is missing")),
            KeyState::FirstUse => Err(unavailable("the idempotency key did not close")),
        }
    }

    async fn read_author_edit_key(
        &self,
        scope: &ProjectScope,
        idempotency_key: &str,
    ) -> Result<Option<tokio_postgres::Row>, ProjectCommandError> {
        read_snapshot(self, scope, async |client| {
            client
                .query_opt(
                    "SELECT key.outcome_kind, key.result_reference, key.canonical_command_digest,
                            admission.command_payload::text, admission.command_id::text,
                            admission.author_command_admission_id::text
                       FROM storyos.command_idempotency AS key
                  LEFT JOIN storyos.author_command_admissions AS admission
                      USING (owner_user_id, project_id, command_kind, idempotency_key)
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND command_kind = $3 AND idempotency_key = $4::text::uuid",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &CommandKind::ApplyAuthorEdit.as_str(),
                        &idempotency_key,
                    ],
                )
                .await
                .map_err(|error| ReplayFault::Unavailable(error.into()))
        })
        .await
        .map_err(replay_problem)
    }
}

/// The Author Edit of the payload that its Admission keeps, when the payload has the digest of its key.
fn stored_author_edit(
    row: &tokio_postgres::Row,
    client: &EditorClientBinding,
    binding: ProjectCommandChallengeBinding,
    receipt_id: &str,
) -> Option<ApplyAuthorEditCommand> {
    let payload: String = row.get::<_, Option<_>>(/*idx*/ 3)?;
    let ids = AuthorCommandAdmissionIds {
        command_id: row.get::<_, Option<_>>(/*idx*/ 4)?,
        author_command_admission_id: row.get::<_, Option<_>>(/*idx*/ 5)?,
        receipt_id: receipt_id.to_owned(),
    };
    let mut body: serde_json::Value = serde_json::from_str(&payload).ok()?;
    // A JSON object of `serde_json` has its keys in order, as the canonical form has them.
    let digest = sha256_hex(&serde_json::to_vec(&body).ok()?);
    if binding.canonical_command_digest
        != format!("sha256:storyos.command.applyAuthorEdit.jcs.v1:{digest}")
    {
        return None;
    }
    // An Author Edit of before ADR 0107 has the v1 request form, with this field.
    body.as_object_mut()?.remove("writer_generation");
    let request: ApplyAuthorEditRequest = serde_json::from_value(body).ok()?;
    author_edit_from_wire(request, client.clone(), binding, payload.into_bytes(), ids).ok()
}
