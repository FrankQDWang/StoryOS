use std::future::Future;

use crate::{ProjectReadError, ProjectScope};

/// One inspectable current Block Proposal.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BlockProposalRecord {
    pub project_scope: ProjectScope,
    pub proposal_id: String,
    pub kind: String,
    pub revision_id: String,
    pub generation: String,
    pub validation: String,
    pub condition_refs: Vec<String>,
    pub source_condition: storyos_contracts::ProposalSourceConditionInspect,
    pub latest_acceptance_refusal: Option<crate::AcceptanceRefusal>,
    pub closure: String,
    pub operation_id: String,
    pub operation_resolution: String,
    pub operations: Vec<ProposalOperationRecord>,
    pub bundle_policy: String,
    pub chapter_id: String,
    pub manuscript_block_id: String,
    pub base_authoritative_revision_id: String,
    pub reservation_state: String,
    pub candidate_text: String,
    pub source: storyos_contracts::ProposalSourceInspect,
    pub validation_receipt_id: Option<String>,
    pub validation_receipt_result: Option<String>,
    pub revision_comparison: Option<storyos_core::RevisionComparison>,
}

/// One inspectable Proposal Operation incarnation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalOperationRecord {
    pub kind: storyos_core::ProposalOperationKind,
    pub candidate_text: String,
    /// The text of the Block in the base Revision, or `None` when that Revision does not have the Block.
    pub base_text: Option<String>,
    pub operation_id: String,
    pub manuscript_block_id: String,
    pub resolution: String,
    pub reservation_state: String,
    /// The explanation of the latest settled Decision that records this Operation, by the order of
    /// the Proposal Revisions. `open_proposal` gives none for a Reversal Proposal.
    pub explanation: String,
}

/// Reads one current Block Proposal under an already authenticated exact Project Scope.
pub trait ProposalReader: Sync {
    fn read_proposal(
        &self,
        scope: &ProjectScope,
        proposal_id: &str,
    ) -> impl Future<Output = Result<Option<BlockProposalRecord>, ProjectReadError>> + Send;
}

pub async fn open_proposal(
    reader: &impl ProposalReader,
    scope: &ProjectScope,
    proposal_id: &str,
) -> Result<Option<BlockProposalRecord>, ProjectReadError> {
    match reader.read_proposal(scope, proposal_id).await? {
        Some(mut record) if &record.project_scope == scope && record.proposal_id == proposal_id => {
            // A Reversal Proposal undoes an Acceptance, so the explanation of the source Decision is
            // not its reason.
            if record.kind == "reversal" {
                record
                    .operations
                    .iter_mut()
                    .for_each(|operation| operation.explanation.clear());
            }
            Ok(Some(record))
        }
        Some(_) | None => Ok(None),
    }
}
