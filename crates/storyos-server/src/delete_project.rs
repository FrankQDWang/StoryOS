//! The command `deleteProject` of the home page (ADR 0120).

use storyos_application::{DeleteProjectInput, DeleteProjectOutcome};

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, TargetValidation, admit, positive,
};
use super::*;

const DELETE_PROJECT: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Delete Project",
    command_kind: contracts::CommandKind::DeleteProject,
    method: contracts::DELETE_PROJECT_METHOD,
    path: contracts::DELETE_PROJECT_PATH,
    schema_id: contracts::DELETE_PROJECT_REQUEST_SCHEMA_ID,
    digest_profile: contracts::DELETE_PROJECT_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn delete_project(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::DeleteProjectResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[],
        request,
        &DELETE_PROJECT,
        |body: &contracts::DeleteProjectRequest| {
            Ok(DeleteProjectInput {
                expected_revision: positive(&body.delete_project_input.expected_project_revision)?,
            })
        },
    )
    .await?;
    let outcome = admitted
        .store
        .delete_project(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| DELETE_PROJECT.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let scope = &admitted.envelope.project_scope;
    Ok(Json(contracts::DeleteProjectResponse {
        schema_id: contracts::DELETE_PROJECT_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: admitted.envelope.correlation_id.clone(),
        project_scope: contracts::ProjectScope {
            owner_user_id: scope.owner_user_id.as_ref().to_owned(),
            project_id: scope.project_id.as_ref().to_owned(),
        },
        effect: match outcome {
            DeleteProjectOutcome::Deleted => contracts::DeleteProjectEffect::Deleted,
            DeleteProjectOutcome::StaleProjectRevision => {
                contracts::DeleteProjectEffect::Conflicted {
                    reason: contracts::DeleteProjectConflictReason::StaleProjectRevision,
                }
            }
        },
    }))
}
