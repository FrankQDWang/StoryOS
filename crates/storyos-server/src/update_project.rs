use storyos_application::UpdateProjectInput;
use storyos_core::{ProjectListing, TransitionOutcome};

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, SettledReceipt, TargetValidation, admit,
    controlled_project, positive, structure_title,
};
use super::contract_reason::contract_reason;
use super::*;

const UPDATE_PROJECT: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Update Project",
    command_kind: contracts::CommandKind::UpdateProject,
    method: contracts::UPDATE_PROJECT_METHOD,
    path: contracts::UPDATE_PROJECT_PATH,
    schema_id: contracts::UPDATE_PROJECT_REQUEST_SCHEMA_ID,
    digest_profile: contracts::UPDATE_PROJECT_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn update_project(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::UpdateProjectResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[],
        request,
        &UPDATE_PROJECT,
        |body: &contracts::UpdateProjectRequest| {
            let input = &body.update_project_input;
            Ok(UpdateProjectInput {
                expected_revision: positive(&input.expected_project_revision)?,
                title: structure_title(&input.title)?,
                listing: input.archived.map(|archived| {
                    if archived {
                        ProjectListing::Archived
                    } else {
                        ProjectListing::Listed
                    }
                }),
                paragraph_first_line: input.paragraph_first_line.map(
                    |first_line| match first_line {
                        contracts::FirstLine::Indented => storyos_application::FirstLine::Indented,
                        contracts::FirstLine::Flush => storyos_application::FirstLine::Flush,
                    },
                ),
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .update_project(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| UPDATE_PROJECT.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let result = settlement.outcome.receipt_result();
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            contracts::UpdateProjectEffect::AuthoritativeApplied {
                title: applied.effect.title,
                revision: applied.effect.revision.to_string(),
                project_activity_position: applied.project_activity_position.to_string(),
            }
        }
        TransitionOutcome::NoEffect(reason) => contracts::UpdateProjectEffect::NoEffect {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Conflicted(reason) => contracts::UpdateProjectEffect::Conflicted {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Refused(reason) => match reason {},
    };
    let ack = admitted.acknowledgement(
        &UPDATE_PROJECT,
        contracts::DomainReceiptCommandKind::UpdateProject,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority: None,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::UpdateProjectResponse {
        schema_id: contracts::UPDATE_PROJECT_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        receipt: ack.receipt,
        project: controlled_project(settlement.response),
        effect,
    }))
}
