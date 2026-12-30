use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{HttpMethod, ProjectScope, QueryOperation};

pub const GET_PROPOSAL_REQUEST_SCHEMA_ID: &str = "storyos.query.proposal.request.v1";
pub const GET_PROPOSAL_RESPONSE_SCHEMA_ID: &str = "storyos.query.proposal.response.v1";

pub(super) const GET_PROPOSAL: QueryOperation = QueryOperation {
    operation_id: "getProposal",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/proposals/{proposal_id}",
    request_schema: GET_PROPOSAL_REQUEST_SCHEMA_ID,
    response_schema: GET_PROPOSAL_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Current Proposal"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Active release conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Request refused"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.getProposal.positive.v1",
};

pub const GET_PROPOSAL_PATH: &str = GET_PROPOSAL.path;
pub const GET_PROPOSAL_METHOD: &str = GET_PROPOSAL.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProposalSourceInspect {
    AgentRunDecision { run_id: String, decision_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProposalSourceConditionInspect {
    Absent,
    ProposalConflict {
        proposal_conflict_ref: String,
    },
    ProposalRecoveryConflict {
        proposal_recovery_conflict_ref: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalValidationReceiptInspect {
    Absent,
    Present {
        validation_receipt_id: String,
        result: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AcceptanceRefusalReason {
    StaleWriter,
    SessionChanged,
    InvalidChallenge,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AcceptanceRefusalBoundary {
    Challenge,
    WriterSession,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalAcceptanceRefusalInspect {
    Absent,
    Present(Box<AcceptanceRefusalInspect>),
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceRefusalInspect {
    pub refusal_id: String,
    pub correlation_id: String,
    pub reason: AcceptanceRefusalReason,
    pub boundary: AcceptanceRefusalBoundary,
    pub command_schema: String,
    pub refusal_profile_revision: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub limit_profile_revision: String,
    pub challenge_rate_policy_revision: String,
    pub recorded_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BlockProposalInspect {
    pub proposal_id: String,
    pub kind: String,
    pub revision_id: String,
    pub generation: String,
    pub validation: String,
    pub condition_refs: Vec<String>,
    pub source_condition: ProposalSourceConditionInspect,
    pub latest_acceptance_refusal: OptionalAcceptanceRefusalInspect,
    pub closure: String,
    pub operation_id: String,
    pub operation_resolution: String,
    pub operations: Vec<ProposalOperationInspect>,
    pub bundle_policy: String,
    pub chapter_id: String,
    pub manuscript_block_id: String,
    pub base_authoritative_revision_id: String,
    pub reservation_state: String,
    pub candidate_text: String,
    pub source: ProposalSourceInspect,
    pub validation_receipt: OptionalValidationReceiptInspect,
    pub revision_comparison: OptionalRevisionComparisonInspect,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalRevisionComparisonInspect {
    Absent,
    Present {
        base_authoritative_revision_id: String,
        candidate_revision_id: String,
        operation_id: String,
        spans: Vec<ReplacementSpanInspect>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplacementSpanInspect {
    pub base_from: u32,
    pub base_to: u32,
    pub candidate_from: u32,
    pub candidate_to: u32,
    pub base_text: String,
    pub candidate_text: String,
}

/// What a Proposal Operation does to its Block. A removal has the empty candidate text.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ProposalOperationKind {
    Replacement,
    Removal,
}

/// `base_text` is the text of the Block in the base Revision, or null when that Revision does not have the Block.
/// `text_run_id` is the Run that gave the candidate text of an open suggestion, when the author did not edit it since.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProposalOperationInspect {
    pub operation_kind: ProposalOperationKind,
    pub candidate_text: String,
    pub base_text: Option<String>,
    pub operation_id: String,
    pub manuscript_block_id: String,
    pub resolution: String,
    pub reservation_state: String,
    pub explanation: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text_run_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetProposalResponse {
    pub schema_id: String,
    pub correlation_id: String,
    #[ts(type = "ProjectScope")]
    pub project_scope: ProjectScope,
    pub proposal: BlockProposalInspect,
}
