//! Classify one BlockEditProposal open without changing Authoritative State.

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenBlockProposal<'a> {
    pub scope_matches: bool,
    /// The text of the Block that the model read.
    pub read_text: &'a str,
    /// The text of the Block at the Chapter Head. `None`: the Block or its Chapter is gone.
    pub current_text: Option<&'a str>,
    pub conflicting_reservation: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OpenBlockProposalResult {
    Applied,
    Refused { reason: OpenBlockProposalRefusal },
    Conflicted { reason: OpenBlockProposalConflict },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OpenBlockProposalRefusal {
    WrongScope,
    UnavailableTarget,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OpenBlockProposalConflict {
    /// The text of the Block is not the text that the model read (ADR 0173).
    ChangedBlock,
    ConflictingReservation,
}

/// Classify one prose-handler Block Proposal against exact Scope, target text, and reservation.
/// A change of another Block, of the place, or of the form of the Block does not refuse it.
pub fn open_block_proposal(command: &OpenBlockProposal<'_>) -> OpenBlockProposalResult {
    if !command.scope_matches {
        return OpenBlockProposalResult::Refused {
            reason: OpenBlockProposalRefusal::WrongScope,
        };
    }
    let Some(current_text) = command.current_text else {
        return OpenBlockProposalResult::Refused {
            reason: OpenBlockProposalRefusal::UnavailableTarget,
        };
    };
    if current_text != command.read_text {
        return OpenBlockProposalResult::Conflicted {
            reason: OpenBlockProposalConflict::ChangedBlock,
        };
    }
    free_of_reservation(command.conflicting_reservation)
}

/// Classify the edit of a candidate. The Proposal keeps its base, so the Block must be in this base,
/// and no other Proposal reserves it.
pub fn edit_candidate(
    block_in_base: bool,
    conflicting_reservation: bool,
) -> OpenBlockProposalResult {
    if !block_in_base {
        return OpenBlockProposalResult::Refused {
            reason: OpenBlockProposalRefusal::UnavailableTarget,
        };
    }
    free_of_reservation(conflicting_reservation)
}

fn free_of_reservation(conflicting_reservation: bool) -> OpenBlockProposalResult {
    match conflicting_reservation {
        true => OpenBlockProposalResult::Conflicted {
            reason: OpenBlockProposalConflict::ConflictingReservation,
        },
        false => OpenBlockProposalResult::Applied,
    }
}

impl OpenBlockProposalResult {
    /// The stored reason of a Block that does not open, or `None` when it opens.
    pub fn refusal_reason(&self) -> Option<&'static str> {
        match self {
            Self::Applied => None,
            Self::Refused {
                reason: OpenBlockProposalRefusal::WrongScope,
            } => Some("wrong_scope"),
            Self::Refused {
                reason: OpenBlockProposalRefusal::UnavailableTarget,
            } => Some("unavailable_target"),
            // The stored records and the public contract keep the earlier name.
            Self::Conflicted {
                reason: OpenBlockProposalConflict::ChangedBlock,
            } => Some("changed_head"),
            Self::Conflicted {
                reason: OpenBlockProposalConflict::ConflictingReservation,
            } => Some("conflicting_reservation"),
        }
    }

    /// Core-issued Validation Receipt result for one successful open.
    pub fn validation_receipt_result(&self) -> Option<&'static str> {
        match self {
            Self::Applied => Some("valid"),
            Self::Refused { .. } | Self::Conflicted { .. } => None,
        }
    }
}

#[cfg(test)]
#[path = "open_block_proposal_tests.rs"]
mod tests;
