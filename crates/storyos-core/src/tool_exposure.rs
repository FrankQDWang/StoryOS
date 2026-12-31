//! The Tool Exposure of one RunStep (ADR 0034, ADR 0084, ADR 0090): the disposable projection of
//! the bound Tools that one Agent Plan request declares to the model. The Worker computes it from
//! the `active` Tool Registration of the current research binding of the Project, its
//! `compatible` compatibility Decision, and the qualified function calling entry of the pinned Model Registration. The
//! projection grants nothing, changes no Registration, and names no service: the model sees the
//! operation of a ToolSpec, and the Step Snapshot pins the Registration revision behind it. A
//! Model Registration of the tool loop profile also gets the Host Tools (ADR 0091).

use serde_json::{Value, json};

use crate::{
    AgentDecisionOutcome, AgentRunKind, CapabilityEvidence, IntakeField, NativeStreamItem,
    StreamItemRole, StreamItemState, ToolOperation, ToolRegistrationLifecycle, ToolSpec,
    model_registration, tool_registration,
};

/// The native type of the function call item of the Agent Plan route.
pub const FUNCTION_CALL_NATIVE_TYPE: &str = "function_call";

/// The compatibility Decision of one research binding.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolCompatibilityDecision {
    Compatible,
}

impl ToolCompatibilityDecision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Compatible => "tool_registration_compatible",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [Self::Compatible]
            .into_iter()
            .find(|decision| decision.as_str() == value)
    }
}

/// The Tool Registration of the current research binding of the Project, as the Worker reads it
/// at the RunStep.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BoundTool {
    /// The Registration revision that the use binding pins.
    pub registration_revision: String,
    pub lifecycle: ToolRegistrationLifecycle,
    /// `None` when the Decision is not of a known kind.
    pub compatibility: Option<ToolCompatibilityDecision>,
}

/// The facts of one RunStep that the Exposure reads.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExposureFacts<'a> {
    pub bound: &'a [BoundTool],
    /// The Model Registration revision that the AgentRun pinned.
    pub model_registration_revision: &'a str,
    /// Whether the pinned catalog of the Run has a Skill (ADR 0089).
    pub skill_catalog: bool,
    /// Whether the Conversation Memory Settings that the Run captured have `use_enabled`. A Run
    /// with no settings, as a background Run, has no use (ADR 0094).
    pub memory_use: bool,
    /// Whether the search by meaning is possible for the Run: the deployment has an embedding
    /// configuration, the vector store is available, and the Project of the Run has the
    /// embedding use binding of that configuration (ADR 0095).
    pub hybrid_search: bool,
    /// The kind of the Run. A background Run gets only the Tools of its kind (ADR 0094).
    pub run_kind: AgentRunKind,
}

impl ExposureFacts<'_> {
    /// Whether the RunStep declares this form of its Tool: a Run of the author declares the
    /// `finish` call with the list `used_memory`, and a Subrun the `finish` call with only the
    /// answer (ADR 0131). Each other Tool has one form.
    fn has_form(&self, spec: &ToolSpec) -> bool {
        match spec.operation {
            ToolOperation::Finish => {
                (spec.revision == crate::AUTHOR_FINISH_TOOL_SPEC.revision)
                    == (self.run_kind == AgentRunKind::Author)
            }
            _ => true,
        }
    }

    /// Whether the Tool Exposure of the RunStep has the Host Tool `operation`. Each Host Tool has
    /// one rule of the facts of the RunStep. `load_skill` and `read_skill_resource` need a Skill
    /// in the pinned catalog of the Run, so a Run with no Skill declares the Tools of before
    /// (ADR 0089).
    fn has_host_tool(&self, operation: ToolOperation) -> bool {
        match self.run_kind {
            // A capture reads the manuscript and Memory and ends with its output Tool (ADR 0094).
            // A Tool that a later ticket adds for the author stays out of a capture.
            AgentRunKind::MemoryCapture => {
                return match operation {
                    ToolOperation::SearchManuscript
                    | ToolOperation::ReadChapter
                    | ToolOperation::ReadMemoryEntry
                    | ToolOperation::RecordMemoryObservations => true,
                    ToolOperation::ApplyMemoryOperations
                    | ToolOperation::RecordCharacterIntent
                    | ToolOperation::UpdatePlan
                    | ToolOperation::StartSubrun
                    | ToolOperation::ProposeEdit
                    | ToolOperation::ProposeReplacement
                    | ToolOperation::SubmitResearch
                    | ToolOperation::ReadToolResult
                    | ToolOperation::Finish
                    | ToolOperation::LoadSkill
                    | ToolOperation::ReadSkillResource
                    | ToolOperation::WriteMemory
                    | ToolOperation::SearchMemory
                    | ToolOperation::HybridSearchManuscript
                    | ToolOperation::WebSearch
                    | ToolOperation::WebFetch => false,
                };
            }
            // A consolidation pass sends one request, and it declares only its output Tool (ADR
            // 0094).
            AgentRunKind::MemoryConsolidation => {
                return operation == ToolOperation::ApplyMemoryOperations;
            }
            // An intent pass declares only its output Tool (ADR 0101).
            AgentRunKind::IntentPass => {
                return operation == ToolOperation::RecordCharacterIntent;
            }
            // A Subrun only reads: it has each read Tool that the facts of its parent Run give
            // the parent, and `finish` (ADR 0103).
            AgentRunKind::Subrun => {
                return match operation {
                    ToolOperation::ReadChapter
                    | ToolOperation::SearchManuscript
                    | ToolOperation::Finish => true,
                    ToolOperation::ReadMemoryEntry | ToolOperation::SearchMemory => self.memory_use,
                    ToolOperation::HybridSearchManuscript => self.hybrid_search,
                    ToolOperation::RecordMemoryObservations
                    | ToolOperation::ApplyMemoryOperations
                    | ToolOperation::RecordCharacterIntent
                    | ToolOperation::UpdatePlan
                    | ToolOperation::StartSubrun
                    | ToolOperation::ProposeEdit
                    | ToolOperation::ProposeReplacement
                    | ToolOperation::SubmitResearch
                    | ToolOperation::ReadToolResult
                    | ToolOperation::LoadSkill
                    | ToolOperation::ReadSkillResource
                    | ToolOperation::WriteMemory
                    | ToolOperation::WebSearch
                    | ToolOperation::WebFetch => false,
                };
            }
            AgentRunKind::Author => {}
        }
        match operation {
            ToolOperation::LoadSkill | ToolOperation::ReadSkillResource => self.skill_catalog,
            ToolOperation::ProposeEdit
            | ToolOperation::ProposeReplacement
            | ToolOperation::SubmitResearch
            | ToolOperation::ReadToolResult
            | ToolOperation::ReadChapter
            | ToolOperation::SearchManuscript
            | ToolOperation::Finish => true,
            // Only a Run of the author records a plan (ADR 0103).
            ToolOperation::UpdatePlan => true,
            // Only a Run of the author starts a Subrun, so a Subrun starts no Subrun (ADR 0103).
            ToolOperation::StartSubrun => true,
            // A request of the author is not a read and not a capture of Memory, so the Tool does
            // not depend on the Conversation Memory Settings (ADR 0094).
            ToolOperation::WriteMemory => true,
            ToolOperation::ReadMemoryEntry | ToolOperation::SearchMemory => self.memory_use,
            ToolOperation::HybridSearchManuscript => self.hybrid_search,
            // Only a capture records observations, only a consolidation pass applies operations,
            // and only an intent pass records an intent.
            ToolOperation::RecordMemoryObservations
            | ToolOperation::ApplyMemoryOperations
            | ToolOperation::RecordCharacterIntent => false,
            // The web research Tools are Tools of the research binding, not Host Tools.
            ToolOperation::WebSearch | ToolOperation::WebFetch => false,
        }
    }
}

/// One Tool that the request declares.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExposedTool {
    /// The function name that the model sees: the operation of the ToolSpec.
    pub name: &'static str,
    pub registration_id: &'static str,
    pub registration_revision: &'static str,
    pub spec: &'static ToolSpec,
    /// Whether the declaration has the Work Note `note`: each Tool of a Run of the author other
    /// than `finish` (ADR 0144).
    pub work_note: bool,
}

/// The function declaration of one exposed Tool: provider-neutral data that the adapter
/// serializes. The parameters are the JSON Schema of the typed intake of the ToolSpec.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FunctionDeclaration {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: Value,
}

/// The Tool Exposure of one RunStep. An empty Exposure declares no Tool.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolExposure {
    pub tools: Vec<ExposedTool>,
}

impl ToolOperation {
    /// The function name that the model sees. It names no service.
    pub fn function_name(self) -> &'static str {
        match self {
            Self::WebSearch => "web_search",
            Self::WebFetch => "web_fetch",
            Self::Finish => "finish",
            Self::ProposeEdit => "propose_edit",
            Self::ProposeReplacement => "propose_replacement",
            Self::SubmitResearch => "submit_research",
            Self::ReadToolResult => "read_tool_result",
            Self::LoadSkill => "load_skill",
            Self::ReadSkillResource => "read_skill_resource",
            Self::ReadChapter => "read_chapter",
            Self::SearchManuscript => "search_manuscript",
            Self::HybridSearchManuscript => "hybrid_search_manuscript",
            Self::WriteMemory => "write_memory",
            Self::ReadMemoryEntry => "read_memory_entry",
            Self::SearchMemory => "search_memory",
            Self::RecordMemoryObservations => "record_memory_observations",
            Self::ApplyMemoryOperations => "apply_memory_operations",
            Self::RecordCharacterIntent => "record_character_intent",
            Self::UpdatePlan => "update_plan",
            Self::StartSubrun => "start_subrun",
        }
    }

    fn description(self) -> &'static str {
        match self {
            Self::WebSearch => {
                "Searches the web for pages that answer one query. Use it when the author request \
                 needs facts that the supplied text does not give."
            }
            Self::WebFetch => "Reads the text of up to 5 web pages that you give by URL.",
            // A Run of the author and a Subrun declare the same `finish` call. Their instructions
            // say who gets the answer (ADR 0111) and give the other end of the work, a text with
            // no function call (ADR 0111).
            Self::Finish => {
                "Ends your work on the request and gives your complete final answer in the \
                 argument answer. A text that you write beside a function call is not given."
            }
            Self::ProposeEdit => {
                "Proposes a change of blocks of the manuscript. You can change each block of the \
                 Working text and of each Chapter that you read in this work. Name each block by \
                 its block_id. StoryOS validates the change and opens a Proposal that waits for \
                 the decision of the author. For a block with an open suggestion, the new text \
                 takes the place of that suggestion. Give the complete new text of each changed \
                 block. An empty text removes the block, and line feeds add paragraphs after \
                 the block. When the function propose_replacement is supplied, do not use \
                 propose_edit to change a name, a title, or other words to new words in more \
                 than one paragraph: that is propose_replacement, also when a sentence then \
                 does not fit."
            }
            Self::ProposeReplacement => crate::propose_replacement::DESCRIPTION,
            Self::SubmitResearch => crate::submit_research::DESCRIPTION,
            Self::ReadToolResult => crate::read_tool_result::DESCRIPTION,
            Self::LoadSkill => crate::load_skill::DESCRIPTION,
            Self::ReadSkillResource => crate::read_skill_resource::DESCRIPTION,
            Self::ReadChapter => crate::read_chapter::DESCRIPTION,
            Self::SearchManuscript => crate::search_manuscript::DESCRIPTION,
            Self::HybridSearchManuscript => crate::hybrid_search_manuscript::DESCRIPTION,
            Self::WriteMemory => crate::write_memory::DESCRIPTION,
            Self::ReadMemoryEntry => crate::read_memory_entry::DESCRIPTION,
            Self::SearchMemory => crate::search_memory::DESCRIPTION,
            Self::RecordMemoryObservations => crate::record_memory_observations::DESCRIPTION,
            Self::ApplyMemoryOperations => crate::apply_memory_operations::DESCRIPTION,
            Self::RecordCharacterIntent => crate::record_character_intent::DESCRIPTION,
            Self::UpdatePlan => crate::update_plan::DESCRIPTION,
            Self::StartSubrun => crate::START_SUBRUN_DESCRIPTION,
        }
    }
}

impl IntakeField {
    fn name(self) -> &'static str {
        match self {
            Self::Query => "query",
            Self::ResultCount => "result_count",
            Self::UrlList => "urls",
        }
    }

    /// The JSON Schema of the field. Each field is required, and an optional field takes null,
    /// because a strict function schema requires each property.
    fn schema(self) -> Value {
        match self {
            Self::Query => json!({
                "type": "string",
                "description": "The search query, 1 to 512 characters."
            }),
            Self::ResultCount => json!({
                "type": ["integer", "null"],
                "description": "The number of results, 1 to 10. Null takes the default."
            }),
            Self::UrlList => json!({
                "type": "array",
                "items": {"type": "string"},
                "description": "1 to 5 absolute http or https URLs."
            }),
        }
    }
}

impl ExposedTool {
    pub fn declaration(&self) -> FunctionDeclaration {
        let mut properties = serde_json::Map::new();
        let mut required = Vec::new();
        for field in self.spec.intake_contract {
            properties.insert(field.name().to_owned(), field.schema());
            required.push(field.name());
        }
        let mut parameters = match self.spec.operation {
            ToolOperation::ProposeEdit => crate::propose_edit_parameters(),
            ToolOperation::ProposeReplacement => crate::propose_replacement::parameters(),
            ToolOperation::SubmitResearch => crate::submit_research::parameters(),
            ToolOperation::ReadToolResult => crate::read_tool_result::parameters(),
            ToolOperation::LoadSkill => crate::load_skill::parameters(),
            ToolOperation::ReadSkillResource => crate::read_skill_resource::parameters(),
            ToolOperation::ReadChapter => crate::read_chapter::parameters(),
            ToolOperation::SearchManuscript => crate::search_manuscript::parameters(),
            ToolOperation::HybridSearchManuscript => crate::hybrid_search_manuscript::parameters(),
            ToolOperation::WriteMemory => crate::write_memory::parameters(),
            ToolOperation::ReadMemoryEntry => crate::read_memory_entry::parameters(),
            ToolOperation::SearchMemory => crate::tool_spec::exact_search_parameters(),
            ToolOperation::RecordMemoryObservations => {
                crate::record_memory_observations::parameters()
            }
            ToolOperation::ApplyMemoryOperations => crate::apply_memory_operations::parameters(),
            ToolOperation::RecordCharacterIntent => crate::record_character_intent::parameters(),
            ToolOperation::UpdatePlan => crate::update_plan::parameters(),
            ToolOperation::StartSubrun => crate::start_subrun::parameters(),
            ToolOperation::Finish
                if self.spec.revision == crate::AUTHOR_FINISH_TOOL_SPEC.revision =>
            {
                crate::used_memory::author_finish_parameters()
            }
            ToolOperation::Finish => json!({
                "type": "object",
                "properties": {"answer": {
                    "type": "string",
                    "description": "The complete final answer, also a question that you must ask.",
                }},
                "required": ["answer"],
                "additionalProperties": false,
            }),
            ToolOperation::WebSearch | ToolOperation::WebFetch => json!({
                "type": "object",
                "properties": properties,
                "required": required,
                "additionalProperties": false,
            }),
        };
        if self.work_note {
            parameters["properties"][crate::WORK_NOTE] = crate::work_note::declaration();
            if let Some(required) = parameters["required"].as_array_mut() {
                required.insert(0, Value::from(crate::WORK_NOTE));
            }
        }
        FunctionDeclaration {
            name: self.name,
            description: self.spec.operation.description(),
            parameters,
        }
    }

    /// The identity of the declaration and of the Registration behind it.
    fn digest_value(&self) -> Value {
        let declaration = self.declaration();
        json!({
            "name": declaration.name,
            "description": declaration.description,
            "parameters": declaration.parameters,
            "registration_id": self.registration_id,
            "registration_revision": self.registration_revision,
            "spec_revision": self.spec.revision,
        })
    }
}

impl ToolExposure {
    pub fn empty() -> Self {
        Self { tools: Vec::new() }
    }

    pub fn is_empty(&self) -> bool {
        self.tools.is_empty()
    }

    /// The Exposure of the facts. A binding exposes its Tools only when the Registration
    /// revision is active and known, the Decision is compatible, and the pinned Model
    /// Registration has qualified function calling. Each other binding exposes nothing, and a
    /// second Tool of one function name stays out. The Host Tools that the facts permit follow.
    pub fn compute(facts: &ExposureFacts<'_>) -> Self {
        let Some(registration) =
            model_registration(facts.model_registration_revision).filter(|registration| {
                matches!(
                    registration.capability_profile.entries.function_calling,
                    CapabilityEvidence::Qualified { .. }
                )
            })
        else {
            return Self::empty();
        };
        let mut tools: Vec<ExposedTool> = Vec::new();
        let author = matches!(facts.run_kind, AgentRunKind::Author);
        let work_note = |spec: &ToolSpec| author && spec.operation != ToolOperation::Finish;
        // A background Run and a Subrun get no research Tool.
        let bound = match facts.run_kind {
            AgentRunKind::Author => facts.bound,
            AgentRunKind::MemoryCapture
            | AgentRunKind::MemoryConsolidation
            | AgentRunKind::IntentPass
            | AgentRunKind::Subrun => &[],
        };
        for bound in bound {
            if bound.lifecycle != ToolRegistrationLifecycle::Active
                || bound.compatibility != Some(ToolCompatibilityDecision::Compatible)
            {
                continue;
            }
            let Some(research) = tool_registration(&bound.registration_revision) else {
                continue;
            };
            for tool in research.tools {
                let name = tool.spec.operation.function_name();
                if tools.iter().any(|exposed| exposed.name == name) {
                    continue;
                }
                tools.push(ExposedTool {
                    name,
                    registration_id: research.id,
                    registration_revision: research.revision,
                    spec: tool.spec,
                    work_note: work_note(tool.spec),
                });
            }
        }
        let host = registration.host_tools();
        tools.extend(
            host.tools
                .iter()
                .filter(|spec| facts.has_host_tool(spec.operation) && facts.has_form(spec))
                .map(|spec| ExposedTool {
                    name: spec.operation.function_name(),
                    registration_id: host.id,
                    registration_revision: host.revision,
                    spec,
                    work_note: work_note(spec),
                }),
        );
        Self { tools }
    }

    /// The function declarations, in order.
    pub fn declarations(&self) -> Vec<FunctionDeclaration> {
        self.tools.iter().map(ExposedTool::declaration).collect()
    }

    /// One digest over the complete projection. Two Attempts with different digests are two
    /// transport continuations.
    pub fn digest(&self) -> String {
        let tools: Vec<Value> = self.tools.iter().map(ExposedTool::digest_value).collect();
        let text = crate::project_archive::canonical_json(&json!({ "tools": tools }));
        format!(
            "sha256:{}",
            crate::project_archive::hex_sha256(text.as_bytes())
        )
    }

    /// The record of the Step Snapshot: each exposed name with its Registration revision and
    /// ToolSpec revision, and the digest. A later validation reads it, never the current
    /// Registration.
    pub fn snapshot(&self) -> Value {
        let tools: Vec<Value> = self
            .tools
            .iter()
            .map(|tool| {
                let mut pinned = json!({
                    "name": tool.name,
                    "registration_id": tool.registration_id,
                    "registration_revision": tool.registration_revision,
                    "spec_revision": tool.spec.revision,
                });
                // Only a Tool that declares the Work Note names it (ADR 0144).
                if tool.work_note {
                    pinned["work_note"] = Value::Bool(true);
                }
                pinned
            })
            .collect();
        json!({ "digest": self.digest(), "tools": tools })
    }
}

/// Whether the native items of one response hold a complete function call. When such a response
/// makes no Agent Decision, its batch did not validate and derives no ToolCall: the Run settles
/// with the call as evidence. A validated batch is an Agent Decision that derives its ToolCalls.
pub fn requests_function(items: &[NativeStreamItem]) -> bool {
    items.iter().any(|item| {
        item.role == StreamItemRole::Tool
            && item.state == StreamItemState::Complete
            && item.native_type.as_deref() == Some(FUNCTION_CALL_NATIVE_TYPE)
    })
}

/// The refusal capability of a Run whose function request batch did not validate because no Tool
/// can execute the request now (ADR 0084): its pinned revision does not admit a new ToolCall now,
/// or this build does not have its pinned ToolSpec revision. The author sees one result sentence.
pub const RESEARCH_TOOL_UNAVAILABLE_CAPABILITY: &str = "research_tool_unavailable";

/// The refusal capability of a Run whose function request batch did not validate, from the
/// `label` of its `ToolCallBatchRefusal` on the Attempt evidence. A structural fault of the
/// response (a cut response, a native item that the request did not ask for, a call identifier
/// or a name that is missing or not valid, a repeated call identifier) has no refusal: no
/// function output can bind to its calls, so the Run completes with the results that it already
/// made, and the response is not a continuation binding (ADR 0091).
pub fn function_request_refusal_capability(label: &str) -> Option<&'static str> {
    match label {
        "tool_registration_unavailable" | "unknown_spec" => {
            Some(RESEARCH_TOOL_UNAVAILABLE_CAPABILITY)
        }
        _ => None,
    }
}

/// What the Host does with one terminal response after core validation (ADR 0084).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResponseDisposition {
    /// Core validation made an Agent Decision. The response settles as that decision.
    Decision,
    /// Core validation made an Agent Decision of a validated function request batch. The store
    /// derives one ToolCall for each member with the durable Decision, in state `pending`, and
    /// the Run continues to the Tool Gateway.
    ToolCallsPending,
    /// The response of an ordinary request made no Agent Decision and asks for a function: the
    /// batch did not validate. No ToolCall exists: the items and the usage stay as evidence, and
    /// the Run ends as `function_request_refusal_capability` says. A probe never gets this
    /// disposition.
    FunctionRequested,
    /// No Agent Decision and no function request: a probe response, or a reply that validation
    /// did not accept.
    NoDecision,
}

/// The facts of one terminal response that decide its disposition.
#[derive(Clone, Copy, Debug)]
pub struct ResponseFacts<'a> {
    /// The request was a Tool qualification probe (ADR 0049).
    pub probe: bool,
    pub outcome: &'a AgentDecisionOutcome,
    pub items: &'a [NativeStreamItem],
}

/// Decides the disposition of one terminal response. Each Create path uses it: the direct
/// Create, the original-result retrieval, and the successor of an unknown Create.
pub fn response_disposition(facts: &ResponseFacts<'_>) -> ResponseDisposition {
    match facts.outcome {
        AgentDecisionOutcome::Decision {
            kind: crate::AgentDecisionKind::ToolRequest { .. },
            ..
        } => ResponseDisposition::ToolCallsPending,
        AgentDecisionOutcome::Decision { .. } => ResponseDisposition::Decision,
        AgentDecisionOutcome::NoDecision if !facts.probe && requests_function(facts.items) => {
            ResponseDisposition::FunctionRequested
        }
        AgentDecisionOutcome::NoDecision => ResponseDisposition::NoDecision,
    }
}

#[cfg(test)]
#[path = "tool_exposure_tests.rs"]
mod tests;
