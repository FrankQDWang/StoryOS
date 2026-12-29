//! The rule for the open Proposals that an Author Edit must name.

/// One open Proposal of the Chapter, as an Author Edit finds it.
#[derive(Clone, Copy, Debug)]
pub struct OpenProposalFacts {
    /// The edit names the current Revision of the Proposal.
    pub is_named: bool,
    /// The edit changes the candidate of another Proposal.
    pub is_beside_candidate: bool,
    /// The Proposal changes one Block, and not the Chapter, as a Reversal does.
    pub is_block_edit: bool,
    /// The edit names each Block that it changes.
    pub names_blocks: bool,
    /// The edit changes the Block of the Proposal.
    pub changes_its_block: bool,
}

/// Whether the edit must name the Proposal. An edit of a candidate changes no other Proposal, so it
/// needs none of the others. A named Proposal always counts, because its Revision must be current.
pub fn author_edit_needs_head(proposal: OpenProposalFacts) -> bool {
    let is_apart = proposal.is_block_edit && proposal.names_blocks && !proposal.changes_its_block;
    proposal.is_named || !(proposal.is_beside_candidate || is_apart)
}

#[cfg(test)]
#[path = "author_edit_proposal_head_tests.rs"]
mod tests;
