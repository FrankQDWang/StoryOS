//! Proposal Growth: the joined blocks of one candidate revision (ADR 0071).

use super::agent_run_work::complete_unavailable as database_error;
use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{OpenBlockProposal, OpenBlockProposalResult, ProseChangeCandidate};

/// The check of the joined block `change` at its base, which is also `proposal_base`, the base of the
/// Proposal when it is open. The caller holds the lock of the Proposal head.
pub(crate) async fn check_joined(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    proposal_base: Option<&str>,
    change: &ProseChangeCandidate,
) -> Result<OpenBlockProposalResult, CompleteAgentRunError> {
    let current = crate::admitted_proposal_target::load_current_target(
        client,
        claim,
        &change.chapter_id,
        &change.manuscript_block_id,
    )
    .await?;
    let base = change.base_authoritative_revision_id.as_str();
    let other_base = proposal_base.filter(|proposal_base| *proposal_base != base);
    Ok(storyos_core::open_block_proposal(&OpenBlockProposal {
        scope_matches: true,
        target_block_present: current.revision_id.is_some(),
        expected_base_revision_id: base.to_owned(),
        current_base_revision_id: other_base.map(str::to_owned).or(current.revision_id),
        conflicting_reservation: current.reserved,
    }))
}

/// Add one pending Operation with its reservation for each joined block, and make the bundle of
/// the Proposal atomic. Returns the new Operation IDs in the order of `joined`. A candidate
/// revision with no joined block keeps its bundle policy.
pub(crate) async fn join(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    proposal_id: &str,
    joined: &[&ProseChangeCandidate],
) -> Result<Vec<String>, CompleteAgentRunError> {
    if joined.is_empty() {
        return Ok(Vec::new());
    }
    let owner = claim.project_scope.owner_user_id.as_ref();
    let project = claim.project_scope.project_id.as_ref();
    let mut operation_ids = Vec::with_capacity(joined.len());
    for change in joined {
        let operation_id = uuid::Uuid::now_v7().to_string();
        client
            .execute(
                "INSERT INTO storyos.proposal_operations
                   (owner_user_id, project_id, proposal_id, operation_id, manuscript_block_id,
                    resolution, reservation_state, candidate_text, operation_kind)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid, 'pending', 'unresolved', $6, $7)",
                &[
                    &owner,
                    &project,
                    &proposal_id,
                    &operation_id,
                    &change.manuscript_block_id,
                    &change.candidate_text,
                    &storyos_core::ProposalOperationKind::of_proposed_text(&change.candidate_text)
                        .code(),
                ],
            )
            .await
            .map_err(database_error)?;
        operation_ids.push(operation_id);
    }
    client
        .execute(
            "UPDATE storyos.proposals SET bundle_policy = 'atomic'
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid",
            &[&owner, &project, &proposal_id],
        )
        .await
        .map_err(database_error)?;
    Ok(operation_ids)
}
