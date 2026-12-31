use storyos_application::RestoreManuscriptObjectInput;
use storyos_core::TransitionOutcome;

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, SettledReceipt, TargetValidation, admit,
    controlled_project, positive,
};
use super::contract_reason::contract_reason;
use super::*;

const RESTORE_MANUSCRIPT_OBJECT: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Restore Manuscript Object",
    command_kind: contracts::CommandKind::RestoreManuscriptObject,
    method: contracts::RESTORE_MANUSCRIPT_OBJECT_METHOD,
    path: contracts::RESTORE_MANUSCRIPT_OBJECT_PATH,
    schema_id: contracts::RESTORE_MANUSCRIPT_OBJECT_REQUEST_SCHEMA_ID,
    digest_profile: contracts::RESTORE_MANUSCRIPT_OBJECT_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn restore_manuscript_object(
    State(state): State<Arc<ServerState>>,
    Path((project_id, manuscript_object_id)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::RestoreManuscriptObjectResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[&manuscript_object_id],
        request,
        &RESTORE_MANUSCRIPT_OBJECT,
        |body: &contracts::RestoreManuscriptObjectRequest| {
            Ok(RestoreManuscriptObjectInput {
                expected_tree_revision: positive(
                    &body.restore_manuscript_object_input.expected_tree_revision,
                )?,
                manuscript_object_id: manuscript_object_id.clone(),
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .restore_manuscript_object(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| RESTORE_MANUSCRIPT_OBJECT.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let mut authority = None;
    let result = settlement.outcome.receipt_result();
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            authority = applied.authority.into_settled().map(Into::into);
            contracts::RestoreManuscriptObjectEffect::AuthoritativeApplied {
                manuscript_object_id,
                volume_id: applied.effect.volume_id,
                tree_revision: applied.effect.tree_revision.to_string(),
                project_activity_position: applied.project_activity_position.to_string(),
            }
        }
        TransitionOutcome::NoEffect(reason) => contracts::RestoreManuscriptObjectEffect::NoEffect {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Conflicted(reason) => {
            contracts::RestoreManuscriptObjectEffect::Conflicted {
                reason: contract_reason(&reason)?,
            }
        }
        TransitionOutcome::Refused(reason) => contracts::RestoreManuscriptObjectEffect::Refused {
            reason: contract_reason(&reason)?,
        },
    };
    let ack = admitted.acknowledgement(
        &RESTORE_MANUSCRIPT_OBJECT,
        contracts::DomainReceiptCommandKind::RestoreManuscriptObject,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::RestoreManuscriptObjectResponse {
        schema_id: contracts::RESTORE_MANUSCRIPT_OBJECT_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        receipt: ack.receipt,
        project: controlled_project(settlement.response),
        effect,
    }))
}
