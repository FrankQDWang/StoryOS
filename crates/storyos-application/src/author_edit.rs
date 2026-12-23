use storyos_core::{AuthorEditConflict, AuthorEditNoEffect, AuthorEditRefusal, AuthorEditUnit};

use crate::{
    EditorClientBinding, EditorSessionId, ProjectCommandChallengeBinding, ProjectCommandSettlement,
    ProjectScope,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorCommandAdmissionIds {
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthoritativeAppliedIds {
    pub revision_id: String,
    pub payload_id: String,
    pub authoritative_commit_id: String,
    pub project_activity_event_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
/// Binds an edit to one current Proposal, pending Operation, Revision, and Block.
pub struct AuthorEditProposalTarget {
    pub proposal_id: String,
    pub operation_id: String,
    pub revision_id: String,
    pub manuscript_block_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApplyAuthorEditCommand {
    pub project_scope: ProjectScope,
    pub client_binding: EditorClientBinding,
    pub challenge_binding: ProjectCommandChallengeBinding,
    pub nonce_digest: String,
    pub canonical_command_bytes: Vec<u8>,
    pub correlation_id: String,
    pub ids: AuthorCommandAdmissionIds,
    pub editor_session_id: EditorSessionId,
    pub chapter_id: String,
    pub expected_authoritative_revision_id: String,
    pub expected_proposal_head_revision_ids: Vec<String>,
    pub proposal_target: Option<AuthorEditProposalTarget>,
    pub target_refs: Vec<String>,
    pub observed_ownership_partition: String,
    pub editor_contract_revision: String,
    pub undo_group_id: String,
    /// The earliest Author Action that the undo steps of this save take back (ADR 0150).
    pub compensated_source_sequence: Option<u64>,
    pub completed_intent_record_id: String,
    pub local_intent_sequence: u64,
    pub author_edit_units: Vec<AuthorEditUnit>,
}

/// The settled outcome of one Author Edit in the command sequence. It has no response record.
///
/// `A` is the applied record of the Author Edit profile and `Z` is the zero-authority effect.
/// The adapter owns both. `AuthorEditSettlement` is the acknowledgement that the adapter makes
/// from this settlement.
pub type AuthorEditCommandSettlement<A, Z> =
    ProjectCommandSettlement<A, AuthorEditNoEffect, AuthorEditConflict, AuthorEditRefusal, (), Z>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorEditSettlement {
    pub ids: AuthorCommandAdmissionIds,
    pub effect: AuthorEditSettlementEffect,
    pub receipt_created_at: String,
    pub completed_intent_record_id: String,
    pub local_intent_sequence: u64,
    /// The Editor Session after the first run of an applied edit, as its read gives it.
    pub editor_session: Option<crate::EditorSession>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AuthorEditSettlementEffect {
    AuthoritativeApplied {
        ids: AuthoritativeAppliedIds,
        body: String,
        blocks: Vec<crate::ManuscriptBlock>,
        author_action_sequence: u64,
        project_activity_position: u64,
    },
    ProposalRevised {
        proposal_revision_id: String,
        author_action_sequence: u64,
    },
    NoEffect {
        reason: AuthorEditNoEffect,
    },
    Conflicted {
        reason: AuthorEditConflict,
        current_authoritative_revision_id: String,
    },
    Refused {
        reason: AuthorEditRefusal,
    },
}

#[derive(Debug)]
pub enum AuthorEditError {
    BindingConflict,
    InvalidChallenge,
    AdmissionExpired,
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for AuthorEditError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BindingConflict => formatter.write_str("The Author Edit binding conflicts"),
            Self::InvalidChallenge => formatter.write_str("The Author Edit challenge is invalid"),
            Self::AdmissionExpired => formatter.write_str("The Author Command Admission expired"),
            Self::Unavailable(_) => formatter.write_str("The Author Edit store is unavailable"),
        }
    }
}

impl std::error::Error for AuthorEditError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unavailable(source) => Some(source.as_ref()),
            Self::BindingConflict | Self::InvalidChallenge | Self::AdmissionExpired => None,
        }
    }
}
