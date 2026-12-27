//! The Proposal Revision that one candidate edit appends.

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, ProjectScope};
use storyos_core::{OpenBlockProposal, open_block_proposal};
use uuid::Uuid;

use super::ProposalEditContext;
use crate::command_sequence::{one_row, unavailable};

/// The facts of the edited Operation that an appended Revision needs.
#[derive(Clone)]
pub(crate) struct EditedOperation {
    pub(super) block_in_base: bool,
    /// Another Proposal has an open Operation on the Block.
    pub(super) reserved: bool,
    /// The identity and the candidate of the Operation, when it is pending.
    pub(super) pending: Option<(String, String)>,
}

/// Reads the facts of the edited Operation of `context` in one group.
pub(crate) async fn read_edited_operation(
    client: &Client,
    scope: &ProjectScope,
    context: &ProposalEditContext,
) -> Result<EditedOperation, ProjectCommandError> {
    let owner = scope.owner_user_id.as_ref();
    let project = scope.project_id.as_ref();
    let facts = async {
        client
            .query_one(
                "SELECT EXISTS (
                    SELECT 1
                      FROM storyos.manuscript_revision_members AS member
                     WHERE member.owner_user_id = $1::text::uuid
                       AND member.project_id = $2::text::uuid
                       AND member.revision_id = $5::text::uuid
                       AND member.manuscript_block_id = $3::text::uuid
                  ),
                  EXISTS (
                    SELECT 1
                      FROM storyos.proposal_operations AS reservation
                     WHERE reservation.owner_user_id = $1::text::uuid
                       AND reservation.project_id = $2::text::uuid
                       AND reservation.manuscript_block_id = $3::text::uuid
                       AND reservation.reservation_state = 'unresolved'
                       AND reservation.proposal_id <> $4::text::uuid
                  )",
                &[
                    &owner,
                    &project,
                    &context.manuscript_block_id,
                    &context.proposal_id,
                    &context.base_authoritative_revision_id,
                ],
            )
            .await
    };
    let pending = async {
        client
            .query_opt(
                "SELECT operation_id::text, candidate_text
               FROM storyos.proposal_operations
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid
                AND manuscript_block_id = $4::text::uuid
                AND ($5::text IS NULL OR operation_id = $5::text::uuid)
                AND resolution = 'pending'
              FOR UPDATE",
                &[
                    &owner,
                    &project,
                    &context.proposal_id,
                    &context.manuscript_block_id,
                    &context.operation_id,
                ],
            )
            .await
    };
    let (facts, pending) = tokio::join!(biased; facts, pending);
    let (facts, pending) = (facts.map_err(unavailable)?, pending.map_err(unavailable)?);
    Ok(EditedOperation {
        block_in_base: facts.get(/*idx*/ 0),
        reserved: facts.get(/*idx*/ 1),
        pending: pending.map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1))),
    })
}

/// Appends `revision_id` with `candidate_text` for the Operation of `context` and gives it a new
/// Validation Receipt on its own base. The Revision records that Operation and its
/// candidate before the edit. The writes go in one group.
pub(crate) async fn append_proposal_revision(
    client: &Client,
    scope: &ProjectScope,
    context: &ProposalEditContext,
    edited: EditedOperation,
    candidate_text: &str,
    revision_id: &str,
) -> Result<(), ProjectCommandError> {
    let owner = scope.owner_user_id.as_ref();
    let project = scope.project_id.as_ref();
    let classification = open_block_proposal(&OpenBlockProposal {
        scope_matches: true,
        target_block_present: edited.block_in_base,
        expected_base_revision_id: context.base_authoritative_revision_id.clone(),
        // A Chapter Head that moved after the base does not make a candidate edit conflicted.
        current_base_revision_id: Some(context.base_authoritative_revision_id.clone()),
        conflicting_reservation: edited.reserved,
    });
    let (validation, receipt_result) = match classification {
        storyos_core::OpenBlockProposalResult::Applied => ("valid", "valid"),
        storyos_core::OpenBlockProposalResult::Conflicted { .. } => ("conflicted", "conflicted"),
        storyos_core::OpenBlockProposalResult::Refused { .. } => {
            return Err(ProjectCommandError::BindingConflict);
        }
    };
    if context.operation_id.is_some() && edited.pending.is_none() {
        return Err(ProjectCommandError::BindingConflict);
    }
    let (edited_operation_id, prior_operation_candidate_text) = edited.pending.unzip();
    let validation_receipt_id = Uuid::now_v7().to_string();
    // A Compensation keeps the closure of the head and its Run (ADR 0139).
    let revision_row = async {
        client
        .execute(
            "INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id, parent_revision_id,
                candidate_blocks, edited_operation_id, prior_operation_candidate_text,
                superseding_run_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, 'ready',
                     $5, (SELECT closure
                       FROM storyos.proposal_revisions
                      WHERE owner_user_id=$1::text::uuid AND project_id=$2::text::uuid
                        AND proposal_id=$3::text::uuid AND revision_id=$8::text::uuid),
                     (SELECT CASE WHEN proposal.manuscript_block_id=$9::text::uuid
                       THEN $6 ELSE prior.candidate_text END
                       FROM storyos.proposals AS proposal
                       JOIN storyos.proposal_revisions AS prior
                         USING (owner_user_id, project_id, proposal_id)
                      WHERE proposal.owner_user_id=$1::text::uuid AND proposal.project_id=$2::text::uuid
                        AND proposal.proposal_id=$3::text::uuid AND prior.revision_id=$8::text::uuid),
                     $7::text::uuid, $8::text::uuid,
                     (SELECT candidate_blocks FROM storyos.proposal_revisions
                       WHERE owner_user_id=$1::text::uuid AND project_id=$2::text::uuid
                         AND proposal_id=$3::text::uuid AND revision_id=$8::text::uuid),
                     $10::text::uuid, $11,
                     (SELECT superseding_run_id FROM storyos.proposal_revisions
                       WHERE owner_user_id=$1::text::uuid AND project_id=$2::text::uuid
                         AND proposal_id=$3::text::uuid AND revision_id=$8::text::uuid))",
            &[
                &owner,
                &project,
                &context.proposal_id,
                &revision_id,
                &validation,
                &candidate_text,
                &context.base_authoritative_revision_id,
                &context.prior_revision_id,
                &context.manuscript_block_id,
                &edited_operation_id,
                &prior_operation_candidate_text,
            ],
        )
        .await
    };
    let head_updates = async {
        client
            .execute(
                "UPDATE storyos.proposal_heads
                SET current_revision_id = $4::text::uuid
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid AND current_revision_id = $5::text::uuid",
                &[
                    &owner,
                    &project,
                    &context.proposal_id,
                    &revision_id,
                    &context.prior_revision_id,
                ],
            )
            .await
    };
    let receipt_row = async {
        client
            .execute(
                "INSERT INTO storyos.validation_receipts
               (owner_user_id, project_id, validation_receipt_id, proposal_id,
                proposal_revision_id, result, base_authoritative_revision_id,
                manuscript_block_id, candidate_text, reservation_state)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6, $7::text::uuid, $8::text::uuid, $9, 'unresolved')",
                &[
                    &owner,
                    &project,
                    &validation_receipt_id,
                    &context.proposal_id,
                    &revision_id,
                    &receipt_result,
                    &context.base_authoritative_revision_id,
                    &context.manuscript_block_id,
                    &candidate_text,
                ],
            )
            .await
    };
    let operation_row = async {
        let Some(operation_id) = &edited_operation_id else {
            return Ok(None);
        };
        client
            .execute(
                "UPDATE storyos.proposal_operations
                    SET candidate_text = $4
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid AND operation_id = $5::text::uuid",
                &[
                    &owner,
                    &project,
                    &context.proposal_id,
                    &candidate_text,
                    operation_id,
                ],
            )
            .await
            .map(Some)
    };
    let (revision_row, head_updates, receipt_row, operation_row) = tokio::join!(
        biased;
        revision_row,
        head_updates,
        receipt_row,
        operation_row,
    );
    one_row(revision_row, "the Proposal Revision has no row")?;
    if head_updates.map_err(unavailable)? != 1 {
        return Err(ProjectCommandError::BindingConflict);
    }
    one_row(receipt_row, "the Validation Receipt has no row")?;
    if operation_row
        .map_err(unavailable)?
        .is_some_and(|updated| updated != 1)
    {
        return Err(ProjectCommandError::BindingConflict);
    }
    Ok(())
}
