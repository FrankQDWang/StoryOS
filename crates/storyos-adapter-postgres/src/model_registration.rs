use crate::statement_cache::Client;
use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, CredentialReference, RequestRoute,
};
use storyos_core::{BudgetBounds, ModelAdapter, ModelRegistration};

/// Whether the Model Registration `$revision` is the head Registration of its adapter. The read of
/// the route of a Run and the start of a background Run use this one text.
macro_rules! registration_current {
    ($revision:literal) => {
        concat!(
            "EXISTS (SELECT 1 FROM storyos.model_registration_revisions AS registration
                       JOIN storyos.model_registration_heads AS head
                         ON head.model_kind = registration.model_kind
                      WHERE registration.model_registration_revision = ",
            $revision,
            " AND head.model_registration_revision = ",
            $revision,
            ")"
        )
    };
}
pub(crate) use registration_current;

use crate::agent_run_work::complete_unavailable;

/// The adapter and model of the Registration that the claimed AgentRun pinned, and the endpoint,
/// Credential Reference, and request bounds of its use binding.
pub(crate) async fn request_route(
    client: &Client,
    claim: &ClaimedAgentRun,
) -> Result<RequestRoute, CompleteAgentRunError> {
    let row = client
        .query_one(
            "SELECT registration.model_kind, binding.credential_reference,
                    registration.provider_model_id, evidence.endpoint, binding.budget_bounds,
                    run.model_registration_revision::text, run.reasoning_effort
               FROM storyos.agent_runs AS run
               JOIN storyos.model_registration_revisions AS registration
                 ON registration.model_registration_revision = run.model_registration_revision
               JOIN storyos.project_external_use_binding_revisions AS binding
                 ON (binding.owner_user_id, binding.project_id,
                     binding.project_model_use_binding_revision) =
                    (run.owner_user_id, run.project_id, run.project_model_use_binding_revision)
               JOIN storyos.processing_destination_identity_evidence_revisions AS evidence
                 ON (evidence.owner_user_id, evidence.project_id,
                     evidence.processing_destination_identity, evidence.evidence_revision) =
                    (binding.owner_user_id, binding.project_id,
                     binding.processing_destination_identity, binding.evidence_revision)
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(RequestRoute {
        adapter: ModelAdapter::parse(row.get(/*idx*/ 0)).ok_or_else(|| {
            CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The Model Registration adapter is damaged",
            )))
        })?,
        provider_model_id: row.get(/*idx*/ 2),
        mapping_revision: storyos_core::model_registration(row.get(/*idx*/ 5))
            .ok_or_else(|| {
                CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
                    "The Model Registration revision is unknown",
                )))
            })?
            .mapping_revision
            .to_owned(),
        endpoint: row.get(/*idx*/ 3),
        credential_reference: row
            .get::<_, Option<String>>(/*idx*/ 1)
            .map(CredentialReference),
        bounds: BudgetBounds::parse(row.get(/*idx*/ 4)).and_then(BudgetBounds::request_bounds),
        reasoning_effort: row
            .get::<_, Option<&str>>(/*idx*/ 6)
            .map(|effort| {
                storyos_core::ReasoningEffort::parse(effort).ok_or_else(|| {
                    CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
                        "The Reasoning Effort of the Run is damaged",
                    )))
                })
            })
            .transpose()?,
    })
}

/// Inserts one global Model Registration with its Capability Profile, if absent, and makes it the
/// head Registration of its adapter. An AgentRun that pinned an earlier head refuses with drift.
pub(crate) async fn insert_model_registration(
    client: &Client,
    registration: &ModelRegistration,
) -> Result<(), tokio_postgres::Error> {
    let profile = registration.capability_profile;
    let profile_json = serde_json::to_value(profile).expect("a static profile serializes");
    let profiled = async {
        client.execute(
            "INSERT INTO storyos.model_capability_profiles (capability_profile_revision, profile)
             VALUES ($1, $2::text::jsonb)
             ON CONFLICT (capability_profile_revision) DO NOTHING",
            &[&profile.revision, &profile_json.to_string()],
        ).await
    };
    let registered = async {
        client
            .execute(
                "INSERT INTO storyos.model_registration_revisions
                   (model_registration_revision, model_kind, api_surface, provider_model_id,
                    capability_profile_revision)
                 VALUES ($1::text::uuid, $2, $3, $4, $5)
                 ON CONFLICT (model_registration_revision) DO NOTHING",
                &[
                    &registration.revision,
                    &registration.adapter.kind(),
                    &registration.api_surface,
                    &registration.provider_model_id,
                    &profile.revision,
                ],
            )
            .await
    };
    let current = async {
        client.execute(
            "INSERT INTO storyos.model_registration_heads (model_kind, model_registration_revision)
             VALUES ($1, $2::text::uuid)
             ON CONFLICT (model_kind)
             DO UPDATE SET model_registration_revision = EXCLUDED.model_registration_revision",
            &[&registration.adapter.kind(), &registration.revision],
        ).await
    };
    let (profiled, registered, current) = tokio::join!(biased; profiled, registered, current);
    profiled.and(registered).and(current).map(drop)
}

#[cfg(test)]
#[path = "model_registration_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "agent_run_reasoning_effort_tests.rs"]
mod reasoning_effort_tests;
