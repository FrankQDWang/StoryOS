//! PostgreSQL implementation of StoryOS Application ports.

#[cfg(test)]
mod shared_tests;

#[cfg(test)]
#[path = "author_edit_outcome_tests.rs"]
mod author_edit_outcome_tests;

#[cfg(test)]
#[path = "create_project_challenge_tests.rs"]
mod create_project_challenge_tests;

#[cfg(test)]
#[path = "postgres_test_lock_tests.rs"]
mod postgres_test_lock_tests;
#[cfg(test)]
#[path = "run_wake_notification_tests.rs"]
mod run_wake_notification_tests;
#[cfg(test)]
#[path = "work_wake_notification_tests.rs"]
mod work_wake_notification_tests;
#[cfg(test)]
#[path = "work_wake_schedule_tests.rs"]
mod work_wake_schedule_tests;

#[cfg(test)]
#[path = "closed_list_domain_tests.rs"]
mod closed_list_domain_tests;

#[cfg(test)]
#[path = "persistence_catalog_tests.rs"]
mod persistence_catalog_tests;

#[cfg(test)]
#[path = "create_project_tests.rs"]
mod create_project_tests;

#[cfg(test)]
#[path = "recovery_visibility_proof_tests.rs"]
mod recovery_visibility_proof_tests;

#[cfg(test)]
#[path = "each_editor_session_writes_migration_tests.rs"]
mod each_editor_session_writes_migration_tests;

#[cfg(test)]
#[path = "agent_run_version_of_migration_tests.rs"]
mod agent_run_version_of_migration_tests;

#[cfg(test)]
#[path = "proposal_superseding_run_migration_tests.rs"]
mod proposal_superseding_run_migration_tests;

#[cfg(test)]
#[path = "project_settings_tests.rs"]
mod project_settings_tests;

#[cfg(test)]
#[path = "project_instruction_tests.rs"]
mod project_instruction_tests;

#[cfg(test)]
#[path = "instruction_binding_tests.rs"]
mod instruction_binding_tests;

#[cfg(test)]
#[path = "create_agent_run_tests.rs"]
mod create_agent_run_tests;

#[cfg(test)]
#[path = "create_structure_tests.rs"]
mod create_structure_tests;

#[cfg(test)]
#[path = "create_volume_authority_tests.rs"]
mod create_volume_authority_tests;

#[cfg(test)]
#[path = "structural_authority_schema_tests.rs"]
mod structural_authority_schema_tests;

#[cfg(test)]
#[path = "update_structure_tests.rs"]
mod update_structure_tests;

#[cfg(test)]
#[path = "update_chapter_rank_batch_tests.rs"]
mod update_chapter_rank_batch_tests;

#[cfg(test)]
#[path = "update_volume_rank_batch_tests.rs"]
mod update_volume_rank_batch_tests;

#[cfg(test)]
#[path = "update_volume_storage_order_tests.rs"]
mod update_volume_storage_order_tests;

#[cfg(test)]
#[path = "numeric_tree_order_tests.rs"]
mod numeric_tree_order_tests;

#[cfg(test)]
#[path = "delete_structure_tests.rs"]
mod delete_structure_tests;

#[cfg(test)]
#[path = "set_current_chapter_authority_tests.rs"]
mod set_current_chapter_authority_tests;

#[cfg(test)]
#[path = "stored_item_readers_tests.rs"]
mod stored_item_readers_tests;

mod accept_proposal;
mod acceptance_refusal;
mod admitted_proposal_target;
mod agent_run_abort;
mod agent_run_attempt;
mod agent_run_before_request;
mod agent_run_compaction;
mod agent_run_continuation;
mod agent_run_control;
mod agent_run_create_dispatch;
mod agent_run_current_candidate;
mod agent_run_current_chapter;
mod agent_run_dispatch;
mod agent_run_expiry;
mod agent_run_final_answer;
mod agent_run_finish_rule;
mod agent_run_give_way;
mod agent_run_host_tool;
mod agent_run_hybrid_search;
mod agent_run_lease;
mod agent_run_load_skill;
mod agent_run_memory_uses;
mod agent_run_observation;
mod agent_run_output_calls;
mod agent_run_path;
mod agent_run_preview;
mod agent_run_prior_response;
mod agent_run_propose_edit;
mod agent_run_read_chapter;
mod agent_run_read_memory_entry;
mod agent_run_read_skill_resource;
mod agent_run_read_tool_result;
mod agent_run_record_observations;
mod agent_run_recovery;
mod agent_run_response_decision;
mod agent_run_results;
mod agent_run_retrieval;
mod agent_run_retrieval_dispatch;
mod agent_run_search_manuscript;
mod agent_run_search_memory;
mod agent_run_skill_uses;
mod agent_run_steering;
mod agent_run_submit_research;
mod agent_run_successor;
mod agent_run_successor_dispatch;
mod agent_run_tool_authority;
mod agent_run_tool_call;
mod agent_run_tool_context;
mod agent_run_tool_dispatch;
mod agent_run_tool_exposure;
mod agent_run_tool_probe;
mod agent_run_tool_recovery;
mod agent_run_tool_result;
mod agent_run_tool_uses;
mod agent_run_work;
mod agent_run_write_memory;
mod author_edit;
mod author_edit_admission_recovery;
mod author_edit_outcome;
mod author_edit_proposal;
mod cancel_agent_run;
mod chapter_capture_schedule;
mod chapter_query;
mod command_replay;
mod command_response_assistance;
mod command_response_project;
mod command_sequence;
mod connection_cause;
mod connection_pool;
mod create_agent_run;
mod create_chapter;
mod create_project;
mod create_project_challenge;
mod create_volume;
mod current_producer_withdrawal;
mod database_url;
mod delete_chapter;
mod delete_memory_entry;
mod delete_project;
mod delete_volume;
mod editor_session;
mod editor_session_acknowledgement;
mod embedding_attempt;
mod export_work;
mod get_proposal;
mod intent_pass;
mod list_projects;
mod listener_connection;
mod manuscript_block;
mod manuscript_search;
mod manuscript_tree;
mod memory_capture;
mod memory_consolidation;
mod memory_consolidation_versions;
mod memory_entries;
mod memory_entry_list;
mod memory_observation_return;
mod memory_work_schedule;
mod model_attempt_items;
mod model_attempt_record;
mod model_registration;
mod open_block_proposal;
mod open_blocks;
mod open_proposal_list;
mod ordinary_passage_targets;
mod passage_collection;
mod passage_index_work;
mod passage_ranking;
mod passage_vectors;
mod pause_agent_run;
mod pinned_export_source;
mod postgres_tls;
mod project_archive_build;
mod project_command_challenge_issue;
mod project_conversations;
mod project_destination_binding;
mod project_embedding_binding;
mod project_export;
mod project_export_work;
mod project_research_binding;
mod proposal_decision;
mod prose_change_location_read;
mod provider_evidence;
mod readable_export;
mod readable_export_work;
mod reject_proposal_operations;
mod selection_references;
mod set_current_chapter;
mod skill_package_snapshot;
mod snapshot;
mod statement_cache;
mod steer_agent_run;
mod storage_activation;
mod storage_activation_proof;
mod storage_empty_check;
mod storage_ledger;
mod stream_proposal_generation;
mod structural_authority_settlement;
mod subrun;
mod subrun_read;
mod tool_registration;
mod undo_compensation;
mod undo_frontier;
mod undo_latest_author_action;
mod update_chapter;
mod update_memory_entry;
mod update_project;
mod update_project_assistance;
mod update_project_instruction;
mod update_volume;
mod validation_history;
mod volume_storage_order;
mod withdraw_proposal;

use std::sync::Arc;
use std::time::Duration;

pub use connection_pool::MaxConnections;
use connection_pool::{ConnectionPool, PooledClient};
use storyos_application::{
    ChallengeRateClass, Chapter, ChapterId, OpenedProject, Project, ProjectCommandChallengeBinding,
    ProjectCommandChallengeError, ProjectCommandChallengeTransaction, ProjectCommandChallengeUse,
    ProjectId, ProjectReadError, ProjectReader, ProjectScope, RevisionId,
};

pub use create_agent_run::{AgentTraceSummary, TurnRequest};
pub use database_url::{DatabaseUrlRefusal, check_database_url};
pub use listener_connection::{
    ListenFailure, ListenerChannel, Liveness, RUN_CHANNEL, WORK_CHANNEL, WakeChannel, WakeSignal,
    listen_command, start_listener_connection, start_work_listener,
};
pub use storage_activation::{
    StorageActivation, StorageActivationError, activate_release1_storage,
};
pub use storage_activation_proof::{
    StorageActivationProofError, require_release1_storage_activation_proof,
};

/// Returns the SQLSTATE code of a PostgreSQL error, for the Diagnostic Projection (ADR 0047).
pub fn sql_state(error: &(dyn std::error::Error + 'static)) -> Option<String> {
    let code = error.downcast_ref::<tokio_postgres::Error>()?.code()?;
    Some(code.code().to_owned())
}

/// The `storyos_runtime` store. Clones share one connection pool.
#[derive(Clone, Debug)]
pub struct PostgresProjectReader {
    pool: Arc<ConnectionPool>,
    challenge_rate_clock_unix_seconds: Option<i64>,
    readable_export_lease_ttl: Duration,
    /// The Embedding Registration of the deployment, or `None` when the deployment has no
    /// embedding configuration (ADR 0095).
    embedding_registration: Option<&'static storyos_core::EmbeddingRegistration>,
}

/// One Project command attempt's transaction; drop without `commit` or `rollback` rolls back.
pub struct PostgresProjectCommandTransaction {
    client: PooledClient,
}

impl PostgresProjectCommandTransaction {
    pub async fn commit(self) -> Result<(), ProjectCommandChallengeError> {
        self.client
            .batch_execute("COMMIT")
            .await
            .map_err(challenge_error)
    }

    pub async fn rollback(self) -> Result<(), ProjectCommandChallengeError> {
        self.client
            .batch_execute("ROLLBACK")
            .await
            .map_err(challenge_error)
    }
}

impl ProjectCommandChallengeTransaction for PostgresProjectCommandTransaction {
    async fn consume(
        &mut self,
        binding: &ProjectCommandChallengeBinding,
        nonce_digest: &str,
    ) -> Result<ProjectCommandChallengeUse, ProjectCommandChallengeError> {
        let challenge_use = self.read_challenge(binding, nonce_digest).await?;
        if let ProjectCommandChallengeUse::FirstUse = challenge_use {
            self.mark_consumed(binding).await?;
        }
        Ok(challenge_use)
    }
}

impl PostgresProjectCommandTransaction {
    /// Reads the Command Challenge and its fence under their locks, and gives the use of the
    /// Challenge. A first use stays unconsumed until `mark_consumed`.
    pub(crate) async fn read_challenge(
        &self,
        binding: &ProjectCommandChallengeBinding,
        nonce_digest: &str,
    ) -> Result<ProjectCommandChallengeUse, ProjectCommandChallengeError> {
        let client_session_generation = binding.client_session_generation.to_string();
        let row = self
            .client
            .query_opt(
                "SELECT challenge.client_session_binding_digest,
                        challenge.client_session_generation::text,
                        challenge.client_contract_revision, challenge.security_policy_revision,
                        challenge.limit_profile_revision, challenge.challenge_rate_policy_revision,
                        challenge.method,
                        challenge.route_template, challenge.command_schema,
                        challenge.canonical_command_digest, challenge.nonce_digest,
                        challenge.expires_at > clock_timestamp(), challenge.consumed_at IS NOT NULL,
                        idempotency.outcome_kind, idempotency.result_reference
                 FROM storyos.project_command_challenges AS challenge
                 JOIN storyos.command_idempotency AS idempotency USING
                   (owner_user_id, project_id, command_kind, idempotency_key)
                 WHERE challenge.owner_user_id = $1::text::uuid AND challenge.project_id = $2::text::uuid
                   AND challenge.command_kind = $3 AND challenge.idempotency_key = $4::text::uuid
                 FOR UPDATE OF challenge, idempotency",
                &[&binding.project_scope.owner_user_id.as_ref(), &binding.project_scope.project_id.as_ref(),
                  &binding.command_kind, &binding.idempotency_key],
            )
            .await
            .map_err(challenge_error)?
            .ok_or(ProjectCommandChallengeError::InvalidOrExpired)?;
        let exact = row.get::<_, String>(0) == binding.client_session_binding_digest
            && row.get::<_, String>(1) == client_session_generation
            && row.get::<_, String>(2) == binding.client_contract_revision
            && row.get::<_, String>(3) == binding.security_policy_revision
            && row.get::<_, String>(4) == binding.limit_profile_revision
            && [
                &binding.challenge_rate_policy_revision,
                &row.get::<_, String>(5),
            ]
            .into_iter()
            .all(|revision| {
                ChallengeRateClass::accepting(&binding.command_kind, revision).is_some()
            })
            && row.get::<_, String>(6) == binding.method
            && row.get::<_, String>(7) == binding.route_template
            && row.get::<_, String>(8) == binding.command_schema
            && row.get::<_, String>(9) == binding.canonical_command_digest
            && row.get::<_, String>(10) == nonce_digest;
        let unexpired = row.get::<_, bool>(11);
        let consumed = row.get::<_, bool>(12);
        if !exact || !consumed && !unexpired {
            return Err(ProjectCommandChallengeError::InvalidOrExpired);
        }
        let outcome = row.get::<_, String>(13);
        let result_reference = row.get::<_, Option<String>>(14);
        let use_result = if !consumed {
            ProjectCommandChallengeUse::FirstUse
        } else if outcome == "settled" {
            ProjectCommandChallengeUse::ExactRetrySettled {
                result_reference: result_reference
                    .ok_or(ProjectCommandChallengeError::InvalidOrExpired)?,
            }
        } else {
            ProjectCommandChallengeUse::ExactRetryInProgress
        };
        Ok(use_result)
    }

    /// Marks the Command Challenge of a first use consumed and its fence `in_progress`.
    pub(crate) async fn mark_consumed(
        &self,
        binding: &ProjectCommandChallengeBinding,
    ) -> Result<(), ProjectCommandChallengeError> {
        let key: [&(dyn tokio_postgres::types::ToSql + Sync); 4] = [
            &binding.project_scope.owner_user_id.as_ref(),
            &binding.project_scope.project_id.as_ref(),
            &binding.command_kind,
            &binding.idempotency_key,
        ];
        let (challenge, fence) = tokio::join!(
            biased;
            self.client.execute(
                "UPDATE storyos.project_command_challenges SET consumed_at = clock_timestamp()
                 WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                   AND command_kind = $3 AND idempotency_key = $4::text::uuid",
                &key,
            ),
            self.client.execute(
                "UPDATE storyos.command_idempotency SET outcome_kind = 'in_progress'
                 WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                   AND command_kind = $3 AND idempotency_key = $4::text::uuid",
                &key,
            ),
        );
        challenge.map_err(challenge_error)?;
        fence.map_err(challenge_error)?;
        Ok(())
    }
}

impl PostgresProjectReader {
    async fn begin_serializable_project_command_transaction(
        &self,
        scope: &ProjectScope,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        let client = self.connect_challenge().await?;
        self.scope_command_transaction(
            &client,
            client.batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE"),
            scope,
        )
        .await?;
        Ok(PostgresProjectCommandTransaction { client })
    }

    pub async fn begin_project_command_transaction(
        &self,
        scope: &ProjectScope,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        let client = self.connect_challenge().await?;
        self.scope_command_transaction(&client, client.batch_execute("BEGIN"), scope)
            .await?;
        Ok(PostgresProjectCommandTransaction { client })
    }

    /// Sends the `begin` of a Project command transaction together with its settings. A
    /// `set_config` with `is_local` has no effect when the `BEGIN` before it failed.
    async fn scope_command_transaction(
        &self,
        client: &PooledClient,
        begin: impl Future<Output = Result<(), tokio_postgres::Error>>,
        scope: &ProjectScope,
    ) -> Result<(), ProjectCommandChallengeError> {
        // A boxed group keeps the future of each transaction start small on the stack.
        let (begun, scoped, registered) = Box::pin(async {
            tokio::join!(
                biased;
                begin,
                set_challenge_scope_on_client(client, scope),
                self.set_embedding_registration(client),
            )
        })
        .await;
        begun.map_err(challenge_error)?;
        scoped?;
        registered
    }

    async fn connect_challenge(&self) -> Result<PooledClient, ProjectCommandChallengeError> {
        self.pool.checkout().await.map_err(challenge_error)
    }
}

async fn set_challenge_scope_on_client(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
) -> Result<(), ProjectCommandChallengeError> {
    client
        .execute(
            "SELECT set_config('storyos.user_id', $1, true),
                set_config('storyos.owner_user_id', $1, true),
                set_config('storyos.project_id', $2, true)",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map(|_| ())
        .map_err(challenge_error)
}

fn challenge_error(source: tokio_postgres::Error) -> ProjectCommandChallengeError {
    ProjectCommandChallengeError::Unavailable(Box::new(source))
}

impl PostgresProjectReader {
    pub fn new(database_url: impl Into<String>) -> Self {
        Self {
            pool: Arc::new(ConnectionPool::new(database_url.into())),
            challenge_rate_clock_unix_seconds: None,
            readable_export_lease_ttl: Duration::from_secs(30),
            embedding_registration: None,
        }
    }

    /// The Embedding Registration of the deployment. Each Project command transaction has its
    /// revision in the transaction setting `storyos.embedding_registration`, and the Tool
    /// Exposure, the hybrid search, and the marks of the passage index work read it there.
    pub fn with_embedding_registration(
        mut self,
        registration: Option<&'static storyos_core::EmbeddingRegistration>,
    ) -> Self {
        self.embedding_registration = registration;
        self
    }

    /// Sets the transaction setting of the deployment Embedding Registration. With no
    /// Registration, the setting stays empty.
    async fn set_embedding_registration(
        &self,
        client: &PooledClient,
    ) -> Result<(), ProjectCommandChallengeError> {
        let Some(registration) = self.embedding_registration else {
            return Ok(());
        };
        client
            .execute(
                "SELECT set_config('storyos.embedding_registration', $1, true)",
                &[&registration.revision],
            )
            .await
            .map(|_| ())
            .map_err(challenge_error)
    }

    /// Gives the pool of the store `maximum` connections in place of the default (ADR 0114).
    pub fn with_max_connections(mut self, maximum: MaxConnections) -> Self {
        self.pool = Arc::new(self.pool.with_maximum(maximum));
        self
    }

    pub fn with_readable_export_lease_ttl(mut self, ttl: Duration) -> Self {
        self.readable_export_lease_ttl = ttl;
        self
    }

    /// Read the Release 1 Storage Activation proof on a pooled connection (ADR 0020).
    pub async fn require_release1_storage_activation_proof(
        &self,
    ) -> Result<(), StorageActivationProofError> {
        let client = self
            .pool
            .checkout()
            .await
            .map_err(storage_activation_proof::unavailable)?;
        storage_activation_proof::require_release1_storage_activation_proof_on(&client).await
    }

    pub(crate) async fn connect(&self) -> Result<PooledClient, ProjectReadError> {
        self.pool.checkout().await.map_err(read_error)
    }
}

impl ProjectReader for PostgresProjectReader {
    async fn read_project(
        &self,
        scope: &ProjectScope,
    ) -> Result<Option<OpenedProject>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let project = transaction
            .query_opt(
                "SELECT project_id::text, title, current_chapter_id::text, paragraph_first_line, \
                 revision::text \
                 FROM storyos.projects \
                 WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
                &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
            )
            .await
            .map_err(read_error)?
            .map(|row| {
                Ok::<_, ProjectReadError>(OpenedProject {
                    project: Project {
                        project_id: ProjectId::new(row.get::<_, String>(0)),
                        title: row.get(1),
                        current_chapter_id: row.get::<_, Option<String>>(2).map(ChapterId::new),
                    },
                    revision: row
                        .get::<_, String>(4)
                        .parse()
                        .map_err(ProjectReadError::unavailable)?,
                    paragraph_first_line: manuscript_block::first_line_from_text(row.get(3))
                        .ok_or_else(|| {
                            ProjectReadError::unavailable(std::io::Error::other(
                                "unknown paragraph_first_line of a Project",
                            ))
                        })?,
                })
            })
            .transpose()?;
        transaction.commit().await.map_err(read_error)?;
        Ok(project)
    }

    async fn read_chapter(
        &self,
        scope: &ProjectScope,
        chapter_id: &ChapterId,
    ) -> Result<Option<Chapter>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let row = transaction
            .query_opt(
                "SELECT object.manuscript_object_id::text, object.title, \
                        revision.revision_id::text, convert_from(payload.canonical_bytes, 'UTF8'), \
                        COALESCE(counters.project_activity_position, 0)::text \
                 FROM storyos.manuscript_objects AS object \
                 JOIN storyos.projects AS project \
                   ON (project.owner_user_id, project.project_id, project.current_chapter_id) = \
                      (object.owner_user_id, object.project_id, object.manuscript_object_id) \
                 JOIN storyos.authoritative_heads AS head \
                   ON (head.owner_user_id, head.project_id, head.manuscript_object_id) = \
                      (object.owner_user_id, object.project_id, object.manuscript_object_id) \
                 JOIN storyos.authoritative_revisions AS revision \
                   ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id, revision.revision_id) = \
                      (head.owner_user_id, head.project_id, head.manuscript_object_id, head.current_revision_id) \
                 JOIN storyos.authoritative_payloads AS payload \
                   ON (payload.owner_user_id, payload.project_id, payload.payload_id) = \
                      (revision.owner_user_id, revision.project_id, revision.payload_id) \
                 LEFT JOIN storyos.scope_counters AS counters \
                   ON (counters.owner_user_id, counters.project_id) = \
                      (object.owner_user_id, object.project_id) \
                 WHERE object.owner_user_id = $1::text::uuid AND object.project_id = $2::text::uuid \
                   AND object.manuscript_object_id = $3::text::uuid AND object.object_kind = 'chapter'",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &chapter_id.as_ref(),
                ],
            )
            .await
            .map_err(read_error)?;
        let chapter = match row {
            None => None,
            Some(row) => {
                let chapter_id = ChapterId::new(row.get::<_, String>(0));
                let title = row.get(1);
                let revision_id = RevisionId::new(row.get::<_, String>(2));
                let stored: String = row.get(3);
                let project_activity_position = row
                    .get::<_, String>(4)
                    .parse()
                    .map_err(ProjectReadError::unavailable)?;
                let blocks = crate::manuscript_block::load_or_upgrade_blocks(
                    &transaction,
                    scope.owner_user_id.as_ref(),
                    scope.project_id.as_ref(),
                    chapter_id.as_ref(),
                    revision_id.as_ref(),
                    &stored,
                )
                .await
                .map_err(read_error)?;
                Some(Chapter {
                    chapter_id,
                    title,
                    revision_id,
                    body: crate::manuscript_block::display_body_from_stored(&stored, &blocks),
                    blocks,
                    project_activity_position,
                })
            }
        };
        transaction.commit().await.map_err(read_error)?;
        Ok(chapter)
    }

    async fn read_project_assistance(
        &self,
        scope: &ProjectScope,
    ) -> Result<Option<storyos_application::ProjectAssistanceRecord>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let assistance =
            crate::update_project_assistance::read_assistance_record(&transaction, scope).await?;
        transaction.commit().await.map_err(read_error)?;
        Ok(assistance)
    }

    async fn read_project_instruction(
        &self,
        scope: &ProjectScope,
    ) -> Result<Option<storyos_application::ProjectInstructionRevision>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let instruction =
            crate::update_project_instruction::read_current_revision(&transaction, scope).await?;
        transaction.commit().await.map_err(read_error)?;
        Ok(instruction)
    }
}

async fn set_scope(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
) -> Result<(), ProjectReadError> {
    client
        .execute(
            "SELECT set_config('storyos.user_id', $1, true), \
             set_config('storyos.owner_user_id', $1, true), \
             set_config('storyos.project_id', $2, true)",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map(|_| ())
        .map_err(read_error)
}

pub(crate) fn read_error(source: tokio_postgres::Error) -> ProjectReadError {
    ProjectReadError::unavailable(source)
}

mod candidate_revision_target;
mod grow_block_proposal;
mod joinable_blocks;
mod research_artifact;
mod research_artifact_decision;
mod research_source;
mod revise_candidate_generation;
