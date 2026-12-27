use storyos_contracts::{OpenProposalListCompleteness, OpenProposalSource};

/// One open Proposal: closure `open` and at least one pending Operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenProposalListItem {
    pub proposal_id: String,
    pub revision_id: String,
    pub kind: String,
    pub source: OpenProposalSource,
}

/// The open Proposals of one Chapter, in Proposal identity order.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenProposalList {
    pub items: Vec<OpenProposalListItem>,
    pub completeness: OpenProposalListCompleteness,
}
