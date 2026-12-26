use axum::body::to_bytes;
use sha2::{Digest, Sha256};

use super::command_admission::structure_title;
use super::project_command_challenge::{
    UNUSED_NONCE, UNUSED_NONCE_EXPIRES_AT, hex_bytes, plain_digest, valid_uuid_v7,
    validate_json_content_type,
};
use super::*;

pub(super) async fn create_project_challenge(
    State(state): State<Arc<ServerState>>,
    request: Request,
) -> Result<Json<contracts::CreateProjectChallengeResponse>, ApiError> {
    let (parts, body) = request.into_parts();
    let headers = parts.headers;
    let request_origin =
        validate_request_site(&state, &headers, RequestOriginPolicy::StateChanging)?;
    let session_handle = session_cookie(&headers).ok_or_else(authentication_required)?;
    let session = state
        .client_session_binding(session_handle)
        .ok_or_else(authentication_required)?;
    validate_session_binding(&state, session_handle, &session, &headers, &request_origin)?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body, 1024 * 1024)
        .await
        .map_err(|_| payload_too_large())?;
    let request = serde_json::from_slice::<contracts::CreateProjectChallengeRequest>(&bytes)
        .map_err(|_| invalid_request_shape())?;
    if request.command_schema != contracts::CREATE_PROJECT_REQUEST_SCHEMA_ID
        || request.create_project_input.client_contract_revision != session.client_contract_revision
        || request.create_project_input.security_policy_revision != session.security_policy_revision
        || !valid_uuid_v7(&request.idempotency_key)
    {
        return Err(invalid_request());
    }
    valid_titles(&request.create_project_input)?;
    valid_uuid(&request.create_project_input.correlation_id)?;
    let prospective_project_id = Uuid::now_v7().to_string();
    let canonical_command_digest =
        create_project_command_digest(&prospective_project_id, &request.create_project_input);
    Ok(Json(contracts::CreateProjectChallengeResponse {
        prospective_project_id,
        canonical_command_digest: digest_value(&canonical_command_digest)?,
        nonce: UNUSED_NONCE.to_owned(),
        expires_at: UNUSED_NONCE_EXPIRES_AT.to_owned(),
        limit_profile_revision: contracts::LIMIT_PROFILE_REVISION.to_owned(),
    }))
}

pub(super) fn valid_titles(input: &contracts::CreateProjectInput) -> Result<(), ApiError> {
    structure_title(&input.title)?;
    if let Some(first) = &input.first_chapter {
        structure_title(&first.volume_title)?;
        structure_title(&first.chapter_title)?;
    }
    Ok(())
}

pub(super) fn create_project_command_digest(
    project_id: &str,
    input: &contracts::CreateProjectInput,
) -> String {
    let mut fields =
        serde_json::to_value(input).expect("Create Project digest input must serialize");
    fields["project_id"] = project_id.into();
    let canonical = canonical_json(fields);
    let digest = Sha256::digest(
        serde_json::to_vec(&canonical).expect("Create Project digest input must serialize"),
    );
    format!(
        "sha256:{}:{}",
        contracts::CREATE_PROJECT_DIGEST_PROFILE,
        hex_bytes(&digest)
    )
}

pub(super) fn create_input_digest(
    input: &contracts::CreateProjectInput,
) -> Result<String, ApiError> {
    let canonical =
        canonical_json(serde_json::to_value(input).map_err(|_| invalid_request_shape())?);
    Ok(plain_digest(
        &serde_json::to_vec(&canonical).map_err(|_| invalid_request_shape())?,
    ))
}

fn canonical_json(value: serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Array(values) => {
            serde_json::Value::Array(values.into_iter().map(canonical_json).collect())
        }
        serde_json::Value::Object(values) => serde_json::Value::Object(
            values
                .into_iter()
                .map(|(key, value)| (key, canonical_json(value)))
                .collect(),
        ),
        scalar => scalar,
    }
}

fn digest_value(stored: &str) -> Result<contracts::DigestValue, ApiError> {
    let prefix = format!("sha256:{}:", contracts::CREATE_PROJECT_DIGEST_PROFILE);
    stored
        .strip_prefix(&prefix)
        .filter(|value| value.len() == 64)
        .map(|value| contracts::DigestValue {
            algorithm: contracts::DigestAlgorithm::Sha256,
            profile: contracts::CREATE_PROJECT_DIGEST_PROFILE.to_owned(),
            value_hex_lowercase: value.to_owned(),
        })
        .ok_or_else(challenge_store_unavailable)
}

#[cfg(test)]
#[path = "create_project_challenge_tests.rs"]
mod tests;
