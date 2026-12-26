//! The Command Challenge issue of the store: the idempotency fence, the rate limit of the client
//! session, and the Challenge row, in one transaction.

use storyos_application::{
    ChallengeRateClass, IssueProjectCommandChallenge,
    PROJECT_COMMAND_CHALLENGE_RATE_WINDOW_SECONDS, ProjectCommandChallenge,
    ProjectCommandChallengeBinding, ProjectCommandChallengeError, ProjectCommandChallengeStore,
};

use crate::{PostgresProjectReader, challenge_error, set_challenge_scope_on_client};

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

    async fn close(
        &self,
        request: &IssueProjectCommandChallenge,
    ) -> Result<(), ProjectCommandChallengeError> {
        self.issue(request).await?;
        // The issue keeps a lock on the key row, and a command locks the Challenge row before the key
        // row. In one transaction, a close and a command of one key would be a deadlock. The end is one hour
        // in the past, so a database clock that steps back does not open the key again.
        let binding = &request.binding;
        let transaction = self
            .begin_project_command_transaction(&binding.project_scope)
            .await?;
        transaction
            .client
            .execute(
                "UPDATE storyos.project_command_challenges
                    SET expires_at = clock_timestamp() - interval '1 hour'
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND command_kind = $3 AND idempotency_key = $4::text::uuid
                    AND consumed_at IS NULL
                    AND expires_at > clock_timestamp() - interval '1 hour'",
                &[
                    &binding.project_scope.owner_user_id.as_ref(),
                    &binding.project_scope.project_id.as_ref(),
                    &binding.command_kind,
                    &binding.idempotency_key,
                ],
            )
            .await
            .map_err(challenge_error)?;
        transaction.commit().await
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

#[cfg(test)]
#[path = "project_command_key_close_tests.rs"]
mod key_close_tests;
#[cfg(test)]
#[path = "project_command_challenge_project_proof_tests.rs"]
mod project_proof_tests;
#[cfg(test)]
#[path = "project_command_challenge_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "project_command_challenge_wait_tests.rs"]
mod wait_tests;
