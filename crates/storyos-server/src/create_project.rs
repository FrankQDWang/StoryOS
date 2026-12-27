use axum::body::to_bytes;
use sha2::{Digest, Sha256};
use storyos_application::{
    AuthorCommandAdmissionIds, CreateProjectBinding, CreateProjectCommand, CreateProjectError,
    FirstChapterTitles,
};

use super::command_admission::{client_binding, structure_title};
use super::editor_session::exact_header;
use super::request_checks::{hex_bytes, plain_digest, valid_uuid_v7, validate_json_content_type};
use super::*;

pub(super) async fn create_project(
    State(state): State<Arc<ServerState>>,
    request: Request,
) -> Result<Json<contracts::CreateProjectResponse>, ApiError> {
    let (parts, body_stream) = request.into_parts();
    let headers = parts.headers;
    let request_origin =
        validate_request_site(&state, &headers, RequestOriginPolicy::StateChanging)?;
    let session_handle = session_cookie(&headers).ok_or_else(authentication_required)?;
    let session = state
        .client_session_binding(session_handle)
        .ok_or_else(authentication_required)?;
    validate_session_binding(&state, session_handle, &session, &headers, &request_origin)?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body_stream, contracts::AUTHOR_EDIT_MAX_WIRE_BODY_BYTES)
        .await
        .map_err(|_| payload_too_large())?;
    let body = serde_json::from_slice::<contracts::CreateProjectRequest>(&bytes)
        .map_err(|_| invalid_request_shape())?;
    if body.command_schema != contracts::CREATE_PROJECT_REQUEST_SCHEMA_ID
        || body.create_project_input.client_contract_revision != session.client_contract_revision
        || body.create_project_input.security_policy_revision != session.security_policy_revision
    {
        return Err(invalid_request());
    }
    valid_titles(&body.create_project_input)?;
    valid_uuid(&body.create_project_input.correlation_id)?;
    let idempotency_key = exact_header(&headers, "idempotency-key")?;
    if !valid_uuid_v7(idempotency_key) || !valid_uuid_v7(&body.prospective_project_id) {
        return Err(invalid_request());
    }
    let client_binding = client_binding(&state, &headers)?;
    let canonical_command_digest =
        create_project_command_digest(&body.prospective_project_id, &body.create_project_input);
    let command_binding = CreateProjectBinding {
        owner_user_id: session.owner_user_id.clone(),
        prospective_project_id: ProjectId::new(body.prospective_project_id.clone()),
        method: contracts::CREATE_PROJECT_METHOD.to_owned(),
        route_template: contracts::CREATE_PROJECT_PATH.to_owned(),
        command_schema: body.command_schema.clone(),
        create_input_digest: create_input_digest(&body.create_project_input)?,
        canonical_command_digest: canonical_command_digest.clone(),
        idempotency_key: idempotency_key.to_owned(),
    };
    let scope = ApplicationScope::new(
        session.owner_user_id.clone(),
        ProjectId::new(body.prospective_project_id.clone()),
    );
    let settlement = storyos_application::create_project(
        project_store(&state)?,
        &CreateProjectCommand {
            project_scope: scope.clone(),
            client_binding,
            command_binding,
            canonical_command_bytes: bytes.to_vec(),
            correlation_id: body.create_project_input.correlation_id.clone(),
            title: body.create_project_input.title.clone(),
            first_chapter: body
                .create_project_input
                .first_chapter
                .as_ref()
                .map(|first| FirstChapterTitles {
                    volume: first.volume_title.clone(),
                    chapter: first.chapter_title.clone(),
                }),
            ids: AuthorCommandAdmissionIds {
                command_id: Uuid::now_v7().to_string(),
                author_command_admission_id: Uuid::now_v7().to_string(),
                receipt_id: Uuid::now_v7().to_string(),
            },
        },
    )
    .await
    .map_err(create_project_error)?;
    create_project_response(
        &scope,
        &body.create_project_input.correlation_id,
        &canonical_command_digest,
        idempotency_key,
        settlement,
    )
}

fn valid_titles(input: &contracts::CreateProjectInput) -> Result<(), ApiError> {
    structure_title(&input.title)?;
    if let Some(first) = &input.first_chapter {
        structure_title(&first.volume_title)?;
        structure_title(&first.chapter_title)?;
    }
    Ok(())
}

fn create_project_command_digest(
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

fn create_input_digest(input: &contracts::CreateProjectInput) -> Result<String, ApiError> {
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

fn create_project_response(
    scope: &ApplicationScope,
    correlation_id: &str,
    canonical_command_digest: &str,
    idempotency_key: &str,
    settlement: storyos_application::CreateProjectSettlement,
) -> Result<Json<contracts::CreateProjectResponse>, ApiError> {
    let digest_hex = canonical_command_digest
        .strip_prefix("sha256:storyos.command.createProject.jcs.v1:")
        .filter(|value| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .ok_or_else(resource_unavailable)?
        .to_owned();
    let contract_project_scope = contract_scope(scope);
    Ok(Json(contracts::CreateProjectResponse {
        schema_id: contracts::CREATE_PROJECT_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: correlation_id.to_owned(),
        project_scope: contract_project_scope.clone(),
        command_id: settlement.ids.command_id.clone(),
        author_command_admission_id: settlement.ids.author_command_admission_id.clone(),
        receipt: contracts::DomainReceipt {
            receipt_id: settlement.ids.receipt_id.clone(),
            project_scope: contract_project_scope,
            command_kind: contracts::DomainReceiptCommandKind::CreateProject,
            command_digest: contracts::DigestValue {
                algorithm: contracts::DigestAlgorithm::Sha256,
                profile: contracts::CREATE_PROJECT_DIGEST_PROFILE.to_owned(),
                value_hex_lowercase: digest_hex,
            },
            idempotency_key: idempotency_key.to_owned(),
            producer_cause: contracts::DomainReceiptProducerCause::AuthorCommandAdmission,
            author_command_admission_id: settlement.ids.author_command_admission_id,
            expected_heads: Vec::new(),
            prior_heads: Vec::new(),
            resulting_heads: Vec::new(),
            authoritative_revision_ids: Vec::new(),
            proposal_revision_ids: Vec::new(),
            authoritative_commit_ids: Vec::new(),
            author_action_sequence: None,
            draft_artifact_refs: Vec::new(),
            artifact_lifecycle_event_refs: Vec::new(),
            condition_refs: Vec::new(),
            result: contracts::DomainReceiptResult::AuthoritativeApplied,
            created_at: settlement.receipt_created_at,
        },
        project: contracts::ControlledProject {
            project_id: scope.project_id.as_ref().to_owned(),
            title: settlement.title,
            open: match settlement.first_chapter_id {
                Some(chapter_id) => contracts::ProjectOpenState::CurrentChapter {
                    current_chapter_id: chapter_id.as_ref().to_owned(),
                },
                None => contracts::ProjectOpenState::Empty,
            },
        },
    }))
}

fn create_project_error(error: CreateProjectError) -> ApiError {
    match error {
        CreateProjectError::BindingConflict => problem(
            StatusCode::CONFLICT,
            "idempotency_binding_conflict",
            "The Create Project binding conflicts.",
        ),
        CreateProjectError::ExistingProject => problem(
            StatusCode::CONFLICT,
            "project_exists",
            "The prospective Project already exists.",
        ),
        CreateProjectError::Unavailable(source) => store_problem(&*source, || {
            problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "project_store_unavailable",
                "The Project store is unavailable.",
            )
        }),
    }
}

#[cfg(test)]
#[path = "create_project_tests.rs"]
mod tests;
