use storyos_application::{
    ProjectAssistanceRecord, UpdateProjectAssistanceInput, open_project_assistance,
};
use storyos_core::{
    AssistanceAvailability, DestinationKind, RuntimeQualification, TransitionOutcome,
    UpdateProjectAssistanceApplied,
};

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, SettledReceipt, TargetValidation, admit,
    controlled_project,
};
use super::contract_reason::contract_reason;
use super::*;

pub(super) async fn get_project_assistance(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<contracts::GetProjectAssistanceResponse>, ApiError> {
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    let reader = project_reader(&state).await?;
    if open_project(&reader, &scope)
        .await
        .map_err(service_unavailable)?
        .is_none()
    {
        return Err(resource_unavailable());
    }
    let record = open_project_assistance(&reader, &scope)
        .await
        .map_err(service_unavailable)?;
    // A Project without a binding uses the deployment destination by default (ADR 0048), and its
    // first Run binds that destination. So the read gives the model of that destination.
    let destination = match (&record, &state.config.model_destination) {
        (Some(record), _) => record.destination,
        (None, Some(destination)) => destination.kind(),
        (None, None) => return Err(resource_unavailable()),
    };
    let assistance = record
        .as_ref()
        .map(contract_assistance)
        .map(|mut assistance| {
            if state.config.model_destination.is_none() {
                // A deployment without a destination refuses each new Run, so the query reports the
                // effective availability. The stored records and the command replay do not change.
                assistance.availability = contracts::ProjectAssistanceAvailability::Unavailable;
            }
            assistance
        });
    Ok(Json(contracts::GetProjectAssistanceResponse {
        schema_id: contracts::GET_PROJECT_ASSISTANCE_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        model: contract_model(destination),
        assistance,
    }))
}

const UPDATE_PROJECT_ASSISTANCE: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Update Project Assistance",
    command_kind: contracts::CommandKind::UpdateProjectAssistance,
    method: contracts::UPDATE_PROJECT_ASSISTANCE_METHOD,
    path: contracts::UPDATE_PROJECT_ASSISTANCE_PATH,
    schema_id: contracts::UPDATE_PROJECT_ASSISTANCE_REQUEST_SCHEMA_ID,
    digest_profile: contracts::UPDATE_PROJECT_ASSISTANCE_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn update_project_assistance(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::UpdateProjectAssistanceResponse>, ApiError> {
    let destination = state.config.model_destination.clone();
    let admitted = admit(
        &state,
        &project_id,
        &[],
        request,
        &UPDATE_PROJECT_ASSISTANCE,
        |body: &contracts::UpdateProjectAssistanceRequest| {
            let input = &body.update_project_assistance_input;
            let expected_revision = input
                .expected_assistance_revision
                .parse::<u64>()
                .map_err(|_| invalid_request())?;
            Ok(UpdateProjectAssistanceInput {
                availability: match input.availability {
                    contracts::ProjectAssistanceAvailability::Available => {
                        AssistanceAvailability::Available
                    }
                    contracts::ProjectAssistanceAvailability::Unavailable => {
                        AssistanceAvailability::Unavailable
                    }
                },
                expected_revision,
                destination: destination.clone(),
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .update_project_assistance(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| UPDATE_PROJECT_ASSISTANCE.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let result = settlement.outcome.receipt_result();
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            let project_activity_position = applied.project_activity_position.to_string();
            match applied.effect {
                UpdateProjectAssistanceApplied::Initialized {
                    availability,
                    revision,
                } => contracts::UpdateProjectAssistanceEffect::Initialized {
                    availability: contract_availability(availability),
                    revision: revision.to_string(),
                    project_activity_position,
                },
                UpdateProjectAssistanceApplied::Changed {
                    availability,
                    revision,
                } => contracts::UpdateProjectAssistanceEffect::AuthoritativeApplied {
                    availability: contract_availability(availability),
                    revision: revision.to_string(),
                    project_activity_position,
                },
            }
        }
        TransitionOutcome::NoEffect(reason) => contracts::UpdateProjectAssistanceEffect::NoEffect {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Conflicted(reason) => {
            contracts::UpdateProjectAssistanceEffect::Conflicted {
                reason: contract_reason(&reason)?,
            }
        }
        TransitionOutcome::Refused(reason) => match reason {},
    };
    let Some(assistance) = settlement.response.assistance else {
        return Err(problem(
            StatusCode::CONFLICT,
            "stale_assistance_revision",
            "The Project assistance revision is stale.",
        ));
    };
    let ack = admitted.acknowledgement(
        &UPDATE_PROJECT_ASSISTANCE,
        contracts::DomainReceiptCommandKind::UpdateProjectAssistance,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority: None,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::UpdateProjectAssistanceResponse {
        schema_id: contracts::UPDATE_PROJECT_ASSISTANCE_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        receipt: ack.receipt,
        project: controlled_project(settlement.response.project),
        assistance: contract_assistance(&assistance),
        effect,
    }))
}

fn contract_assistance(record: &ProjectAssistanceRecord) -> contracts::ProjectAssistanceBinding {
    contracts::ProjectAssistanceBinding {
        availability: contract_availability(record.availability),
        revision: record.revision.to_string(),
        model_registration_revision: record.model_registration_revision.clone(),
        processing_destination_identity: record.processing_destination_identity.clone(),
        processing_destination_identity_evidence_revision: record
            .processing_destination_identity_evidence_revision
            .to_string(),
        project_model_use_binding_revision: record.project_model_use_binding_revision.clone(),
        external_compatibility_decision: record.external_compatibility_decision.clone(),
        destination: match record.destination {
            DestinationKind::HostFake => contracts::ProjectModelDestination::HostFake,
            DestinationKind::VolcengineAgentPlan => {
                contracts::ProjectModelDestination::VolcengineAgentPlan
            }
        },
        runtime_qualification: match record.runtime_qualification {
            RuntimeQualification::Qualified => contracts::ModelRuntimeQualification::Qualified,
            RuntimeQualification::Pending => contracts::ModelRuntimeQualification::Pending,
            RuntimeQualification::QualificationAuthorized => {
                contracts::ModelRuntimeQualification::QualificationAuthorized
            }
        },
    }
}

/// The model of the destination `destination`. The constants of the build give the name and
/// the values, so that they are the values that admission accepts. No stored Registration or
/// profile row gives them (ADR 0110 section 3).
fn contract_model(destination: DestinationKind) -> contracts::ProjectAssistanceModel {
    let registration = destination.registration();
    let efforts = registration.capability_profile.reasoning_efforts;
    contracts::ProjectAssistanceModel {
        display_name: registration.display_name.to_owned(),
        reasoning_efforts: (efforts.values.iter())
            .map(|effort| effort.as_str().to_owned())
            .collect(),
        default_reasoning_effort: efforts.default.as_str().to_owned(),
    }
}

fn contract_availability(
    availability: AssistanceAvailability,
) -> contracts::ProjectAssistanceAvailability {
    match availability {
        AssistanceAvailability::Available => contracts::ProjectAssistanceAvailability::Available,
        AssistanceAvailability::Unavailable => {
            contracts::ProjectAssistanceAvailability::Unavailable
        }
    }
}
