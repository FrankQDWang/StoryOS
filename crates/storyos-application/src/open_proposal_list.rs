use storyos_contracts::{
    OPEN_PROPOSAL_LIST_MAX_ENTRIES, OpenProposalListCompleteness, OpenProposalSource,
};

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

impl OpenProposalList {
    /// The list of a read of at most one item more than the limit.
    pub fn of(mut items: Vec<OpenProposalListItem>) -> Self {
        let completeness = if items.len() > OPEN_PROPOSAL_LIST_MAX_ENTRIES {
            items.truncate(OPEN_PROPOSAL_LIST_MAX_ENTRIES);
            OpenProposalListCompleteness::Truncated
        } else {
            OpenProposalListCompleteness::Complete
        };
        Self {
            items,
            completeness,
        }
    }
}
