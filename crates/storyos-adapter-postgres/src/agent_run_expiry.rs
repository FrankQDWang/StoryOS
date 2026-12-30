use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, ProjectAssistanceRecord, ReferenceRecoveryDisposition,
    ReferenceRecoveryInspect,
};
use storyos_core::{
    AssistanceAvailability, ContinuationReferenceCondition, ExpiryRebuildBlock,
    ExpiryRebuildDisposition, ExpiryRebuildFacts, continuation_boundary_matches,
    decide_confirmed_expiry_rebuild,
};
use uuid::Uuid;

use crate::agent_run_continuation::current_identity;
use crate::agent_run_successor::read_error;
use crate::agent_run_work::{RunPhaseRow, complete_unavailable};

pub(crate) struct RecoveryDraft {
    pub recovery_id: String,
    pub predecessor_run_id: String,
    pub predecessor_attempt_id: String,
    pub predecessor_binding_id: Option<String>,
    pub disposition: &'static str,
    pub block_reason: Option<&'static str>,
    pub run_step_id: Option<String>,
    pub model_invocation_id: Option<String>,
    pub assembly_manifest_id: Option<String>,
    pub covered_content_included: bool,
    pub predecessor_terminal: bool,
}

pub(crate) struct RebuildDispatch {
    pub model_invocation_id: String,
    pub row: RecoveryDraft,
}

pub(crate) enum ExpiryAdmission {
    Settled,
    Dispatch(Option<Box<RebuildDispatch>>),
}

pub(crate) async fn plan_expiry_rebuild(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    assistance: Option<&ProjectAssistanceRecord>,
    tool_exposure_digest: &str,
) -> Result<ExpiryAdmission, CompleteAgentRunError> {
    let RunPhaseRow {
        author_message,
        sufficiency,
        assembly_manifest_id,
        ..
    } = run;
    // A background Run has no Conversation, so it has no prior response to rebuild.
    if !run.kind.rebuilds_expired_reference() {
        return Ok(ExpiryAdmission::Dispatch(None));
    }
    let conversation_id = run.conversation()?;
    // A later RunStep continues from a Model Attempt of this Run, not from the prior Run.
    if run_has_decision_attempt(client, claim).await? {
        return Ok(ExpiryAdmission::Dispatch(None));
    }
    let prior = crate::agent_run_continuation::load_prior_binding(client, claim, conversation_id);
    let Some(prior) = prior
        .await?
        .filter(|prior| prior.reference != ContinuationReferenceCondition::Usable)
    else {
        return Ok(ExpiryAdmission::Dispatch(None));
    };
    let current = assistance
        .map(|record| current_identity(claim, conversation_id, record, tool_exposure_digest));
    let decision = decide_confirmed_expiry_rebuild(&ExpiryRebuildFacts {
        reference: prior.reference,
        same_processing_boundary: (current.as_ref())
            .is_some_and(|current| continuation_boundary_matches(current, &prior.identity)),
        current_authority: matches!(
            assistance.map(|record| record.availability),
            Some(AssistanceAvailability::Available)
        ),
        budget_covers_submission: !prior.budget_exhausted,
        required_input_present: sufficiency == "complete" && !author_message.is_empty(),
        covered_copy_restricted: prior.identity.covered_copy_restricted,
        ordinary_correction: true,
        effective_model_context_changed: true,
        predecessor_terminal: true,
    });
    let draft = RecoveryDraft {
        recovery_id: Uuid::now_v7().to_string(),
        predecessor_run_id: prior.run_id,
        predecessor_attempt_id: prior.attempt_id,
        predecessor_binding_id: Some(prior.binding_id),
        disposition: match decision.disposition {
            ExpiryRebuildDisposition::NotApplicable => "not_applicable",
            ExpiryRebuildDisposition::Blocked(_) => "blocked",
            ExpiryRebuildDisposition::Rebuilt => "rebuilt",
        },
        block_reason: match decision.disposition {
            ExpiryRebuildDisposition::Blocked(reason) => Some(block_labels(reason).0),
            ExpiryRebuildDisposition::NotApplicable | ExpiryRebuildDisposition::Rebuilt => None,
        },
        run_step_id: None,
        model_invocation_id: None,
        assembly_manifest_id: None,
        covered_content_included: decision.covered_content_included,
        predecessor_terminal: decision.predecessor_stays_terminal,
    };
    let capability = match decision.disposition {
        ExpiryRebuildDisposition::NotApplicable => {
            return Ok(ExpiryAdmission::Dispatch(None));
        }
        ExpiryRebuildDisposition::Blocked(reason) => block_labels(reason).1,
        ExpiryRebuildDisposition::Rebuilt if decision.new_run_step_and_invocation => {
            let model_invocation_id = Uuid::now_v7().to_string();
            return Ok(ExpiryAdmission::Dispatch(Some(Box::new(RebuildDispatch {
                model_invocation_id: model_invocation_id.clone(),
                row: RecoveryDraft {
                    run_step_id: Some(Uuid::now_v7().to_string()),
                    model_invocation_id: Some(model_invocation_id),
                    assembly_manifest_id: Some(assembly_manifest_id.to_owned()),
                    ..draft
                },
            }))));
        }
        ExpiryRebuildDisposition::Rebuilt => {
            return Err(complete_unavailable(std::io::Error::other(
                "Confirmed expiry rebuild requires a new Run Step and Invocation",
            )));
        }
    };
    insert_recovery(
        client,
        claim,
        conversation_id,
        &draft,
        /*model_attempt_id*/ None,
    )
    .await?;
    crate::agent_run_work::update_run(
        client,
        claim,
        "refused",
        Some(&serde_json::json!({
            "kind": "execution_refused",
            "capability": capability
        })),
        /*clear_lease*/ true,
    )
    .await?;
    Ok(ExpiryAdmission::Settled)
}

pub(crate) async fn insert_recovery(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    conversation_id: &str,
    row: &RecoveryDraft,
    model_attempt_id: Option<&str>,
) -> Result<(), CompleteAgentRunError> {
    let lossless_provider_reconstruction = false;
    let semantic_erasure = false;
    let opaque_reused = false;
    let model_attempt_id = model_attempt_id.map(str::to_owned);
    client
        .execute(
            "INSERT INTO storyos.context_reference_recoveries
               (owner_user_id, project_id, recovery_id, conversation_id,
                predecessor_run_id, successor_run_id, predecessor_model_attempt_id,
                predecessor_continuation_binding_id, disposition, block_reason,
                run_step_id, model_invocation_id, model_attempt_id, assembly_manifest_id,
                lossless_provider_reconstruction, semantic_erasure, opaque_reused,
                covered_content_included, predecessor_terminal)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::uuid, $7::text::uuid, $8::text::uuid,
                     $9, $10, $11::text::uuid, $12::text::uuid, $13::text::uuid,
                     $14::text::uuid, $15, $16, $17, $18, $19)",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &row.recovery_id,
                &conversation_id,
                &row.predecessor_run_id,
                &claim.run_id,
                &row.predecessor_attempt_id,
                &row.predecessor_binding_id,
                &row.disposition,
                &row.block_reason,
                &row.run_step_id,
                &row.model_invocation_id,
                &model_attempt_id,
                &row.assembly_manifest_id,
                &lossless_provider_reconstruction,
                &semantic_erasure,
                &opaque_reused,
                &row.covered_content_included,
                &row.predecessor_terminal,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}

pub(crate) async fn load_reference_recovery(
    client: &crate::statement_cache::Client,
    scope: &storyos_application::ProjectScope,
    run_id: &str,
) -> Result<Option<ReferenceRecoveryInspect>, storyos_application::CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT recovery_id::text, disposition, block_reason, predecessor_run_id::text,
                    predecessor_continuation_binding_id::text, run_step_id::text,
                    model_invocation_id::text, model_attempt_id::text, assembly_manifest_id::text,
                    lossless_provider_reconstruction, semantic_erasure, opaque_reused,
                    covered_content_included, predecessor_terminal
               FROM storyos.context_reference_recoveries
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND successor_run_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(read_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let disposition = match row.get::<_, String>(1).as_str() {
        "rebuilt" => ReferenceRecoveryDisposition::Rebuilt,
        "blocked" => ReferenceRecoveryDisposition::Blocked,
        // A Run from before issue 2656.
        "unknown_create" => ReferenceRecoveryDisposition::UnknownCreate,
        _ => {
            return Err(read_error(std::io::Error::other(
                "The reference recovery disposition is unknown",
            )));
        }
    };
    Ok(Some(ReferenceRecoveryInspect {
        recovery_id: row.get(0),
        disposition,
        block_reason: row.get(2),
        predecessor_run_id: row.get(3),
        predecessor_continuation_binding_id: row.get(4),
        run_step_id: row.get(5),
        model_invocation_id: row.get(6),
        model_attempt_id: row.get(7),
        assembly_manifest_id: row.get(8),
        lossless_provider_reconstruction: row.get(9),
        semantic_erasure: row.get(10),
        opaque_reused: row.get(11),
        covered_content_included: row.get(12),
        predecessor_terminal: row.get(13),
    }))
}

async fn run_has_decision_attempt(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<bool, CompleteAgentRunError> {
    let row = client
        .query_one(
            "SELECT EXISTS (SELECT 1 FROM storyos.model_attempts
                             WHERE owner_user_id = $1::text::uuid
                               AND project_id = $2::text::uuid
                               AND run_id = $3::text::uuid
                               AND attempt_role = 'decision')",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(row.get(0))
}

fn block_labels(reason: ExpiryRebuildBlock) -> (&'static str, &'static str) {
    match reason {
        ExpiryRebuildBlock::ProcessingBoundaryChanged => (
            "processing_boundary_changed",
            "expiry_rebuild_processing_boundary_changed",
        ),
        ExpiryRebuildBlock::AuthorityMissing => {
            ("authority_missing", "expiry_rebuild_authority_missing")
        }
        ExpiryRebuildBlock::BudgetInsufficient => {
            ("budget_insufficient", "expiry_rebuild_budget_insufficient")
        }
        ExpiryRebuildBlock::RequiredInputMissing => (
            "required_input_missing",
            "expiry_rebuild_required_input_missing",
        ),
    }
}

#[cfg(test)]
#[path = "agent_run_expiry_tests.rs"]
mod tests;
