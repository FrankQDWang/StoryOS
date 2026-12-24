//! The Proposal that an Undo Acceptance places after it takes the text back (ADR 0076, ADR 0139).

/// The Proposal that an Undo Acceptance places for the accepted candidates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UndoAcceptanceLink {
    /// The open head has the accepted candidates: its Proposal opens again.
    Reopen,
    /// The head moved or is not open: a new Proposal with the accepted candidates.
    Derived,
}

/// The stored facts of an Undo Acceptance that decide its link.
#[derive(Clone, Copy, Debug)]
pub struct UndoAcceptanceLinkFacts {
    /// A later version of the turn of the source Run of the Proposal is admitted.
    pub source_run_replaced: bool,
    /// The head of the Proposal is open, and it is the accepted Revision, or only Undos of a
    /// Rejection came after it.
    pub head_current: bool,
    /// An unresolved Operation of another Proposal reserves a Block of the accepted Operations.
    pub reservation_blocked: bool,
}

/// The link of an Undo Acceptance: none for a change of a replaced answer or a reserved Block.
pub fn undo_acceptance_link(facts: UndoAcceptanceLinkFacts) -> Option<UndoAcceptanceLink> {
    if facts.source_run_replaced || facts.reservation_blocked {
        None
    } else if facts.head_current {
        Some(UndoAcceptanceLink::Reopen)
    } else {
        Some(UndoAcceptanceLink::Derived)
    }
}
