//! The Host Tools (ADR 0091): Tools whose Registration binds a built-in implementation that
//! StoryOS executes in its own process. A Host ToolCall has no Destination Attempt and no
//! Outbound Disclosure Event, and it gives the Agent no authority.

use crate::{
    AUTHOR_FINISH_TOOL_SPEC, ContextSourceClass, FINISH_TOOL_SPEC,
    HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC, LOAD_SKILL_TOOL_SPEC, ModelRegistration,
    PROPOSE_EDIT_TOOL_SPEC, READ_CHAPTER_TOOL_SPEC, READ_MEMORY_ENTRY_TOOL_SPEC,
    READ_SKILL_RESOURCE_TOOL_SPEC, READ_TOOL_RESULT_TOOL_SPEC,
    RECORD_MEMORY_OBSERVATIONS_TOOL_SPEC, SEARCH_MANUSCRIPT_TOOL_SPEC, SEARCH_MEMORY_TOOL_SPEC,
    SUBMIT_RESEARCH_TOOL_SPEC, ToolCallState, ToolOperation, ToolRegistrationKind, ToolResultText,
    ToolSpec, WRITE_MEMORY_TOOL_SPEC,
};

/// The Tool Registration of the Host Tools. It has no server, credential, or destination.
#[derive(Debug, Eq, PartialEq)]
pub struct HostToolRegistration {
    pub id: &'static str,
    pub revision: &'static str,
    pub kind: ToolRegistrationKind,
    pub adapter_revision: &'static str,
    pub tools: &'static [&'static ToolSpec],
}

/// The current Host Tools: the Host Tools of ADR 0091, `read_tool_result` (ADR 0093),
/// `load_skill` and `read_skill_resource` (ADR 0089), `read_chapter`,
/// `search_manuscript`, `hybrid_search_manuscript`, the Memory Tools `write_memory`,
/// `read_memory_entry`, and `search_memory`, the output Tool `record_memory_observations` of a
/// capture, the output Tool `apply_memory_operations` of a consolidation pass (ADR 0094, ADR
/// 0095), the output Tool `record_character_intent` of an intent pass (ADR 0101), and
/// `update_plan` and `start_subrun` (ADR 0103), and `propose_replacement` (ADR 0170). The Tools are
/// before `finish`: the form of a Subrun, then the form of a Run of the author with the list
/// `used_memory` (ADR 0131).
/// `ExposureFacts::has_host_tool` decides which of them a RunStep declares.
pub const HOST_TOOL_REGISTRATION: HostToolRegistration = HostToolRegistration {
    id: "host_tools",
    revision: "018f0000-0000-7001-8000-0000000e0111",
    kind: ToolRegistrationKind::Host,
    adapter_revision: "storyos.host-tool.v1",
    tools: &[
        &PROPOSE_EDIT_TOOL_SPEC,
        &SUBMIT_RESEARCH_TOOL_SPEC,
        &READ_TOOL_RESULT_TOOL_SPEC,
        &LOAD_SKILL_TOOL_SPEC,
        &READ_SKILL_RESOURCE_TOOL_SPEC,
        &READ_CHAPTER_TOOL_SPEC,
        &SEARCH_MANUSCRIPT_TOOL_SPEC,
        &HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC,
        &WRITE_MEMORY_TOOL_SPEC,
        &READ_MEMORY_ENTRY_TOOL_SPEC,
        &SEARCH_MEMORY_TOOL_SPEC,
        &RECORD_MEMORY_OBSERVATIONS_TOOL_SPEC,
        &crate::APPLY_MEMORY_OPERATIONS_TOOL_SPEC,
        &crate::RECORD_CHARACTER_INTENT_TOOL_SPEC,
        &crate::UPDATE_PLAN_TOOL_SPEC,
        &crate::START_SUBRUN_TOOL_SPEC,
        &crate::PROPOSE_REPLACEMENT_TOOL_SPEC,
        &FINISH_TOOL_SPEC,
        &AUTHOR_FINISH_TOOL_SPEC,
    ],
};

/// The Context source class of the settled result of the Host Tool `spec` (ADR 0095).
/// Each Host Tool of the manuscript or of the Memory has its own class, and each other Host Tool
/// gives a `tool_result` item. The output of a refused call is a `tool_result` item.
pub fn host_tool_result_class(spec: &ToolSpec) -> ContextSourceClass {
    match spec.operation {
        ToolOperation::ReadChapter => ContextSourceClass::ManuscriptReadResult,
        ToolOperation::SearchManuscript | ToolOperation::HybridSearchManuscript => {
            ContextSourceClass::ManuscriptSearchResult
        }
        ToolOperation::ReadMemoryEntry => ContextSourceClass::MemoryReadResult,
        ToolOperation::SearchMemory => ContextSourceClass::MemorySearchResult,
        ToolOperation::WebSearch
        | ToolOperation::WebFetch
        | ToolOperation::Finish
        | ToolOperation::ProposeEdit
        | ToolOperation::ProposeReplacement
        | ToolOperation::SubmitResearch
        | ToolOperation::ReadToolResult
        | ToolOperation::LoadSkill
        | ToolOperation::ReadSkillResource
        | ToolOperation::WriteMemory
        | ToolOperation::RecordMemoryObservations
        | ToolOperation::ApplyMemoryOperations
        | ToolOperation::RecordCharacterIntent
        | ToolOperation::UpdatePlan
        | ToolOperation::StartSubrun => ContextSourceClass::ToolResult,
    }
}

impl ModelRegistration {
    /// The Host Tools that the request mapping declares: each current mapping declares the current
    /// Host Tools (ADR 0097).
    pub fn host_tools(&self) -> &'static HostToolRegistration {
        &HOST_TOOL_REGISTRATION
    }
}

/// The Host Tool of the pinned revisions of a ToolCall. `None` is a ToolCall of another
/// Registration.
pub fn host_tool(registration_revision: &str, spec_revision: &str) -> Option<&'static ToolSpec> {
    (registration_revision == HOST_TOOL_REGISTRATION.revision)
        .then_some(HOST_TOOL_REGISTRATION.tools)?
        .iter()
        .copied()
        .find(|spec| spec.revision == spec_revision)
}

/// The result of a `finish` call of a Subrun beside a refused call of the same response (ADR 0091,
/// ADR 0111).
pub const FINISH_DOES_NOT_COUNT_RESULT: &str = "Another call of this response was refused, so this \
finish call does not count, the author did not get its answer, and the work continues. Correct the \
refused call, and then call finish again with the complete final answer.";

/// The same result for a Run of the author (ADR 0174).
pub const AUTHOR_FINISH_DOES_NOT_COUNT_RESULT: &str = "Another call of this response was refused, \
so this finish call does not count, the author did not get an answer, and the work continues. \
Correct the refused call. Then write the complete final answer as text, and call finish in the \
same response.";

/// The result of a refused `finish` call of a Run of the author with no text beside it and no
/// result of the Run for the author (ADR 0174).
pub const FINISH_WITH_NO_TEXT_RESULT: &str = "This finish call does not count, because your response \
had no text, so the author did not get an answer. Write the complete final answer as text, and call \
finish in the same response.";

/// What the Host knows when it settles a valid `finish` call, which is the last call of its
/// response.
#[derive(Clone, Copy, Debug)]
pub struct FinishFacts {
    /// Another call of the response was refused.
    pub refused_beside: bool,
    /// The response has a text that is not blank.
    pub text_beside: bool,
    /// StoryOS accepted a call of one of `AUTHOR_RESULT_FUNCTIONS` in a RunStep of the Run at or
    /// after the last one that read a Steering Input.
    pub author_result: bool,
}

/// The functions whose result the author sees after an accepted call, so that the Run can end with
/// no answer text (ADR 0174).
pub const AUTHOR_RESULT_FUNCTIONS: [&str; 3] = [
    ToolOperation::ProposeEdit.function_name(),
    ToolOperation::ProposeReplacement.function_name(),
    ToolOperation::SubmitResearch.function_name(),
];

/// The place where a Run gives its final answer with a `finish` call (ADR 0174).
#[derive(Clone, Copy, Debug)]
pub enum FinishAnswerPlace {
    /// The argument `answer`, in a Subrun.
    Argument,
    /// The text beside the call, in a Run of the author.
    Text,
}

/// The resolution of one valid `finish` call: its state, its refusal label, and its result, which is
/// empty when the call counts.
pub fn settle_finish_call(
    answer: FinishAnswerPlace,
    facts: FinishFacts,
) -> (ToolCallState, Option<&'static str>, ToolResultText) {
    let settled = |text| (ToolCallState::Settled, None, host_tool_result(text));
    match answer {
        FinishAnswerPlace::Argument if facts.refused_beside => {
            settled(FINISH_DOES_NOT_COUNT_RESULT)
        }
        FinishAnswerPlace::Text if facts.refused_beside => {
            settled(AUTHOR_FINISH_DOES_NOT_COUNT_RESULT)
        }
        FinishAnswerPlace::Text if !facts.text_beside && !facts.author_result => (
            ToolCallState::Refused,
            Some("finish_with_no_text"),
            host_tool_result(FINISH_WITH_NO_TEXT_RESULT),
        ),
        FinishAnswerPlace::Argument | FinishAnswerPlace::Text => settled(""),
    }
}

/// The result of a Host ToolCall with the text `text`.
pub fn host_tool_result(text: &str) -> ToolResultText {
    ToolResultText {
        text: text.to_owned(),
        digest: format!(
            "sha256:{}",
            crate::project_archive::hex_sha256(text.as_bytes())
        ),
        bytes: text.len(),
        shown_chapters: Vec::new(),
        unshown_blocks: crate::UnshownBlocks::default(),
    }
}
