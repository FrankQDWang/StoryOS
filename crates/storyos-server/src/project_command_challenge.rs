use axum::body::to_bytes;
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use storyos_application::{
    ChallengeRateClass, IssueProjectCommandChallenge, ProjectCommandChallengeBinding,
    RevisionNonce, issue_project_command_challenge,
};

use super::*;

pub(super) const SESSION_BINDING_HMAC_PROFILE: &str =
    "storyos.project-command-challenge.session-binding.hmac-sha256.v1";
const NONCE_HMAC_PROFILE: &str = "storyos.project-command-challenge.nonce.hmac-sha256.v1";

pub(super) fn validate_json_content_type(headers: &HeaderMap) -> Result<(), ApiError> {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let content_type = values
        .next()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            (!value.trim_end().ends_with(';'))
                .then(|| value.parse::<mime::Mime>().ok())
                .flatten()
        });
    if values.next().is_some()
        || !content_type.is_some_and(|value| {
            value.type_() == mime::APPLICATION
                && (value.subtype() == mime::JSON || value.suffix() == Some(mime::JSON))
        })
    {
        return Err(problem(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_content_type",
            "The request must use one JSON content type.",
        ));
    }
    Ok(())
}

pub(super) async fn create_project_command_challenge(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::CreateProjectCommandChallengeResponse>, ApiError> {
    let (parts, body) = request.into_parts();
    let headers = parts.headers;
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::StateChanging,
    )?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body, 1024 * 1024)
        .await
        .map_err(|_| payload_too_large())?;
    let request = serde_json::from_slice::<contracts::CreateProjectCommandChallengeRequest>(&bytes)
        .map_err(|_| invalid_request_shape())?;
    let session_handle = session_cookie(&headers).ok_or_else(authentication_required)?;
    let binding = state
        .client_session_binding(session_handle)
        .ok_or_else(authentication_required)?;
    let command_kind = contracts::project_command_kind(
        &request.method,
        &request.route_template,
        &request.command_schema,
    )
    .ok_or_else(command_target_refused)?
    .as_str();
    if !valid_command_digest(&request.canonical_command_digest, command_kind)
        || !valid_uuid_v7(&request.idempotency_key)
    {
        return Err(invalid_request());
    }
    let store = project_reader(&state).await?;
    let secret = state
        .config
        .challenge_secret()
        .ok_or_else(challenge_store_unavailable)?;
    if secret.len() < 32 {
        return Err(challenge_store_unavailable());
    }
    let session_digest = secret_digest(
        secret,
        SESSION_BINDING_HMAC_PROFILE,
        &[session_handle.as_bytes().to_vec()],
    );
    let challenge_binding = ProjectCommandChallengeBinding {
        project_scope: scope,
        client_session_binding_digest: session_digest,
        client_session_generation: binding.session_generation,
        client_contract_revision: binding.client_contract_revision.clone(),
        security_policy_revision: binding.security_policy_revision.clone(),
        limit_profile_revision: contracts::LIMIT_PROFILE_REVISION.to_owned(),
        challenge_rate_policy_revision: ChallengeRateClass::for_command_kind(command_kind)
            .policy_revision()
            .to_owned(),
        method: request.method,
        route_template: request.route_template,
        command_schema: request.command_schema,
        command_kind: command_kind.to_owned(),
        canonical_command_digest: canonical_digest(&request.canonical_command_digest),
        idempotency_key: request.idempotency_key,
    };
    let challenge =
        issue_project_command_challenge(&store, &challenge_issue(secret, challenge_binding))
            .await
            .map_err(challenge_error)?;
    Ok(Json(contracts::CreateProjectCommandChallengeResponse {
        nonce: challenge.nonce,
        expires_at: challenge.expires_at,
        limit_profile_revision: contracts::LIMIT_PROFILE_REVISION.to_owned(),
    }))
}

/// The issue of the Command Challenge of `binding`, with its nonce under each accepted rate policy
/// revision.
pub(super) fn challenge_issue(
    secret: &[u8],
    binding: ProjectCommandChallengeBinding,
) -> IssueProjectCommandChallenge {
    let nonce_for = |revision: &str| {
        let nonce = secret_digest(
            secret,
            NONCE_HMAC_PROFILE,
            &binding_parts(&binding, revision),
        );
        RevisionNonce {
            challenge_rate_policy_revision: revision.to_owned(),
            nonce_digest: plain_digest(nonce.as_bytes()),
            nonce,
        }
    };
    let current = nonce_for(&binding.challenge_rate_policy_revision);
    let earlier_revision_nonces = ChallengeRateClass::accepted_for(&binding.command_kind)
        .iter()
        .map(|class| class.policy_revision())
        .filter(|revision| *revision != current.challenge_rate_policy_revision)
        .map(nonce_for)
        .collect();
    IssueProjectCommandChallenge {
        binding,
        nonce: current.nonce,
        nonce_digest: current.nonce_digest,
        earlier_revision_nonces,
    }
}

/// Issues the Command Challenge of a command whose client sent no Challenge request, in a transaction
/// of its own (ADR 0160). Gives the digest of its nonce.
pub(super) async fn issue_in_the_request(
    store: &PostgresProjectReader,
    secret: &[u8],
    binding: &ProjectCommandChallengeBinding,
) -> Result<String, ApiError> {
    let challenge =
        issue_project_command_challenge(store, &challenge_issue(secret, binding.clone()))
            .await
            .map_err(challenge_error)?;
    Ok(plain_digest(challenge.nonce.as_bytes()))
}

/// The nonce input of the binding under one rate policy revision.
fn binding_parts(binding: &ProjectCommandChallengeBinding, revision: &str) -> Vec<Vec<u8>> {
    vec![
        binding
            .project_scope
            .owner_user_id
            .as_ref()
            .as_bytes()
            .to_vec(),
        binding
            .project_scope
            .project_id
            .as_ref()
            .as_bytes()
            .to_vec(),
        binding.client_session_binding_digest.as_bytes().to_vec(),
        binding.client_session_generation.to_be_bytes().to_vec(),
        binding.client_contract_revision.as_bytes().to_vec(),
        binding.security_policy_revision.as_bytes().to_vec(),
        binding.limit_profile_revision.as_bytes().to_vec(),
        revision.as_bytes().to_vec(),
        binding.method.as_bytes().to_vec(),
        binding.route_template.as_bytes().to_vec(),
        binding.command_schema.as_bytes().to_vec(),
        binding.command_kind.as_bytes().to_vec(),
        binding.canonical_command_digest.as_bytes().to_vec(),
        binding.idempotency_key.as_bytes().to_vec(),
    ]
}

pub(super) fn secret_digest(secret: &[u8], profile: &str, parts: &[Vec<u8>]) -> String {
    let mut digest =
        Hmac::<Sha256>::new_from_slice(secret).expect("HMAC-SHA256 accepts a secret of any length");
    for part in std::iter::once(profile.as_bytes()).chain(parts.iter().map(Vec::as_slice)) {
        let length = u64::try_from(part.len()).expect("challenge binding part length must fit u64");
        digest.update(&length.to_be_bytes());
        digest.update(part);
    }
    hex_bytes(&digest.finalize().into_bytes())
}

pub(super) fn plain_digest(value: &[u8]) -> String {
    format!("sha256:{}", hex_bytes(&Sha256::digest(value)))
}

pub(super) fn hex_bytes(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 0x0f) as usize] as char);
    }
    encoded
}

pub(super) fn valid_command_digest(value: &contracts::DigestValue, command_kind: &str) -> bool {
    matches!(value.algorithm, contracts::DigestAlgorithm::Sha256)
        && value.profile == format!("storyos.command.{command_kind}.jcs.v1")
        && value.value_hex_lowercase.len() == 64
        && value
            .value_hex_lowercase
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(super) fn canonical_digest(value: &contracts::DigestValue) -> String {
    format!(
        "{}:{}:{}",
        "sha256", value.profile, value.value_hex_lowercase
    )
}

pub(super) fn valid_uuid_v7(value: &str) -> bool {
    Uuid::parse_str(value)
        .is_ok_and(|uuid| uuid.get_version_num() == 7 && uuid.to_string() == value)
}
