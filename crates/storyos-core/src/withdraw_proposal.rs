//! Classify one explicit Withdrawal of an open Proposal.

use super::TransitionOutcome;
use crate::transition_outcome::reason_codes;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawProposal {
    pub scope_matches: bool,
    pub admission_valid: bool,
    pub proposal_revision_current: bool,
    pub closure_open: bool,
    pub terminal_supersession: bool,
    pub expected_target_matches_head: bool,
}

pub type WithdrawProposalResult = TransitionOutcome<
    (),
    WithdrawProposalNoEffect,
    WithdrawProposalConflict,
    WithdrawProposalRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WithdrawProposalConflict {
    ChangedHead,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WithdrawProposalRefusal {
    WrongScope,
    WrongAdmission,
    StaleProposalRevision,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WithdrawProposalNoEffect {
    TerminalSupersession,
    ClosureNotOpen,
}

reason_codes!(WithdrawProposalConflict { ChangedHead => "changed_head" });
reason_codes!(WithdrawProposalRefusal {
    WrongScope => "wrong_scope",
    WrongAdmission => "wrong_admission",
    StaleProposalRevision => "stale_proposal_revision",
});
reason_codes!(WithdrawProposalNoEffect {
    TerminalSupersession => "terminal_supersession",
    ClosureNotOpen => "closure_not_open",
});

/// Classify one Withdrawal by the author.
pub fn withdraw_proposal(command: &WithdrawProposal) -> WithdrawProposalResult {
    if !command.scope_matches {
        return TransitionOutcome::Refused(WithdrawProposalRefusal::WrongScope);
    }
    if command.terminal_supersession {
        return TransitionOutcome::NoEffect(WithdrawProposalNoEffect::TerminalSupersession);
    }
    if !command.proposal_revision_current {
        return TransitionOutcome::Refused(WithdrawProposalRefusal::StaleProposalRevision);
    }
    if !command.admission_valid {
        return TransitionOutcome::Refused(WithdrawProposalRefusal::WrongAdmission);
    }
    if !command.closure_open {
        return TransitionOutcome::NoEffect(WithdrawProposalNoEffect::ClosureNotOpen);
    }
    if !command.expected_target_matches_head {
        return TransitionOutcome::Conflicted(WithdrawProposalConflict::ChangedHead);
    }
    TransitionOutcome::Applied(())
}

#[cfg(test)]
#[path = "withdraw_proposal_tests.rs"]
mod tests;
