//! The input and the settlement of Withdraw Proposal.

use storyos_core::{WithdrawProposalConflict, WithdrawProposalNoEffect, WithdrawProposalRefusal};

use crate::{ActionApplied, EditorSessionId, ProjectCommandSettlement};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WithdrawalNote {
    Omitted,
    Present { text: String },
}

/// One author Withdrawal of an open Proposal from the writer Editor Session.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawProposalInput {
    pub editor_session_id: EditorSessionId,
    pub proposal_id: String,
    pub proposal_revision_id: String,
    pub expected_authoritative_revision_id: String,
    pub withdrawal_note: WithdrawalNote,
}

/// The closure change of one resolved Withdrawal.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalWithdrawn {
    pub preserved_generation: String,
    pub preserved_validation: String,
    pub withdrawal_event_id: String,
}

pub type WithdrawProposalSettlement = ProjectCommandSettlement<
    ActionApplied<ProposalWithdrawn>,
    WithdrawProposalNoEffect,
    WithdrawProposalConflict,
    WithdrawProposalRefusal,
>;
