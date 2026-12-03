//! PostgreSQL implementation of StoryOS Application ports.

#[cfg(test)]
#[path = "project_command_challenge_project_proof_tests.rs"]
mod project_command_challenge_project_proof_tests;
#[cfg(test)]
#[path = "project_command_challenge_wait_tests.rs"]
mod project_command_challenge_wait_tests;
#[cfg(test)]
mod shared_tests;
#[cfg(test)]
#[path = "project_command_challenge_tests.rs"]
mod tests;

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

mod accept_proposal;
mod acceptance_refusal;
mod admitted_proposal_target;
mod agent_run_abort;
mod agent_run_attempt;
mod agent_run_compaction;
mod agent_run_continuation;
mod agent_run_control;
mod agent_run_create_dispatch;
mod agent_run_current_candidate;
mod agent_run_current_chapter;
mod agent_run_dispatch;
mod agent_run_expiry;
mod agent_run_finish_rule;
mod agent_run_give_way;
mod agent_run_host_tool;
mod agent_run_hybrid_search;
mod agent_run_lease;
mod agent_run_load_skill;
mod agent_run_manuscript_uses;
mod agent_run_observation;
mod agent_run_preview;
mod agent_run_prior_response;
mod agent_run_propose_edit;
mod agent_run_read_chapter;
mod agent_run_read_memory_entry;
mod agent_run_read_skill_resource;
mod agent_run_read_tool_result;
mod agent_run_record_observations;
mod agent_run_recovery;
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
mod delete_volume;
mod editor_session;
mod editor_session_acknowledgement;
mod embedding_attempt;
mod export_work;
mod get_proposal;
mod intent_pass;
mod list_projects;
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
mod model_registration;
mod open_block_proposal;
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
mod update_project;
mod update_project_assistance;
mod update_project_instruction;
mod update_volume;
mod validation_history;
mod volume_storage_order;
mod withdraw_proposal;

use std::sync::Arc;
use std::time::Duration;

use connection_pool::{ConnectionPool, PooledClient};
use storyos_application::{
    ChallengeRateClass, Chapter, ChapterId, IssueProjectCommandChallenge,
    PROJECT_COMMAND_CHALLENGE_RATE_WINDOW_SECONDS, Project, ProjectCommandChallenge,
    ProjectCommandChallengeBinding, ProjectCommandChallengeError, ProjectCommandChallengeStore,
    ProjectCommandChallengeTransaction, ProjectCommandChallengeUse, ProjectId, ProjectReadError,
    ProjectReader, ProjectScope, RevisionId,
};

pub use database_url::{DatabaseUrlRefusal, check_database_url};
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
    /// embedding configuration (ADR 0095 section 4).
    embedding_registration: Option<&'static storyos_core::EmbeddingRegistration>,
}

impl ProjectCommandChallengeStore for PostgresProjectReader {
    async fn issue(
        &self,
        request: &IssueProjectCommandChallenge,
    ) -> Result<ProjectCommandChallenge, ProjectCommandChallengeError> {
        let binding = &request.binding;
        let rate_class = ChallengeRateClass::accepting(
            &binding.command_kind,
            &binding.challenge_rate_policy_revision,
        )
        .ok_or(ProjectCommandChallengeError::BindingConflict)?;
        let client = self.connect_challenge().await?;
        // A `set_config` with `is_local` has no effect when the `BEGIN` before it failed.
        let (begun, scoped) = tokio::join!(
            biased;
            client.batch_execute("BEGIN"),
            set_challenge_scope_on_client(&client, &binding.project_scope),
        );
        begun.map_err(challenge_error)?;
        let issued = async {
            scoped?;
            issue_challenge(
                &client,
                request,
                rate_class,
                self.challenge_rate_clock_unix_seconds,
            )
            .await
        }
        .await;
        match issued {
            Ok(challenge) => {
                client
                    .batch_execute("COMMIT")
                    .await
                    .map_err(challenge_error)?;
                Ok(challenge)
            }
            Err(error) => {
                let _rollback = client.batch_execute("ROLLBACK").await;
                Err(error)
            }
        }
    }
}

/// The statements of one Command Challenge issue in the transaction of the caller. The statements
/// that do not need an earlier answer go together. Each `?` comes in the order of the statements,
/// so an error is the error of the statement that failed, not the 25P02 of a later statement.
async fn issue_challenge(
    client: &crate::statement_cache::Client,
    request: &IssueProjectCommandChallenge,
    rate_class: ChallengeRateClass,
    clock_unix_seconds: Option<i64>,
) -> Result<ProjectCommandChallenge, ProjectCommandChallengeError> {
    let binding = &request.binding;
    let client_session_generation = binding.client_session_generation.to_string();
    let key: [&(dyn tokio_postgres::types::ToSql + Sync); 4] = [
        &binding.project_scope.owner_user_id.as_ref(),
        &binding.project_scope.project_id.as_ref(),
        &binding.command_kind,
        &binding.idempotency_key,
    ];
    let idempotency = [
        key[0],
        key[1],
        key[2],
        key[3],
        &binding.canonical_command_digest,
    ];
    let (inserted_idempotency, digest) = tokio::join!(
        biased;
        client.execute(
            "INSERT INTO storyos.command_idempotency
               (owner_user_id, project_id, command_kind, idempotency_key, canonical_command_digest)
             VALUES ($1::text::uuid, $2::text::uuid, $3, $4::text::uuid, $5)
             ON CONFLICT DO NOTHING",
            &idempotency,
        ),
        client.query_one(
            "SELECT canonical_command_digest FROM storyos.command_idempotency
             WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
               AND command_kind = $3 AND idempotency_key = $4::text::uuid FOR UPDATE",
            &key,
        ),
    );
    let inserted_idempotency = inserted_idempotency.map_err(|error| {
        // The one foreign key of this row is the Project; its check ignores RLS.
        if error.code() == Some(&tokio_postgres::error::SqlState::FOREIGN_KEY_VIOLATION) {
            ProjectCommandChallengeError::MissingProject
        } else {
            challenge_error(error)
        }
    })? == 1;
    let digest: String = digest.map_err(challenge_error)?.get(0);
    if digest != binding.canonical_command_digest {
        return Err(ProjectCommandChallengeError::BindingConflict);
    }
    // A repeated request adds no count to the rate window.
    let rate_window_bucket = if inserted_idempotency {
        Some(check_challenge_rate_limit(client, binding, rate_class, clock_unix_seconds).await?)
    } else {
        None
    };
    let window_started_bucket = rate_window_bucket.unwrap_or_default();
    let window_seconds = PROJECT_COMMAND_CHALLENGE_RATE_WINDOW_SECONDS as i64;
    let challenge: [&(dyn tokio_postgres::types::ToSql + Sync); 17] = [
        key[0],
        key[1],
        key[2],
        key[3],
        &binding.client_session_binding_digest,
        &client_session_generation,
        &binding.client_contract_revision,
        &binding.security_policy_revision,
        &binding.limit_profile_revision,
        &binding.challenge_rate_policy_revision,
        &window_started_bucket,
        &window_seconds,
        &binding.method,
        &binding.route_template,
        &binding.command_schema,
        &binding.canonical_command_digest,
        &request.nonce_digest,
    ];
    let (counted, inserted_challenge, row) = tokio::join!(
        biased;
        async {
            match rate_window_bucket {
                Some(minute_bucket) => {
                    count_challenge_issue(client, binding, rate_class, minute_bucket).await
                }
                None => Ok(()),
            }
        },
        client.execute(
            "INSERT INTO storyos.project_command_challenges
               (owner_user_id, project_id, command_kind, idempotency_key,
                client_session_binding_digest, client_session_generation,
                client_contract_revision, security_policy_revision, limit_profile_revision,
                challenge_rate_policy_revision, challenge_rate_window_started_at,
                method, route_template, command_schema,
                canonical_command_digest, nonce_digest)
             VALUES ($1::text::uuid, $2::text::uuid, $3, $4::text::uuid,
                     $5, $6::text::numeric, $7, $8, $9, $10,
                     to_timestamp($11::bigint * $12::bigint),
                     $13, $14, $15, $16, $17)
             ON CONFLICT DO NOTHING",
            &challenge,
        ),
        client.query_one(
            "SELECT client_session_binding_digest, client_session_generation::text,
                    client_contract_revision, security_policy_revision, limit_profile_revision,
                    challenge_rate_policy_revision,
                    method, route_template, command_schema,
                    canonical_command_digest, nonce_digest,
                    to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
             FROM storyos.project_command_challenges
             WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
               AND command_kind = $3 AND idempotency_key = $4::text::uuid",
            &key,
        ),
    );
    counted?;
    inserted_challenge.map_err(challenge_error)?;
    let row = row.map_err(challenge_error)?;
    // A repeated request returns the original Challenge while its stored revision stays accepted.
    let stored_revision = row.get::<_, String>(/*idx*/ 5);
    let original_nonce = ChallengeRateClass::accepting(&binding.command_kind, &stored_revision)
        .and(request.nonce_for_revision(&stored_revision))
        .filter(|(_, nonce_digest)| row.get::<_, String>(/*idx*/ 10) == *nonce_digest);
    let exact = row.get::<_, String>(0) == binding.client_session_binding_digest
        && row.get::<_, String>(1) == client_session_generation
        && row.get::<_, String>(2) == binding.client_contract_revision
        && row.get::<_, String>(3) == binding.security_policy_revision
        && row.get::<_, String>(4) == binding.limit_profile_revision
        && row.get::<_, String>(6) == binding.method
        && row.get::<_, String>(7) == binding.route_template
        && row.get::<_, String>(8) == binding.command_schema
        && row.get::<_, String>(/*idx*/ 9) == binding.canonical_command_digest;
    let Some((nonce, _)) = original_nonce.filter(|_| exact) else {
        return Err(ProjectCommandChallengeError::BindingConflict);
    };
    Ok(ProjectCommandChallenge {
        nonce: nonce.to_owned(),
        expires_at: row.get::<_, String>(11),
    })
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
            self.client
                .execute(
                    "UPDATE storyos.project_command_challenges SET consumed_at = clock_timestamp()
                 WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                   AND command_kind = $3 AND idempotency_key = $4::text::uuid",
                    &[
                        &binding.project_scope.owner_user_id.as_ref(),
                        &binding.project_scope.project_id.as_ref(),
                        &binding.command_kind,
                        &binding.idempotency_key,
                    ],
                )
                .await
                .map_err(challenge_error)?;
            self.client
                .execute(
                    "UPDATE storyos.command_idempotency SET outcome_kind = 'in_progress'
                 WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                   AND command_kind = $3 AND idempotency_key = $4::text::uuid",
                    &[
                        &binding.project_scope.owner_user_id.as_ref(),
                        &binding.project_scope.project_id.as_ref(),
                        &binding.command_kind,
                        &binding.idempotency_key,
                    ],
                )
                .await
                .map_err(challenge_error)?;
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
}

impl PostgresProjectReader {
    async fn begin_serializable_project_command_transaction(
        &self,
        scope: &ProjectScope,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        let client = self.connect_challenge().await?;
        client
            .batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE")
            .await
            .map_err(challenge_error)?;
        set_challenge_scope_on_client(&client, scope).await?;
        self.set_embedding_registration(&client).await?;
        Ok(PostgresProjectCommandTransaction { client })
    }

    pub async fn begin_project_command_transaction(
        &self,
        scope: &ProjectScope,
    ) -> Result<PostgresProjectCommandTransaction, ProjectCommandChallengeError> {
        let client = self.connect_challenge().await?;
        client
            .batch_execute("BEGIN")
            .await
            .map_err(challenge_error)?;
        set_challenge_scope_on_client(&client, scope).await?;
        self.set_embedding_registration(&client).await?;
        Ok(PostgresProjectCommandTransaction { client })
    }

    async fn connect_challenge(&self) -> Result<PooledClient, ProjectCommandChallengeError> {
        self.pool.checkout().await.map_err(challenge_error)
    }
}

/// Locks the rate guard and the rate window of the client session, and refuses an issue over the
/// capacity of the window. Returns the minute bucket of the window; the caller counts the issue.
async fn check_challenge_rate_limit(
    client: &crate::statement_cache::Client,
    binding: &ProjectCommandChallengeBinding,
    rate_class: ChallengeRateClass,
    clock_unix_seconds: Option<i64>,
) -> Result<i64, ProjectCommandChallengeError> {
    let client_session_generation = binding.client_session_generation.to_string();
    let policy_revision = rate_class.policy_revision();
    let window_seconds = PROJECT_COMMAND_CHALLENGE_RATE_WINDOW_SECONDS as i64;
    let guard: [&(dyn tokio_postgres::types::ToSql + Sync); 4] = [
        &binding.project_scope.owner_user_id.as_ref(),
        &binding.project_scope.project_id.as_ref(),
        &client_session_generation,
        &policy_revision,
    ];
    let clock: [&(dyn tokio_postgres::types::ToSql + Sync); 2] =
        [&window_seconds, &clock_unix_seconds];
    let (inserted_guard, locked_guard, selected_clock) = tokio::join!(
        biased;
        client.execute(
            "INSERT INTO storyos.project_command_challenge_rate_guards
               (owner_user_id, project_id, client_session_generation, policy_revision)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4)
             ON CONFLICT DO NOTHING",
            &guard,
        ),
        client.query_one(
            "SELECT policy_revision
             FROM storyos.project_command_challenge_rate_guards
             WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
               AND client_session_generation = $3::text::numeric AND policy_revision = $4
             FOR UPDATE",
            &guard,
        ),
        client.query_one(
            "SELECT selected.unix_seconds,
                    selected.unix_seconds / $1::bigint AS minute_bucket
             FROM (
               SELECT coalesce(
                 $2::bigint,
                 floor(extract(epoch FROM clock_timestamp()))::bigint
               ) AS unix_seconds
             ) AS selected",
            &clock,
        ),
    );
    inserted_guard.map_err(challenge_error)?;
    locked_guard.map_err(challenge_error)?;
    let selected_clock = selected_clock.map_err(challenge_error)?;
    let selected_unix_seconds = selected_clock.get::<_, i64>(0);
    let minute_bucket = selected_clock.get::<_, i64>(1);
    let window = [
        guard[0],
        guard[1],
        guard[2],
        guard[3],
        &minute_bucket,
        &window_seconds,
    ];
    let (inserted_window, locked_window) = tokio::join!(
        biased;
        client.execute(
            "INSERT INTO storyos.project_command_challenge_rate_windows
               (owner_user_id, project_id, client_session_generation, policy_revision,
                window_started_at, issued_count)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4,
                     to_timestamp($5::bigint * $6::bigint), 0)
             ON CONFLICT DO NOTHING",
            &window,
        ),
        client.query_one(
            "SELECT issued_count
             FROM storyos.project_command_challenge_rate_windows
             WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
               AND client_session_generation = $3::text::numeric AND policy_revision = $4
               AND window_started_at = to_timestamp($5::bigint * $6::bigint)
             FOR UPDATE",
            &window,
        ),
    );
    inserted_window.map_err(challenge_error)?;
    let issued_count = locked_window.map_err(challenge_error)?.get::<_, i16>(0);
    if issued_count >= rate_class.capacity() {
        let retry_after_seconds = ((minute_bucket + 1) * window_seconds - selected_unix_seconds)
            .clamp(1, window_seconds) as u64;
        return Err(ProjectCommandChallengeError::RateLimited {
            retry_after_seconds,
        });
    }
    Ok(minute_bucket)
}

/// Counts one issue in the rate window that `check_challenge_rate_limit` locked.
async fn count_challenge_issue(
    client: &crate::statement_cache::Client,
    binding: &ProjectCommandChallengeBinding,
    rate_class: ChallengeRateClass,
    minute_bucket: i64,
) -> Result<(), ProjectCommandChallengeError> {
    client
        .execute(
            "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = issued_count + 1
             WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
               AND client_session_generation = $3::text::numeric AND policy_revision = $4
               AND window_started_at = to_timestamp($5::bigint * $6::bigint)",
            &[
                &binding.project_scope.owner_user_id.as_ref(),
                &binding.project_scope.project_id.as_ref(),
                &binding.client_session_generation.to_string(),
                &rate_class.policy_revision(),
                &minute_bucket,
                &(PROJECT_COMMAND_CHALLENGE_RATE_WINDOW_SECONDS as i64),
            ],
        )
        .await
        .map(|_| ())
        .map_err(challenge_error)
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
    ) -> Result<Option<Project>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let project = transaction
            .query_opt(
                "SELECT project_id::text, title, current_chapter_id::text \
                 FROM storyos.projects \
                 WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
                &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
            )
            .await
            .map_err(read_error)?
            .map(|row| Project {
                project_id: ProjectId::new(row.get::<_, String>(0)),
                title: row.get(1),
                current_chapter_id: row.get::<_, Option<String>>(2).map(ChapterId::new),
            });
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
