//! The fenced Run lock for a work phase or a stream commit.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::AgentRunKind;

use super::{RunPhaseRow, complete_unavailable};

/// Locks the fenced AgentRun row with its active decision Context Assembly and Model Attempt.
/// When a compaction committed the Context Assembly of the later request, that one is active.
/// The claim of a Subrun is valid only while the claim of its parent Run has its lease. Thus a
/// pause, a cancellation, or a lost lease of the parent stops the Subrun work, and the stopped
/// work records no response. A cancelled Subrun keeps its claim for the duties of a cancelled Run
/// (ADR 0103).
pub(crate) async fn load_run_phase(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<RunPhaseRow, CompleteAgentRunError> {
    lock_run_phase(client, claim, /*with_attempt_payload*/ true).await
}

/// The stop checks for a stream. A cancellation also settles the Run.
pub(crate) struct StreamRun {
    pub cancelled: bool,
    pub settled: bool,
}

/// Stream commits read the items under the Attempt lock. They need no copy of the
/// active Attempt payload when they lock the Run.
pub(crate) async fn lock_stream_run(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<StreamRun, CompleteAgentRunError> {
    let run = lock_run_phase(client, claim, /*with_attempt_payload*/ false).await?;
    Ok(StreamRun {
        cancelled: run.status == "cancelled",
        settled: run.settled(),
    })
}

async fn lock_run_phase(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    with_attempt_payload: bool,
) -> Result<RunPhaseRow, CompleteAgentRunError> {
    let Some(row) = client
        .query_opt(
            // The current author message is the one `author_instruction` item that is not an
            // earlier author message of a later request (ADR 0093) and not a message of
            // an earlier turn (ADR 0102).
            "SELECT run.status, COALESCE((SELECT item->>'content' FROM jsonb_array_elements(assembly.payload->'selected') AS item WHERE item->>'source_class'='author_instruction'
                      AND NOT COALESCE(assembly.payload #> '{operation_requirement,earlier_author_messages}', '[]') @> jsonb_build_array(jsonb_build_object('message_id', item->'source_version'))
                      AND NOT COALESCE(assembly.payload #> '{operation_requirement,earlier_turns,sources}', '[]') @> jsonb_build_array(jsonb_build_object('message_id', item->'source_version'))),run.author_message,'') AS author_message,
                    run.run_kind,
                    run.chapter_id::text AS chapter_id, run.conversation_id::text AS conversation_id,
                    assembly.sufficiency, assembly.context_assembly_manifest_id::text AS assembly_manifest_id,
                    assembly.destination_context_manifest_id::text AS destination_manifest_id,
                    attempt.model_attempt_id::text AS attempt_id, attempt.decision_id::text AS decision_id,
                    attempt.continuation_binding_id::text AS continuation_id,
                    CASE WHEN $5 THEN attempt.payload::text END AS attempt_payload,
                    run.active_decision_position::text AS decision_position,
                    assembly.payload::text AS assembly_payload,
                    run.model_registration_revision::text AS model_registration_revision,
                    run.project_model_use_binding_revision::text AS binding_revision,
                    EXISTS (
                      SELECT 1
                        FROM storyos.model_registration_revisions AS registration
                        JOIN storyos.model_registration_heads AS head
                          ON head.model_kind = registration.model_kind
                       WHERE registration.model_registration_revision =
                               run.model_registration_revision
                         AND head.model_registration_revision = run.model_registration_revision
                    ) AS registration_current,
                    binding.budget_bounds,
                    run.owner_user_id::text AS owner_user_id, run.project_id::text AS project_id,
                    destination_grant.grant_id::text AS grant_id, destination_grant.grant_scope,
                    destination_grant.processing_destination_identity::text AS grant_identity,
                    binding.processing_destination_identity::text AS binding_identity,
                    assembly.manifest_role = 'later_request' AS later_request
               FROM storyos.agent_runs AS run
               LEFT JOIN storyos.project_external_use_binding_revisions AS binding
                 ON (binding.owner_user_id, binding.project_id,
                     binding.project_model_use_binding_revision) =
                    (run.owner_user_id, run.project_id, run.project_model_use_binding_revision)
               LEFT JOIN storyos.project_destination_grants AS destination_grant
                 ON (destination_grant.owner_user_id, destination_grant.project_id,
                     destination_grant.grant_id) =
                    (run.owner_user_id, run.project_id, run.grant_id)
                AND destination_grant.grant_id = binding.grant_id
               JOIN LATERAL (
                 SELECT * FROM storyos.context_assembly_manifests AS active
                  WHERE (active.owner_user_id, active.project_id, active.run_id) =
                        (run.owner_user_id, run.project_id, run.run_id)
                    AND active.manifest_role IN ('decision', 'later_request')
                    AND active.decision_position = run.active_decision_position
                    AND NOT (active.manifest_role = 'later_request' AND EXISTS (
                      SELECT 1 FROM storyos.active_context_compactions AS refused
                       WHERE (refused.owner_user_id, refused.project_id, refused.run_id) =
                             (run.owner_user_id, run.project_id, run.run_id)
                         AND refused.decision_position = run.active_decision_position
                         AND refused.install_state = 'refused'))
                  ORDER BY active.manifest_role = 'later_request' DESC
                  LIMIT 1
               ) AS assembly ON true
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision' AND attempt.decision_position=run.active_decision_position
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid
                AND run.fence_token = $4
                AND (run.run_kind <> 'subrun' OR run.status = 'cancelled' OR EXISTS (
                  SELECT 1 FROM storyos.subrun_requests AS request
                    JOIN storyos.agent_runs AS parent
                      ON (parent.owner_user_id, parent.project_id, parent.run_id) =
                         (request.owner_user_id, request.project_id, request.parent_run_id)
                   WHERE (request.owner_user_id, request.project_id, request.subrun_run_id) =
                         (run.owner_user_id, run.project_id, run.run_id)
                     AND parent.status = 'claimed'
                     AND parent.lease_expires_at > clock_timestamp()))
              FOR UPDATE OF run",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &claim.fence_token,
                &with_attempt_payload,
            ],
        )
        .await
        .map_err(complete_unavailable)?
    else {
        return Err(CompleteAgentRunError::StaleFence);
    };
    let assembly_payload: String = row.get("assembly_payload");
    Ok(RunPhaseRow {
        status: row.get("status"),
        kind: AgentRunKind::parse(row.get("run_kind")).ok_or_else(|| {
            CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The Run kind is unknown",
            )))
        })?,
        author_message: row.get("author_message"),
        chapter_id: row.get("chapter_id"),
        conversation_id: row.get("conversation_id"),
        sufficiency: row.get("sufficiency"),
        assembly_manifest_id: row.get("assembly_manifest_id"),
        destination_manifest_id: row.get("destination_manifest_id"),
        attempt_id: row.get("attempt_id"),
        decision_id: row.get("decision_id"),
        continuation_id: row.get("continuation_id"),
        attempt_payload: row.get("attempt_payload"),
        decision_position: row.get("decision_position"),
        model_registration_revision: row.get("model_registration_revision"),
        binding_revision: row.get("binding_revision"),
        registration_current: row.get("registration_current"),
        budget_bounds: row.get("budget_bounds"),
        owner_user_id: row.get("owner_user_id"),
        project_id: row.get("project_id"),
        grant_id: row.get("grant_id"),
        grant_scope: row.get("grant_scope"),
        grant_identity: row.get("grant_identity"),
        binding_identity: row.get("binding_identity"),
        later_request: row.get("later_request"),
        disclosure_request: serde_json::from_str(&assembly_payload)
            .ok()
            .as_ref()
            .and_then(storyos_core::decode_assembly_record),
        assembly_payload,
    })
}
