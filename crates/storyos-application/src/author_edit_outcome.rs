use crate::AuthorEditSettlement;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedApplyAuthorEdit {
    pub correlation_id: String,
    pub canonical_command_digest: String,
    pub idempotency_key: String,
    pub expected_authoritative_revision_id: String,
    pub settlement: AuthorEditSettlement,
}

/// The outcome of the idempotency key of one Author Edit.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ApplyAuthorEditOutcome {
    Committed(Box<CommittedApplyAuthorEdit>),
    /// The key is closed, so no Author Edit of the key applies (ADR 0159).
    Closed,
}

/// The outcome of the idempotency key of one message.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CreateAgentRunOutcome {
    /// The message was admitted before the close, with this AgentRun.
    Committed {
        run_id: String,
        conversation_id: String,
    },
    /// The key is closed, so no message of the key makes an AgentRun.
    Closed,
}
