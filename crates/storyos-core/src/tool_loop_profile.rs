//! The tool loop profile of ADR 0091: the current Model Registrations, whose request mapping
//! declares the Host Tools. Only these Registrations bind a new Run (ADR 0097).

use crate::{
    COMPACTION_REQUIREMENT, CapabilityCombination, CapabilityEntries, CapabilityEvidence,
    ModelAdapter, ModelCapability, ModelCapabilityProfile, ModelRegistration, RECOVERY_REQUIREMENT,
};

/// The fake model mapping of the tool loop profile. Its script follows the finish rule.
pub const HOST_FAKE_TOOL_LOOP_MAPPING_REVISION: &str = "storyos.host-fake.mapping.v2";

/// The current Agent Plan mapping: the tool loop mapping with the Host instructions of the Tools
/// and the finish rule, strict functions, and the `tool_choice` of the finish rule (ADR 0091), the
/// stored Tool results (ADR 0093), the Skill sections (ADR 0089), the manuscript and Memory items
/// and Tools (ADR 0094, ADR 0095), the Host instructions of the Memory rules (ADR 0094), the
/// default writing rules for prose of each tool-loop request (ADR 0100), the instructions of the
/// two parts of a character file (ADR 0101), the section of the earlier turns of the Conversation
/// (ADR 0102), and the Host Tool `update_plan` with its paragraph of the Host instructions (ADR
/// 0103), the sentences of the limit of RunSteps (ADR 0103), the request of a Subrun (ADR 0103),
/// the Host Tool `start_subrun` with its paragraph of the Host instructions (ADR 0103), the Host
/// sentence after a response with no function call (ADR 0111), the final answer as the text beside
/// the `finish` call (ADR 0174), the `propose_edit` text of the removal of a block (ADR 0116), the
/// text of the Blocks that a `propose_edit` call can change (ADR 0117), the list `used_memory` of
/// the `finish` call of a Run of the author with its Host sentences (ADR 0131), the two ends of a
/// Run, the plain words of a text for the author, and the Host sentence after a response with no
/// function call and no answer (ADR 0111), the paragraph of the text that the model writes beside
/// its calls (ADR 0172), the open suggestions with the text of their new version (ADR 0117), the
/// sentence of an earlier turn with no answer, with its section after the earlier author messages
/// (ADR 0102), the cut answer of an earlier turn with its sentence (ADR 0177), the mark
/// `author_edited` of a character entry with its Host sentences (ADR 0171), the Host Tool
/// `propose_replacement` with its paragraph of the Host instructions, the section of the
/// replacement suggestion, and the search that goes on after a Block (ADR 0170), the sentence
/// of the read Chapters that the author changed, also of the earlier Runs of a continued response (ADR
/// 0173), the paragraph of a continued scene, the paragraph of a settled fact (issue 2784), the
/// paragraph of the facts that a new text states (issue 2785), the answer that speaks of a
/// suggestion after a `propose_edit` call (issue 2786), the paragraphs of what the reader and a
/// character know (issue 2783), the two paragraphs of the place of a text (ADR 0178), the kind and
/// the date of each research source (issue 2798), and the source of a statement in an observation and
/// in a Memory entry (issue 2800).
pub const AGENT_PLAN_MAPPING_REVISION: &str = "storyos.volcengine-agent-plan.responses.create.v44";

const STAGE_3_PROOF: CapabilityEvidence = CapabilityEvidence::Qualified {
    evidence: "Stage 3 contract proof of the Contract-Faithful Fake Destination",
};

pub const HOST_FAKE_TOOL_LOOP_CAPABILITY_PROFILE: ModelCapabilityProfile = ModelCapabilityProfile {
    revision: "storyos.host-fake.capability.v3",
    entries: CapabilityEntries {
        transport: STAGE_3_PROOF,
        native_text: STAGE_3_PROOF,
        structured_text: CapabilityEvidence::Unknown,
        continuation: STAGE_3_PROOF,
        streaming: STAGE_3_PROOF,
        implicit_cache: CapabilityEvidence::Unknown,
        explicit_cache: CapabilityEvidence::Unknown,
        native_compaction: CapabilityEvidence::Unknown,
        host_compaction: STAGE_3_PROOF,
        retrieval: STAGE_3_PROOF,
        abort: STAGE_3_PROOF,
        function_calling: CapabilityEvidence::Qualified {
            evidence: "Contract proof of the Contract-Faithful Fake Destination (ADR 0091)",
        },
    },
    context_window: None,
    combinations: &[CapabilityCombination {
        members: &[
            ModelCapability::Transport,
            ModelCapability::NativeText,
            ModelCapability::Continuation,
            ModelCapability::Streaming,
            ModelCapability::HostCompaction,
            ModelCapability::Retrieval,
            ModelCapability::Abort,
        ],
        evidence: STAGE_3_PROOF,
    }],
    reasoning_efforts: crate::AGENT_PLAN_REASONING_EFFORTS,
};

/// The fake model Registration of the Host fake destination and of the journeys. It replaces
/// `fa18`, because its profile lists the Reasoning Effort values (ADR 0110).
pub const HOST_FAKE_TOOL_LOOP_REGISTRATION: ModelRegistration = ModelRegistration {
    revision: "018f0000-0000-7001-8000-00000000fa32",
    adapter: ModelAdapter::HostFake,
    api_surface: "storyos.host-fake",
    provider_model_id: "host-fake",
    display_name: "StoryOS fake model",
    mapping_revision: HOST_FAKE_TOOL_LOOP_MAPPING_REVISION,
    requirement: COMPACTION_REQUIREMENT,
    capability_profile: &HOST_FAKE_TOOL_LOOP_CAPABILITY_PROFILE,
};

/// The current Agent Plan Registration: the qualified dated version `doubao-seed-2-1-pro-260915`
/// with qualified function calling and the mapping `v44`. Nothing is pending, so the link
/// authorizes no probe. A later provider version is a new Registration that the author approves
/// (ADR 0059). It replaces `fa58` with the mapping `v43`.
pub const AGENT_PLAN_REGISTRATION: ModelRegistration = ModelRegistration {
    revision: "018f0000-0000-7001-8000-00000000fa59",
    adapter: ModelAdapter::VolcengineAgentPlanResponses,
    api_surface: "volcengine.agent-plan.responses./api/plan/v3",
    provider_model_id: "doubao-seed-2-1-pro-260915",
    display_name: "豆包 Seed 2.1 Pro",
    mapping_revision: AGENT_PLAN_MAPPING_REVISION,
    requirement: RECOVERY_REQUIREMENT,
    capability_profile: &crate::AGENT_PLAN_CAPABILITY_PROFILE,
};
