use storyos_application::{
    AcceptanceRefusal, AcceptanceRefusalBoundary, AcceptanceRefusalReason, ProjectReadError,
    ProjectScope,
};

use crate::read_error;

pub(crate) fn parse_reason(value: &str) -> Result<AcceptanceRefusalReason, std::io::Error> {
    match value {
        "stale_writer" => Ok(AcceptanceRefusalReason::StaleWriter),
        "session_changed" => Ok(AcceptanceRefusalReason::SessionChanged),
        "invalid_challenge" => Ok(AcceptanceRefusalReason::InvalidChallenge),
        _ => Err(std::io::Error::other("unknown Acceptance refusal reason")),
    }
}

/// The latest refusal of an Acceptance before its Admission. No command writes a new one (ADR 0165).
pub(super) async fn read_latest_refusal(
    transaction: &crate::statement_cache::Transaction<'_>,
    scope: &ProjectScope,
    proposal_id: &str,
) -> Result<Option<AcceptanceRefusal>, ProjectReadError> {
    let row = transaction.query_opt(
        "SELECT refusal_id::text, correlation_id::text, reason, client_contract_revision,
                security_policy_revision, limit_profile_revision, challenge_rate_policy_revision,
                to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), boundary = 'challenge', command_schema, refusal_profile_revision
         FROM storyos.acceptance_refusals WHERE owner_user_id = $1::text::uuid
           AND project_id = $2::text::uuid AND proposal_id = $3::text::uuid
         ORDER BY refusal_id DESC LIMIT 1",
        &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref(), &proposal_id],
    ).await.map_err(read_error)?;
    row.map(|row| {
        Ok(AcceptanceRefusal {
            refusal_id: row.get(0),
            correlation_id: row.get(1),
            reason: parse_reason(row.get::<_, &str>(2)).map_err(ProjectReadError::unavailable)?,
            boundary: if row.get::<_, bool>(8) {
                AcceptanceRefusalBoundary::Challenge
            } else {
                AcceptanceRefusalBoundary::WriterSession
            },
            command_schema: row.get(9),
            refusal_profile_revision: row.get(10),
            client_contract_revision: row.get(3),
            security_policy_revision: row.get(4),
            limit_profile_revision: row.get(5),
            challenge_rate_policy_revision: row.get(6),
            recorded_at: row.get(7),
        })
    })
    .transpose()
}
