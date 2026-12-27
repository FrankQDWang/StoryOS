use storyos_application::{
    AuthorCommandAdmissionIds, CreateProjectCommand, CreateProjectError, CreateProjectSettlement,
    CreateProjectStore, ProjectCommandChallengeError,
};
use storyos_core::CreateProjectResult;
use tokio_postgres::types::ToSql;
use uuid::Uuid;

use super::*;
use crate::command_sequence::{KeyState, key_state};
use crate::created_project_opening::{
    insert_first_chapter, project_created_payload, read_project_created_payload,
};
use crate::storage_activation_proof::require_release1_storage_activation_proof_on;

impl CreateProjectStore for PostgresProjectReader {
    async fn create_project(
        &self,
        command: &CreateProjectCommand,
    ) -> Result<CreateProjectSettlement, CreateProjectError> {
        let client = self
            .connect_challenge()
            .await
            .map_err(create_project_challenge_error)?;
        let user = command.project_scope.owner_user_id.as_ref();
        let user: [&(dyn ToSql + Sync); 1] = [&user];
        // The results come in the order of the statements, so the first problem is the answer.
        let (begun, scoped, proof, claimed) = Box::pin(async {
            tokio::join!(
                biased;
                client.batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE"),
                client.execute(
                    "SELECT set_config('storyos.user_id', $1, true)",
                    &user,
                ),
                require_release1_storage_activation_proof_on(&client),
                claim_create_project_key(&client, command),
            )
        })
        .await;
        let key = begun
            .map_err(create_project_database_error)
            .and_then(|()| scoped.map_err(create_project_database_error))
            .and_then(|_| proof.map_err(|error| CreateProjectError::Unavailable(Box::new(error))))
            .and(claimed);
        let settled = match key {
            Ok(KeyState::FirstUse) => persist_create_project(&client, command).await,
            Ok(KeyState::Settled { receipt_id }) => {
                client
                    .batch_execute("ROLLBACK")
                    .await
                    .map_err(create_project_database_error)?;
                return read_create_project_settlement(&client, command, &receipt_id).await;
            }
            Ok(KeyState::InProgress | KeyState::Closed) => Err(CreateProjectError::BindingConflict),
            Err(error) => Err(error),
        };
        match settled {
            Ok(settlement) => {
                client
                    .batch_execute("COMMIT")
                    .await
                    .map_err(create_project_database_error)?;
                Ok(settlement)
            }
            Err(error) => {
                let _rollback = client.batch_execute("ROLLBACK").await;
                Err(error)
            }
        }
    }
}

/// Claims the key of one Create Project, as `claim_key` does. The key of this command has a table of
/// its own, because no Project exists yet. A Project ID that another key has gives no row.
async fn claim_create_project_key(
    client: &crate::statement_cache::Client,
    command: &CreateProjectCommand,
) -> Result<KeyState, CreateProjectError> {
    let binding = &command.challenge_binding;
    let key: [&(dyn ToSql + Sync); 5] = [
        &binding.owner_user_id.as_ref(),
        &binding.idempotency_key,
        &binding.prospective_project_id.as_ref(),
        &binding.create_input_digest,
        &binding.canonical_command_digest,
    ];
    let (written, row) = tokio::join!(
        biased;
        client.execute(
            "INSERT INTO storyos.create_project_idempotency
               (user_id, idempotency_key, prospective_project_id, create_input_digest,
                canonical_command_digest)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5)
             ON CONFLICT DO NOTHING",
            &key,
        ),
        client.query_opt(
            "SELECT canonical_command_digest, outcome_kind, result_reference
               FROM storyos.create_project_idempotency
              WHERE user_id = $1::text::uuid AND idempotency_key = $2::text::uuid
                FOR UPDATE",
            &key[..2],
        ),
    );
    written.map_err(create_project_database_error)?;
    let row = row
        .map_err(create_project_database_error)?
        .ok_or(CreateProjectError::ExistingProject)?;
    if row.get::<_, String>(/*idx*/ 0) != binding.canonical_command_digest {
        return Err(CreateProjectError::BindingConflict);
    }
    key_state(row.get(/*idx*/ 1), row.get(/*idx*/ 2))
        .map_err(|error| CreateProjectError::Unavailable(Box::new(error)))
}

async fn persist_create_project(
    client: &crate::statement_cache::Client,
    command: &CreateProjectCommand,
) -> Result<CreateProjectSettlement, CreateProjectError> {
    set_challenge_scope_on_client(client, &command.project_scope)
        .await
        .map_err(create_project_challenge_error)?;
    let exists = client
        .query_one(
            "SELECT EXISTS (
               SELECT 1 FROM storyos.projects
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
             )",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
            ],
        )
        .await
        .map_err(create_project_database_error)?
        .get::<_, bool>(0);
    let presence = if exists {
        storyos_core::ProjectPresence::Present
    } else {
        storyos_core::ProjectPresence::Absent
    };
    let first_titles = match storyos_core::create_project(presence, command.first_chapter.as_ref())
    {
        CreateProjectResult::ExistingProject => {
            return Err(CreateProjectError::ExistingProject);
        }
        CreateProjectResult::Empty => None,
        CreateProjectResult::FirstChapter(titles) => Some(titles),
    };
    let client_session_generation = command.client_binding.session_generation.to_string();
    client
        .execute(
            "INSERT INTO storyos.projects (owner_user_id, project_id, title, current_chapter_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3, NULL)",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.title,
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    let first_chapter_id = match first_titles {
        Some(titles) => Some(
            insert_first_chapter(client, &command.project_scope, titles)
                .await
                .map_err(|error| match error {
                    storyos_application::ProjectCommandError::Unavailable(source) => {
                        CreateProjectError::Unavailable(source)
                    }
                    other => CreateProjectError::Unavailable(Box::new(other)),
                })?,
        ),
        None => None,
    };
    client
        .execute(
            "INSERT INTO storyos.command_idempotency
               (owner_user_id, project_id, command_kind, idempotency_key,
                canonical_command_digest, outcome_kind)
             VALUES ($1::text::uuid, $2::text::uuid, 'createProject', $3::text::uuid, $4,
                     'in_progress')",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.challenge_binding.idempotency_key,
                &command.challenge_binding.canonical_command_digest,
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    client
        .execute(
            "INSERT INTO storyos.author_command_admissions
               (owner_user_id, project_id, author_command_admission_id, command_id,
                editor_session_id, client_session_binding_ref,
                client_session_generation, client_contract_revision, security_policy_revision,
                action_class, method, route_template, command_schema, command_kind,
                canonical_command_digest, idempotency_key, challenge_consumed_at,
                challenge_expires_at, correlation_id, chapter_object_id,
                expected_authoritative_revision_id, expected_proposal_head_revision_ids,
                target_refs, observed_ownership_partition, editor_contract_revision,
                undo_group_id, completed_intent_record_id, local_intent_sequence, command_payload)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     NULL, $5, $6::text::numeric, $7, $8,
                     'explicit_project_command', $9, $10, $11, 'createProject',
                     $12, $13::text::uuid, NULL, NULL, $14::text::uuid, NULL, NULL,
                     '{}'::uuid[], '{}'::text[], NULL, $7, NULL, NULL, NULL,
                     convert_from($15::bytea, 'UTF8')::jsonb)",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.ids.author_command_admission_id,
                &command.ids.command_id,
                &command.client_binding.binding_ref,
                &client_session_generation,
                &command.client_binding.client_contract_revision,
                &command.client_binding.security_policy_revision,
                &command.challenge_binding.method,
                &command.challenge_binding.route_template,
                &command.challenge_binding.command_schema,
                &command.challenge_binding.canonical_command_digest,
                &command.challenge_binding.idempotency_key,
                &command.correlation_id,
                &command.canonical_command_bytes.as_slice(),
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    let receipt_created_at = client
        .query_one(
            "INSERT INTO storyos.domain_receipts
               (owner_user_id, project_id, receipt_id, author_command_admission_id,
                command_id, command_kind, command_digest, idempotency_key, producer_cause,
                expected_heads, prior_heads, resulting_heads, authoritative_revision_ids,
                proposal_revision_ids, authoritative_commit_ids, draft_artifact_refs,
                artifact_lifecycle_event_refs, condition_refs, result_kind, result_payload)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, 'createProject', $6, $7::text::uuid,
                     'author_command_admission', '{}'::uuid[], '{}'::uuid[], '{}'::uuid[],
                     '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '{}'::text[], '{}'::text[],
                     '{}'::text[], 'authoritative_applied', '{}'::jsonb)
          RETURNING to_char(created_at AT TIME ZONE 'UTC',
                            'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.ids.receipt_id,
                &command.ids.author_command_admission_id,
                &command.ids.command_id,
                &command.challenge_binding.canonical_command_digest,
                &command.challenge_binding.idempotency_key,
            ],
        )
        .await
        .map_err(create_project_database_error)?
        .get::<_, String>(0);
    client
        .execute(
            "INSERT INTO storyos.author_command_admission_settlements
               (owner_user_id, project_id, author_command_admission_id, settlement_kind, receipt_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid,
                     'receipt_settled', $4::text::uuid)",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.ids.author_command_admission_id,
                &command.ids.receipt_id,
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    let activity_position = client
        .query_one(
            "INSERT INTO storyos.scope_counters
               (owner_user_id, project_id, project_activity_position)
             VALUES ($1::text::uuid, $2::text::uuid, 1)
             RETURNING project_activity_position::text",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
            ],
        )
        .await
        .map_err(create_project_database_error)?
        .get::<_, String>(0)
        .parse::<u64>()
        .map_err(|error| CreateProjectError::Unavailable(Box::new(error)))?;
    let activity_event_id = Uuid::now_v7().to_string();
    let payload = project_created_payload(&command.title, first_chapter_id.as_ref()).to_string();
    client
        .execute(
            "INSERT INTO storyos.project_activity_event_payloads
               (owner_user_id, project_id, project_activity_position, project_activity_event_id,
                event_kind, receipt_id, receipt_result_kind, payload)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4::text::uuid,
                     'project_created', $5::text::uuid, 'authoritative_applied', $6::text::jsonb)",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &activity_position.to_string(),
                &activity_event_id,
                &command.ids.receipt_id,
                &payload,
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    crate::snapshot::persist_canonical_snapshot(
        client,
        &command.project_scope,
        &Uuid::now_v7().to_string(),
        activity_position,
    )
    .await
    .map_err(create_project_database_error)?;
    let command_settled = client
        .execute(
            "UPDATE storyos.command_idempotency
                SET outcome_kind = 'settled', result_reference = $3
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = 'createProject' AND idempotency_key = $4::text::uuid",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &command.ids.receipt_id,
                &command.challenge_binding.idempotency_key,
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    let settled = client
        .execute(
            "UPDATE storyos.create_project_idempotency
                SET outcome_kind = 'settled', result_reference = $3
              WHERE user_id = $1::text::uuid AND idempotency_key = $2::text::uuid",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.challenge_binding.idempotency_key,
                &command.ids.receipt_id,
            ],
        )
        .await
        .map_err(create_project_database_error)?;
    if (command_settled, settled) != (1, 1) {
        return Err(CreateProjectError::Unavailable(
            "the key of a new Project did not settle".into(),
        ));
    }
    Ok(CreateProjectSettlement {
        ids: command.ids.clone(),
        title: command.title.clone(),
        first_chapter_id,
        receipt_created_at,
        project_activity_position: activity_position,
        project_activity_event_id: activity_event_id,
    })
}

async fn read_create_project_settlement(
    client: &PooledClient,
    command: &CreateProjectCommand,
    receipt_id: &str,
) -> Result<CreateProjectSettlement, CreateProjectError> {
    client
        .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await
        .map_err(create_project_database_error)?;
    let result = async {
        set_challenge_scope_on_client(client, &command.project_scope)
            .await
            .map_err(create_project_challenge_error)?;
        let row = client
            .query_opt(
                "SELECT receipt.command_id::text,
                        receipt.author_command_admission_id::text,
                        receipt.receipt_id::text,
                        to_char(receipt.created_at AT TIME ZONE 'UTC',
                                'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                        payload.payload::text,
                        payload.project_activity_position::text,
                        payload.project_activity_event_id::text
                   FROM storyos.domain_receipts AS receipt
                   JOIN storyos.projects AS project
                     ON (project.owner_user_id, project.project_id) =
                        (receipt.owner_user_id, receipt.project_id)
                   JOIN storyos.author_command_admission_settlements AS settlement
                     ON (settlement.owner_user_id, settlement.project_id,
                         settlement.author_command_admission_id, settlement.receipt_id) =
                        (receipt.owner_user_id, receipt.project_id,
                         receipt.author_command_admission_id, receipt.receipt_id)
                   JOIN storyos.create_project_idempotency AS idempotency
                     ON (idempotency.user_id, idempotency.idempotency_key,
                         idempotency.result_reference) =
                        (receipt.owner_user_id, receipt.idempotency_key, receipt.receipt_id::text)
                   JOIN storyos.project_activity_event_payloads AS payload
                     ON (payload.owner_user_id, payload.project_id, payload.receipt_id) =
                        (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
                  WHERE receipt.owner_user_id = $1::text::uuid
                    AND receipt.project_id = $2::text::uuid
                    AND receipt.receipt_id = $3::text::uuid
                    AND receipt.command_kind = 'createProject'
                    AND receipt.command_digest = $4
                    AND receipt.idempotency_key = $5::text::uuid
                    AND receipt.result_kind = 'authoritative_applied'
                    AND settlement.settlement_kind = 'receipt_settled'
                    AND idempotency.outcome_kind = 'settled'
                    AND payload.event_kind = 'project_created'",
                &[
                    &command.project_scope.owner_user_id.as_ref(),
                    &command.project_scope.project_id.as_ref(),
                    &receipt_id,
                    &command.challenge_binding.canonical_command_digest,
                    &command.challenge_binding.idempotency_key,
                ],
            )
            .await
            .map_err(create_project_database_error)?
            .ok_or(CreateProjectError::BindingConflict)?;
        let first_chapter_id = read_project_created_payload(&row.get::<_, String>(4), command)?;
        Ok(CreateProjectSettlement {
            ids: AuthorCommandAdmissionIds {
                command_id: row.get(0),
                author_command_admission_id: row.get(1),
                receipt_id: row.get(2),
            },
            receipt_created_at: row.get(3),
            title: command.title.clone(),
            first_chapter_id,
            project_activity_position: row
                .get::<_, String>(5)
                .parse::<u64>()
                .map_err(|error| CreateProjectError::Unavailable(Box::new(error)))?,
            project_activity_event_id: row.get(6),
        })
    }
    .await;
    match &result {
        Ok(_) => client
            .batch_execute("COMMIT")
            .await
            .map_err(create_project_database_error)?,
        Err(_) => {
            let _rollback = client.batch_execute("ROLLBACK").await;
        }
    }
    result
}

fn create_project_challenge_error(error: ProjectCommandChallengeError) -> CreateProjectError {
    CreateProjectError::Unavailable(Box::new(error))
}

fn create_project_database_error(error: tokio_postgres::Error) -> CreateProjectError {
    CreateProjectError::Unavailable(Box::new(error))
}
