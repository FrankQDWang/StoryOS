//! The Context Assembly of a RunStep as the Host stored it, with the current availability of its
//! working text and its selection references.

use storyos_application::{
    AgentRunContext, CreateAgentRunError, ProjectScope, WorkingTargetAvailability,
};
use storyos_core::decode_assembly_record;

use super::{agent_run_database_error, agent_run_parse_error};

pub(super) async fn load_assembled_context(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
) -> Result<AgentRunContext, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT requirement.payload::text,
                    assembly.context_assembly_manifest_id::text,
                    assembly.destination_context_manifest_id::text,
                    assembly.outbound_disclosure_manifest_id::text
               FROM storyos.context_assembly_manifests AS assembly
               JOIN storyos.operation_requirements AS requirement
                 ON (requirement.owner_user_id, requirement.project_id,
                     requirement.operation_requirement_id) =
                    (assembly.owner_user_id, assembly.project_id,
                     assembly.operation_requirement_id)
              WHERE assembly.owner_user_id = $1::text::uuid
                AND assembly.project_id = $2::text::uuid
                AND assembly.run_id = $3::text::uuid
                AND assembly.manifest_role = 'decision' AND assembly.decision_position=$4::text::numeric",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &decision_position,
            ],
        )
        .await
        .map_err(agent_run_database_error)?
        .ok_or_else(|| {
            CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The Context Assembly Manifest is missing",
            )))
        })?;
    let payload: String = row.get(0);
    let value: serde_json::Value = serde_json::from_str(&payload).map_err(agent_run_parse_error)?;
    let record = decode_assembly_record(&value).ok_or_else(|| {
        CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "The Context Assembly Manifest is damaged",
        )))
    })?;
    let current_revision = match record.operation_requirement.chapter_id.as_deref() {
        Some(chapter_id) => super::context::current_chapter_payload(client, scope, chapter_id)
            .await?
            .map(|(revision_id, _)| revision_id),
        None => None,
    };
    let working_target_availability = match (
        record.operation_requirement.chapter_revision_id.as_deref(),
        current_revision.as_deref(),
    ) {
        (None, _) | (_, None) => WorkingTargetAvailability::Unavailable,
        (Some(snapshotted), Some(current)) if snapshotted == current => {
            WorkingTargetAvailability::Current
        }
        (Some(_), Some(current)) => WorkingTargetAvailability::Superseded {
            current_revision_id: current.to_owned(),
        },
    };
    let reference_availability = crate::selection_references::availability(
        client,
        scope,
        record
            .operation_requirement
            .selection_references
            .as_deref()
            .unwrap_or_default(),
    )
    .await?;
    Ok(AgentRunContext {
        record,
        reference_availability,
        joinable_block_ids: Vec::new(),
        assembly_manifest_id: row.get(1),
        destination_context_manifest_id: row.get(2),
        outbound_disclosure_manifest_id: row.get(3),
        working_target_availability,
    })
}
