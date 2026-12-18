//! The command `updateMemoryEntry` of the memory page (ADR 0132).

use storyos_application::{RefusableCommandError, UpdateMemoryEntryInput};
use storyos_core::{MemoryWriteRefusal, TransitionOutcome, UpdateMemoryEntryRefusal};

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, SettledReceipt, TargetValidation, admit,
    controlled_project, positive,
};
use super::contract_reason::contract_reason;
use super::*;

const UPDATE_MEMORY_ENTRY: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Update Memory Entry",
    command_kind: contracts::CommandKind::UpdateMemoryEntry,
    method: contracts::UPDATE_MEMORY_ENTRY_METHOD,
    path: contracts::UPDATE_MEMORY_ENTRY_PATH,
    schema_id: contracts::UPDATE_MEMORY_ENTRY_REQUEST_SCHEMA_ID,
    digest_profile: contracts::UPDATE_MEMORY_ENTRY_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn update_memory_entry(
    State(state): State<Arc<ServerState>>,
    Path((project_id, memory_entry_id)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::UpdateMemoryEntryResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[&memory_entry_id],
        request,
        &UPDATE_MEMORY_ENTRY,
        |body: &contracts::UpdateMemoryEntryRequest| {
            let input = &body.update_memory_entry_input;
            Ok(UpdateMemoryEntryInput {
                memory_entry_id: memory_entry_id.clone(),
                expected_version: positive(&input.expected_version)?,
                title: input.title.clone(),
                text: input.text.clone(),
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .update_memory_entry(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| match error {
            // An entry of another Project gives the same answer as an entry that does not exist.
            RefusableCommandError::RefusedBeforeAdmission(refusal) => refused(refusal),
            RefusableCommandError::Command(error) => UPDATE_MEMORY_ENTRY.problem(error),
        })?;
    admitted.hold_first_acknowledgement().await;
    let result = settlement.outcome.receipt_result();
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            contracts::UpdateMemoryEntryEffect::AuthoritativeApplied {
                memory_entry_id: applied.effect.memory_entry_id,
                version: applied.effect.version.to_string(),
                memory_revision: applied.effect.memory_revision.to_string(),
                project_activity_position: applied.project_activity_position.to_string(),
            }
        }
        TransitionOutcome::NoEffect(reason) => contracts::UpdateMemoryEntryEffect::NoEffect {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Conflicted(reason) => contracts::UpdateMemoryEntryEffect::Conflicted {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Refused(reason) => match reason {},
    };
    let ack = admitted.acknowledgement(
        &UPDATE_MEMORY_ENTRY,
        contracts::DomainReceiptCommandKind::UpdateMemoryEntry,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority: None,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::UpdateMemoryEntryResponse {
        schema_id: contracts::UPDATE_MEMORY_ENTRY_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        receipt: ack.receipt,
        project: controlled_project(settlement.response),
        effect,
    }))
}

/// The answer to a refusal before Admission. No Receipt records it.
fn refused(refusal: UpdateMemoryEntryRefusal) -> ApiError {
    use contracts::UpdateMemoryEntryRefusalCode as Code;
    let (code, message) = match refusal {
        // An entry of another Project gives the same answer as an entry that does not exist.
        UpdateMemoryEntryRefusal::EntryNotFound
        | UpdateMemoryEntryRefusal::Write(
            MemoryWriteRefusal::NotFound | MemoryWriteRefusal::BackgroundPart(_),
        ) => return resource_unavailable(),
        UpdateMemoryEntryRefusal::CharacterEntry => (
            Code::MemoryEntryCharacter,
            "The author cannot change a character entry.",
        ),
        UpdateMemoryEntryRefusal::Write(MemoryWriteRefusal::Invalid) => (
            Code::MemoryEntryInvalid,
            "A title is one line that is not empty, and a text is not empty.",
        ),
        UpdateMemoryEntryRefusal::Write(MemoryWriteRefusal::TooLong) => (
            Code::MemoryEntryTooLong,
            "The title or the text is above its limit.",
        ),
        UpdateMemoryEntryRefusal::Write(MemoryWriteRefusal::Exists(_)) => (
            Code::MemoryEntryExists,
            "Another entry of this type has this title.",
        ),
        UpdateMemoryEntryRefusal::Write(MemoryWriteRefusal::IndexFull) => {
            (Code::MemoryIndexFull, "Memory is full.")
        }
    };
    let code = serde_json::to_value(code).expect("a refusal code serializes");
    problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        code.as_str().expect("a refusal code is a string"),
        message,
    )
}
