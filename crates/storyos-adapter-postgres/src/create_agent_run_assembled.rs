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
    Ok(AgentRunContext {
        record,
        // `current_availability` gives the two availabilities.
        reference_availability: Vec::new(),
        joinable_block_ids: Vec::new(),
        assembly_manifest_id: row.get(1),
        destination_context_manifest_id: row.get(2),
        outbound_disclosure_manifest_id: row.get(3),
        working_target_availability: WorkingTargetAvailability::Unavailable,
    })
}

/// Gives `context` the current availability of its working text and of its selection
/// references. The reads go together.
pub(super) async fn current_availability(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    context: &mut AgentRunContext,
) -> Result<(), CreateAgentRunError> {
    let requirement = &context.record.operation_requirement;
    let (current_revision, reference_availability) = tokio::join!(biased;
        async {
            match requirement.chapter_id.as_deref() {
                Some(chapter_id) => super::context::current_chapter_payload(client, scope, chapter_id)
                    .await
                    .map(|payload| payload.map(|(revision_id, _)| revision_id)),
                None => Ok(None),
            }
        },
        crate::selection_references::availability(
            client,
            scope,
            requirement.selection_references.as_deref().unwrap_or_default(),
        ),
    );
    let current_revision = crate::create_agent_run::own_failure(current_revision)?;
    let reference_availability = crate::create_agent_run::own_failure(reference_availability)?;
    let current_revision = current_revision?;
    context.working_target_availability = match (
        requirement.chapter_revision_id.as_deref(),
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
    context.reference_availability = reference_availability?;
    Ok(())
}
