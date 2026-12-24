//! If the Undo of a Rejection opens the Operations again, and what the Undo of an edit below it does (ADR 0157).

/// What the Undo of a Rejection does with the rejected Operations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UndoRejectionLink {
    /// The Operations open again.
    Reopen,
    /// The Operations stay rejected.
    NoCard,
}

/// The stored facts of the Undo of a Rejection that decide its link.
#[derive(Clone, Copy, Debug)]
pub struct UndoRejectionLinkFacts {
    pub head_open: bool,
    /// A later version of the turn of the source Run of the Proposal is admitted.
    pub source_run_replaced: bool,
    /// The Proposal is a Reversal Proposal. A later version closes no such Proposal (ADR 0139).
    pub reversal: bool,
    /// An unresolved Operation reserves a Block of the rejected Operations.
    pub reservation_blocked: bool,
}

pub fn undo_rejection_link(facts: UndoRejectionLinkFacts) -> UndoRejectionLink {
    let answer_replaced = facts.source_run_replaced && !facts.reversal;
    if facts.head_open && !answer_replaced && !facts.reservation_blocked {
        UndoRejectionLink::Reopen
    } else {
        UndoRejectionLink::NoCard
    }
}

/// What the Undo of an edit of a candidate does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UndoCandidateEditLink {
    /// The candidate gets the text from before the edit.
    Restore,
    /// The Operation stays rejected and has no card, so nothing changes.
    NoCard,
    /// The head has a later text that no Compensation explains.
    Unavailable,
}

pub fn undo_candidate_edit_link(
    operation_rejected: bool,
    head_restores_edit: bool,
) -> UndoCandidateEditLink {
    match (operation_rejected, head_restores_edit) {
        (true, _) => UndoCandidateEditLink::NoCard,
        (false, true) => UndoCandidateEditLink::Restore,
        (false, false) => UndoCandidateEditLink::Unavailable,
    }
}
