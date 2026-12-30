//! The checks of a request that closes the idempotency key of a command (ADR 0159).

use axum::body::to_bytes;
use storyos_application::EditorClientBinding;

use super::command_admission::client_binding;
use super::request_checks::{
    canonical_digest, valid_command_digest, valid_uuid_v7, validate_json_content_type,
};
use super::*;

/// The key that a request closes, after its checks.
pub(super) struct KeyToClose {
    pub(super) scope: ApplicationScope,
    pub(super) client: EditorClientBinding,
    pub(super) digest: String,
}

/// Checks the request that closes `idempotency_key` of one command of `kind`. `digest` reads the
/// digest of that command from the body.
pub(super) async fn key_to_close<R: serde::de::DeserializeOwned>(
    state: &ServerState,
    project_id: &str,
    idempotency_key: &str,
    request: Request,
    kind: contracts::CommandKind,
    digest: impl FnOnce(R) -> contracts::DigestValue,
) -> Result<KeyToClose, ApiError> {
    let (parts, body) = request.into_parts();
    let headers = parts.headers;
    let scope = authenticate_scope(
        state,
        &headers,
        project_id,
        RequestOriginPolicy::StateChanging,
    )?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body, 1024 * 1024)
        .await
        .map_err(|_| payload_too_large())?;
    let digest = digest(serde_json::from_slice::<R>(&bytes).map_err(|_| invalid_request_shape())?);
    if !valid_uuid_v7(idempotency_key) || !valid_command_digest(&digest, kind.as_str()) {
        return Err(invalid_request());
    }
    Ok(KeyToClose {
        scope,
        client: client_binding(state, &headers)?,
        digest: canonical_digest(&digest),
    })
}
