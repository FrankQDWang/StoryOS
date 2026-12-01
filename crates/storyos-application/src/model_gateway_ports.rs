//! Ports and values of the Model Gateway dispatch sequence (ADR 0039).

use std::future::Future;
use std::time::Duration;

use secrecy::{ExposeSecret, SecretString};

use storyos_core::{
    ContextSourceClass, ModelAdapter, NativeStreamItem, OrdinaryPassageResolution, RetrievalBounds,
    StreamItemState, ToolExposure,
};
pub use storyos_core::{PriorInput, PriorResponseCalls, RequestBounds};

use crate::{ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError};

/// The most provisional Model Stream Events that an adapter sends to the sink in one commit
/// (ADR 0039, ADR 0054). Each terminal item event commits at once.
pub const PROVISIONAL_STREAM_EVENT_BOUND: usize = 64;

/// The longest time between two commits of one streamed exchange, also when no event arrives.
/// Thus the exchange sees a stale fence or a cancellation within this time (ADR 0054).
pub const PROVISIONAL_STREAM_COMMIT_INTERVAL: std::time::Duration =
    std::time::Duration::from_millis(/*millis*/ 500);

/// One closed model destination request.
#[derive(Clone, Debug, Eq, PartialEq)]
#[expect(
    clippy::large_enum_variant,
    reason = "a Run prepares one request at a time, so the size of a Create costs nothing"
)]
pub enum DestinationRequest {
    Create(CreateRequest),
    Retrieve(RetrieveRequest),
    Abort(AbortRequest),
}

impl DestinationRequest {
    pub fn attempt(&self) -> &RequestAttempt {
        match self {
            Self::Create(request) => &request.attempt,
            Self::Retrieve(request) => &request.attempt,
            Self::Abort(request) => &request.attempt,
        }
    }

    pub fn route(&self) -> &RequestRoute {
        match self {
            Self::Create(request) => &request.route,
            Self::Retrieve(request) => &request.route,
            Self::Abort(request) => &request.route,
        }
    }
}

/// The adapter and exact model of the Model Registration that the AgentRun pinned, and the
/// endpoint, Credential Reference, and request bounds of its use binding.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequestRoute {
    pub adapter: ModelAdapter,
    pub provider_model_id: String,
    /// The wire mapping revision of the pinned Registration.
    pub mapping_revision: String,
    /// The endpoint of the Processing Destination Identity evidence. The fake has none.
    pub endpoint: Option<String>,
    pub credential_reference: Option<CredentialReference>,
    /// `None` is an unknown bound, which blocks a real request.
    pub bounds: Option<RequestBounds>,
    /// The Reasoning Effort of the Run. Each request of the Run sends it, except the probe (ADR
    /// 0110 section 1). `None` for a Run of before the column, which sends no effort.
    pub reasoning_effort: Option<storyos_core::ReasoningEffort>,
}

/// Whether a request still needs its dispatch claim.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RequestAttempt {
    New,
    /// The exchange re-observes an Attempt that a lost claim committed. The adapter must not send
    /// the request again; an adapter that cannot re-observe reports OutcomeUnknown.
    Claimed(DispatchClaim),
}

/// What one Create request asks for.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CreatePurpose {
    /// The candidate of the active decision.
    Decision,
    /// The Host-managed summary of the Conversation for an active compaction. The request sends
    /// one Host instruction with the prior response reference, and no project content.
    CompactionSummary,
    /// One author-authorized qualification probe of a pending Tool entry (ADR 0049). The request
    /// sends the constant author message or a constant function output, and no project content.
    /// Its response makes no Agent Decision.
    ToolQualification(ToolProbeRequest),
    /// One RunStep of a capture (ADR 0094 section 5), with the kind of its input. The request
    /// sends the input of the capture and the Tool outputs of the Run, and it has no author
    /// message and no Chapter.
    MemoryCapture(storyos_core::CaptureInputKind),
    /// The one RunStep of a consolidation pass (ADR 0094 section 6). The request sends the
    /// current entries and the observations, and it has no author message and no Chapter.
    MemoryConsolidation,
    /// One RunStep of an intent pass (ADR 0101 section 4). The request sends the Character File
    /// and the Tool outputs of the Run, and it has no author message and no Chapter.
    IntentPass,
    /// One RunStep of a Subrun (ADR 0103 section 3A). The request sends the brief, the reference
    /// items, and the Tool outputs of the Subrun, and it has no author message and no Chapter.
    Subrun,
}

impl CreatePurpose {
    /// The purpose of a decision request of a Run of `kind`. A capture also needs the kind of
    /// its input `capture_input`, so a capture with no kind has no purpose.
    pub fn of_run(
        kind: storyos_core::AgentRunKind,
        capture_input: Option<storyos_core::CaptureInputKind>,
    ) -> Option<Self> {
        match kind {
            storyos_core::AgentRunKind::Author => Some(Self::Decision),
            storyos_core::AgentRunKind::MemoryCapture => capture_input.map(Self::MemoryCapture),
            storyos_core::AgentRunKind::MemoryConsolidation => Some(Self::MemoryConsolidation),
            storyos_core::AgentRunKind::IntentPass => Some(Self::IntentPass),
            storyos_core::AgentRunKind::Subrun => Some(Self::Subrun),
        }
    }
}

/// The probe of one Tool qualification request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolProbeRequest {
    FunctionCall,
    /// The output of the function call `call_id` of the earlier probe response, which the
    /// request continues with its prior response reference. `None` when the Conversation has no
    /// function call probe: the adapter refuses that request before dispatch.
    FunctionCallOutput {
        call_id: Option<String>,
    },
}

impl ToolProbeRequest {
    pub fn probe(&self) -> storyos_core::ToolProbe {
        match self {
            Self::FunctionCall => storyos_core::ToolProbe::FunctionCall,
            Self::FunctionCallOutput { .. } => storyos_core::ToolProbe::FunctionCallOutput,
        }
    }
}

/// One provider-neutral Create request for the active decision of one claimed AgentRun.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateRequest {
    pub attempt: RequestAttempt,
    pub purpose: CreatePurpose,
    pub route: RequestRoute,
    /// The author message of a Run of the author. A capture has none, so it is empty.
    pub author_message: String,
    /// The Chapter of a Run of the author. A capture has none, so it is empty.
    pub chapter_id: String,
    pub passage_resolution: Option<OrdinaryPassageResolution>,
    pub passage_input: Option<serde_json::Value>,
    /// The selected items of the active decision Context Assembly, in order, other than the
    /// earlier author messages and the earlier turns.
    pub context: Vec<RequestContextItem>,
    /// The exact texts of the earlier author messages that the later request of a compaction
    /// sends before the current input, oldest first (ADR 0093 section 6).
    pub earlier_author_messages: Vec<String>,
    /// The earlier turns of the Project Conversation that a decision request with a full input and
    /// no prior response sends (ADR 0102). The current input digest does not count them.
    pub earlier_turns: Option<storyos_core::EarlierTurns>,
    pub declared_targets: Vec<DeclaredTarget>,
    /// The exact text ranges that the author added to the message, in order.
    pub selection_references: Vec<storyos_core::AdmittedSelection>,
    /// The destination reference of the prior response that an incremental continuation sends.
    pub previous_response_reference: Option<String>,
    /// Whether the prior response read the current input of this request (ADR 0085).
    pub prior_input: PriorInput,
    /// Whether the prior response is a response of this Run with no function call (ADR 0110
    /// section 5).
    pub prior_response: PriorResponseCalls,
    /// The Tool Exposure of this RunStep. The adapter declares each exposed Tool as one function
    /// and sends no Tool for an empty Exposure (ADR 0084).
    pub tool_exposure: ToolExposure,
    /// The `tool_choice` of the finish rule (ADR 0091).
    pub tool_choice: storyos_core::ToolChoice,
    /// The place of the RunStep of this request against the limit of its Run (ADR 0103 section 5).
    pub run_step: storyos_core::RunStepPlace,
    /// The unknown predecessor Model Attempt that this one bounded successor replaces.
    pub successor_of: Option<String>,
    /// The function outputs of a continuation RunStep, in item order: one for each resolved
    /// ToolCall of the Run, from its selected `tool_result` Context item.
    pub tool_outputs: Vec<ToolOutput>,
    /// The call identifiers of the prior response that have no ToolCall, because the Host
    /// executed no call of the last RunStep. The request gives each of them the output
    /// `RunStepPlace::unexecuted_call_output` (ADR 0091 section 5).
    pub unexecuted_call_ids: Vec<String>,
}

/// One native function call of the Run and its projected output (ADR 0033: the request keeps
/// the native tool-call and result correlation).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolOutput {
    pub call_id: String,
    pub name: String,
    /// The validated arguments of the call as canonical JSON text.
    pub arguments: String,
    /// The bounded `tool_result` projection of the stored ToolCall.
    pub output: String,
    pub origin: ToolOutputOrigin,
}

/// Where the native function call of one output is. The response that the prior binding of the
/// request names decides it, not a RunStep position (ADR 0085 section 3).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolOutputOrigin {
    /// The response that the prior response reference names: an incremental request sends only
    /// the output.
    PriorResponse,
    /// An earlier RunStep of the Run: only a full input sends it again, with its call.
    EarlierStep,
}

/// One selected Context Assembly item that the request sends.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequestContextItem {
    pub source_class: ContextSourceClass,
    pub content: String,
    /// Whether the Provider conversation holds the item after the first request that sends it:
    /// the `SKILL.md` of a Skill of the Project Conversation (ADR 0089 section 5). Only a request
    /// with a full input and no prior response sends such an item, and the current input digest
    /// does not count it.
    pub full_input_only: bool,
}

impl RequestContextItem {
    /// The items of `selected` that a Create request sends. A request with the prior response
    /// reference `previous_response_reference` continues a Provider conversation that holds each
    /// `full_input_only` item, so it does not send such an item (ADR 0089 section 5).
    pub fn sent(selected: Vec<Self>, previous_response_reference: Option<&str>) -> Vec<Self> {
        match previous_response_reference {
            Some(_) => selected
                .into_iter()
                .filter(|item| !item.full_input_only)
                .collect(),
            None => selected,
        }
    }
}

/// The earlier turns that a Create request sends (ADR 0102 section 3). Only a request with a full
/// input and no prior response sends them: the Provider conversation of a prior response holds
/// them, and a qualification probe sends its own body.
pub fn sent_earlier_turns(
    earlier: Option<storyos_core::EarlierTurns>,
    previous_response_reference: Option<&str>,
    probe: bool,
) -> Option<storyos_core::EarlierTurns> {
    earlier.filter(|_| previous_response_reference.is_none() && !probe)
}

/// One admitted Proposal target that the request declares to the destination.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeclaredTarget {
    pub chapter_id: String,
    pub block_id: String,
    pub base_revision_id: String,
    pub collection: bool,
    pub kind: storyos_core::DeclaredTargetKind,
    /// The text of the block at its base revision, or the text of the pending candidate.
    pub block_text: String,
}

impl CreateRequest {
    /// The Host sentence of a request that continues its prior response (ADR 0110 section 5).
    pub fn host_sentence(&self) -> Option<&'static str> {
        self.previous_response_reference
            .as_ref()
            .and(self.prior_response.host_sentence())
    }

    /// The input of this request that the model reads, other than the Tool outputs and the Host
    /// instructions.
    pub fn current_input(&self) -> CurrentInput<'_> {
        CurrentInput {
            author_message: &self.author_message,
            chapter_id: &self.chapter_id,
            passage_resolution: self.passage_resolution,
            passage_input: self.passage_input.as_ref(),
            context: &self.context,
            declared_targets: &self.declared_targets,
            selection_references: &self.selection_references,
        }
    }

    /// Whether a capture request has the parts that each capture mapping sends: its input item
    /// and its output Tool. An adapter refuses a capture request without them before dispatch.
    pub fn capture_complete(&self) -> bool {
        let input = (self.context.iter())
            .any(|item| item.source_class == ContextSourceClass::MemoryCaptureInput);
        let output = (self.tool_exposure.tools.iter()).any(|tool| {
            tool.spec.operation == storyos_core::ToolOperation::RecordMemoryObservations
        });
        input && output
    }

    /// Whether a pass request has the form of each pass mapping (ADR 0094 section 6). It has an
    /// entries item or an observations item, the output Tool, and no prior response reference. A
    /// pass with only conflict items sends the entries and no observation (ADR 0094 section 7). A
    /// pass has one RunStep, so it continues no response. An adapter refuses a pass request
    /// without this form before dispatch.
    pub fn pass_complete(&self) -> bool {
        let observations = (self.context.iter()).any(|item| {
            matches!(
                item.source_class,
                ContextSourceClass::MemoryEntries | ContextSourceClass::MemoryObservations
            )
        });
        let output = (self.tool_exposure.tools.iter())
            .any(|tool| tool.spec.operation == storyos_core::ToolOperation::ApplyMemoryOperations);
        observations && output && self.previous_response_reference.is_none()
    }

    /// Whether an intent pass request has the form of each intent pass mapping (ADR 0101 section
    /// 4): exactly one file item and no item of another class than the Tool results of the Run,
    /// exactly the one output Tool, `tool_choice: "required"`, and no prior response reference. A
    /// background Run has no prior binding, so its second RunStep sends the full input with the
    /// Tool outputs of the Run (ADR 0085). An adapter refuses an intent pass request without this
    /// form before dispatch.
    pub fn intent_pass_complete(&self) -> bool {
        let class = |wanted: ContextSourceClass| {
            (self.context.iter())
                .filter(|item| item.source_class == wanted)
                .count()
        };
        let files = class(ContextSourceClass::CharacterFile);
        let others = self.context.len() - files - class(ContextSourceClass::ToolResult);
        let output = match self.tool_exposure.tools.as_slice() {
            [tool] => tool.spec.operation == storyos_core::ToolOperation::RecordCharacterIntent,
            _ => false,
        };
        files == 1
            && others == 0
            && output
            && self.tool_choice == storyos_core::ToolChoice::Required
            && self.previous_response_reference.is_none()
    }

    /// Whether a Subrun request has the form of each Subrun mapping (ADR 0103 section 3A):
    /// exactly one brief item, the Tool `finish`, and no prior response reference. A Subrun has
    /// no prior binding, so each RunStep sends the full input with the Tool outputs of the
    /// Subrun. An adapter refuses a Subrun request without this form before dispatch.
    pub fn subrun_complete(&self) -> bool {
        let briefs = (self.context.iter())
            .filter(|item| item.source_class == ContextSourceClass::SubrunBrief)
            .count();
        let finish = (self.tool_exposure.tools.iter())
            .any(|tool| tool.spec.operation == storyos_core::ToolOperation::Finish);
        briefs == 1 && finish && self.previous_response_reference.is_none()
    }
}

/// The input of a decision request that the model reads, other than the Tool outputs and the
/// Host instructions: the author message, the Chapter, the passage input, each selected Context
/// item that the message sends, each declared target, and each selection reference.
#[derive(Clone, Copy, Debug)]
pub struct CurrentInput<'a> {
    pub author_message: &'a str,
    pub chapter_id: &'a str,
    pub passage_resolution: Option<OrdinaryPassageResolution>,
    pub passage_input: Option<&'a serde_json::Value>,
    pub context: &'a [RequestContextItem],
    pub declared_targets: &'a [DeclaredTarget],
    pub selection_references: &'a [storyos_core::AdmittedSelection],
}

impl CurrentInput<'_> {
    /// One digest over the input. A continuation whose digest differs from that of its prior
    /// request sends its input again (ADR 0085), because the prior response read the earlier
    /// input.
    /// A compaction summary is history that the response of the later request holds (ADR 0055).
    pub fn digest(&self) -> String {
        let context: Vec<serde_json::Value> = self
            .context
            .iter()
            .filter(|item| {
                !item.full_input_only
                    && !matches!(
                        item.source_class,
                        ContextSourceClass::HostControl
                            | ContextSourceClass::ToolResult
                            | ContextSourceClass::ConversationSummary
                    )
            })
            .map(|item| serde_json::json!([item.source_class.name(), item.content]))
            .collect();
        let targets: Vec<serde_json::Value> = self
            .declared_targets
            .iter()
            .map(|target| {
                let kind = match target.kind {
                    storyos_core::DeclaredTargetKind::ChapterBlock => {
                        serde_json::json!("chapter_block")
                    }
                    storyos_core::DeclaredTargetKind::PendingCandidate => {
                        serde_json::json!("pending_candidate")
                    }
                    storyos_core::DeclaredTargetKind::JoinableBlock { distance } => {
                        serde_json::json!({ "joinable_block": distance })
                    }
                };
                serde_json::json!([
                    target.chapter_id,
                    target.block_id,
                    target.base_revision_id,
                    target.collection,
                    kind,
                    target.block_text,
                ])
            })
            .collect();
        // The passage input repeats the selected items with their source versions, which are new
        // in each RunStep. The Context items above carry their text.
        let passage_input = self.passage_input.cloned().map(|mut input| {
            if let Some(object) = input.as_object_mut() {
                object.remove("selected");
            }
            input
        });
        let text = storyos_core::canonical_json(&serde_json::json!({
            "author_message": self.author_message,
            "chapter_id": self.chapter_id,
            "passage_resolution": self.passage_resolution,
            "passage_input": passage_input,
            "context": context,
            "declared_targets": targets,
            "selection_references": self.selection_references,
        }));
        format!("sha256:{}", storyos_core::hex_sha256(text.as_bytes()))
    }
}

impl DeclaredTarget {
    /// The location that prose changes must match.
    pub fn location(&self) -> storyos_core::DeclaredLocation {
        storyos_core::DeclaredLocation {
            chapter_id: self.chapter_id.clone(),
            block_id: self.block_id.clone(),
            base_revision_id: self.base_revision_id.clone(),
            kind: self.kind,
        }
    }
}

/// One read of a retained response reference. It never sends the original request again.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RetrieveRequest {
    pub attempt: RequestAttempt,
    pub route: RequestRoute,
    pub purpose: RetrievePurpose,
    pub original_model_attempt_id: String,
    pub response_reference: String,
    /// The Proposal targets that the original Create declared, so that its result maps the same.
    pub declared_targets: Vec<DeclaredTarget>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RetrievePurpose {
    /// Reconciles an unknown create with its original result.
    OriginalResult,
    /// Looks for the late result of a predecessor after its successor was dispatched.
    LateResult,
}

/// A best-effort provider abort of one cancelled Model Attempt.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AbortRequest {
    pub attempt: RequestAttempt,
    pub route: RequestRoute,
    pub ticket: AbortTicket,
    pub response_reference: Option<String>,
}

/// Permission to abort one Model Attempt. The Model Gateway makes it only from a
/// `CommittedCancellation` that the store returned.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AbortTicket {
    model_attempt_id: String,
}

impl AbortTicket {
    pub fn model_attempt_id(&self) -> &str {
        &self.model_attempt_id
    }
}

/// A durable Model Attempt Cancellation of an in-flight Attempt, as the store reports it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedCancellation {
    pub model_attempt_id: String,
    pub response_reference: Option<String>,
    /// The Abort Destination Attempt that a lost claim already committed, if any.
    pub abort_attempt: RequestAttempt,
    pub route: RequestRoute,
}

impl CommittedCancellation {
    pub(crate) fn into_abort(self) -> DestinationRequest {
        DestinationRequest::Abort(AbortRequest {
            attempt: self.abort_attempt,
            route: self.route,
            ticket: AbortTicket {
                model_attempt_id: self.model_attempt_id,
            },
            response_reference: self.response_reference,
        })
    }
}

/// The committed dispatch claim of one Destination Attempt.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DispatchClaim {
    pub model_attempt_id: String,
}

/// The non-secret Wire Payload Projection that one preparation returns.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WirePayloadProjection {
    pub execution_profile: String,
    pub mapping_revision: String,
    pub digest: String,
    pub serialized_payload: Option<String>,
    /// The cache setting of a real request. The fake destination has no cache.
    pub cache_setting: Option<CacheSetting>,
}

/// The cache that a request asks for. A setting proves no cache hit and no saving.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CacheSetting {
    /// The destination applies its default implicit cache. The request asks for no explicit cache.
    DestinationDefault,
}

/// The cache use that the destination reports for one response. Unknown is never zero.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CacheUse {
    Reported { cached_input_tokens: u64 },
    Unknown,
}

/// One preparation: the projection to commit, and the single-use value for the exchange.
pub struct PreparedRequest<P> {
    pub projection: WirePayloadProjection,
    pub prepared: P,
}

/// A proven failure before the dispatch claim.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PreDispatchRefusal {
    CredentialUnavailable,
    UnsupportedRequest,
}

/// The complete result of one exchange. It has no error channel.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Observation {
    NotSubmitted,
    Rejected {
        reason: String,
    },
    Terminal(ModelResponse),
    OutcomeUnknown {
        response_reference: Option<ResponseReference>,
    },
}

/// A response reference that the destination reported before the result was known.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResponseReference {
    pub reference_id: String,
    pub retrieval: ReferenceRetrieval,
    pub reported_binding: ReportedBinding,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReferenceRetrieval {
    Unsupported,
    Supported { bounds: RetrievalBounds },
}

/// The binding that the destination reports for a reference. An absent value reports nothing.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReportedBinding {
    pub owner_user_id: Option<String>,
    pub conversation_id: Option<String>,
    pub destination_identity: Option<String>,
    pub mapping_revision: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ModelResponse {
    /// The terminal state of the whole response: `Complete`, `Incomplete`, `Failed`, or
    /// `Cancelled`. An item keeps its own state.
    pub state: StreamItemState,
    pub items: Vec<NativeStreamItem>,
    pub usage: ModelUsage,
    pub cache_use: CacheUse,
    pub response_reference: Option<String>,
}

/// Unknown usage is never zero usage.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ModelUsage {
    Reported {
        input_tokens: u64,
        output_tokens: u64,
    },
    Estimated {
        input_tokens: u64,
        output_tokens: u64,
    },
    Unknown,
}

/// What the store returns for one claimed AgentRun.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NextDispatchWork {
    Settled(CompleteAgentRun),
    Request(Box<DestinationRequest>),
    Abort(CommittedCancellation),
    /// The durable Decision has pending ToolCalls: the ToolDispatch phase dispatches them.
    ToolCalls,
}

/// Why an exchange must stop at its next durable boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StreamStop {
    StaleFence,
    Cancelled(CommittedCancellation),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StreamControl {
    Continue,
    Stop,
}

/// One result that the store records after an exchange or a refusal.
pub enum DispatchRecord<'a> {
    Refusal {
        refusal: PreDispatchRefusal,
        request: &'a DestinationRequest,
    },
    Exchange {
        claim: &'a DispatchClaim,
        request: &'a DestinationRequest,
        observation: Observation,
    },
}

/// Persistence for the Model Gateway sequence. Each operation is one committed transaction
/// with a check of the Run Lease fence.
pub trait ModelDispatchStore: Sync {
    /// Settles the phases that need no destination I/O, then returns the next request.
    /// `adapters` are the adapters of this Worker: background work gives way only to a queued
    /// Run of the author that this Worker can claim.
    fn next_dispatch_work(
        &self,
        claim: &ClaimedAgentRun,
        adapters: &'static [storyos_core::ModelAdapter],
    ) -> impl Future<Output = Result<NextDispatchWork, CompleteAgentRunError>> + Send;

    /// Commits the Destination Attempt, its Wire Payload Projection, and its Outbound
    /// Disclosure Event before I/O. `None` means the work changed; get the next work again.
    fn commit_dispatch_claim(
        &self,
        claim: &ClaimedAgentRun,
        request: &DestinationRequest,
        projection: &WirePayloadProjection,
    ) -> impl Future<Output = Result<Option<DispatchClaim>, CompleteAgentRunError>> + Send;

    /// Commits one ordered batch of Model Stream Events, or tells the exchange to stop. A
    /// `reference` is the response reference that the destination reported for the Attempt.
    fn append_model_stream_events(
        &self,
        claim: &ClaimedAgentRun,
        dispatch: &DispatchClaim,
        events: &[NativeStreamItem],
        reference: Option<&ResponseReference>,
    ) -> impl Future<Output = Result<Option<StreamStop>, CompleteAgentRunError>> + Send;

    /// Extends the Run Lease of the fenced claim. Returns the delay until the next renewal, or
    /// `None` when the claim has lost its lease.
    fn renew_agent_run_lease(
        &self,
        claim: &ClaimedAgentRun,
    ) -> impl Future<Output = Result<Option<Duration>, CompleteAgentRunError>> + Send;

    /// Commits one observation or one pre-dispatch refusal.
    fn record(
        &self,
        claim: &ClaimedAgentRun,
        record: DispatchRecord<'_>,
    ) -> impl Future<Output = Result<(), CompleteAgentRunError>> + Send;
}

/// The store-supplied receiver of the Model Stream Events of one exchange.
pub trait ModelStreamSink: Send {
    /// Commits the events; `Stop` tells the adapter to end the exchange.
    fn append(&mut self, events: &[NativeStreamItem])
    -> impl Future<Output = StreamControl> + Send;

    /// Commits the response reference of the exchange as soon as the destination reports it, so
    /// that a restart can still retrieve the original result.
    fn retain_reference(
        &mut self,
        reference: &ResponseReference,
    ) -> impl Future<Output = StreamControl> + Send;
}

/// The protocol projection of one destination. It cannot decide retry, fallback, or selection.
pub trait ModelProviderAdapter: Sync {
    /// The adapters of the Model Registrations whose AgentRuns this value can serve.
    const ADAPTERS: &'static [ModelAdapter];

    /// The single-use value of one preparation. It may hold a resolved credential.
    type Prepared: Send;

    /// Maps the request to its wire form, or refuses before the dispatch claim.
    fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> impl Future<Output = Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal>> + Send;

    /// Consumes the prepared value and reports one observation.
    fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> impl Future<Output = Observation> + Send;
}

/// The opaque name of one Provider credential.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CredentialReference(pub String);

/// A resolved credential value. It cannot be copied, printed, or serialized.
pub struct ResolvedCredential(SecretString);

impl ResolvedCredential {
    pub fn new(value: impl Into<SecretString>) -> Self {
        Self(value.into())
    }

    /// The value, at the place that sends it.
    pub fn expose(&self) -> &str {
        self.0.expose_secret()
    }
}

/// Resolves a Credential Reference during preparation, before the dispatch claim.
pub trait CredentialResolver: Sync {
    /// `None` makes the preparation a pre-dispatch refusal.
    fn resolve(
        &self,
        reference: &CredentialReference,
    ) -> impl Future<Output = Option<ResolvedCredential>> + Send;
}

/// One Contract Fault Point that the Model Gateway or the Tool Gateway reaches after a commit.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContractFaultPoint {
    DispatchClaimed,
    StreamCommitted,
    /// The store recorded the result of a compaction summary request.
    CompactionStaged,
    /// The durable Decision committed its ToolCalls, before the Tool Gateway resolves them. The
    /// store executes an in-process Host Tool call in that resolution.
    ToolCallsCommitted,
    /// The store committed the Context Assembly of one ToolCall, before its dispatch claim.
    ToolContextCommitted,
    /// The dispatch claim of one ToolCall committed, before its exchange.
    ToolDispatchClaimed,
}

/// Receives each reached Contract Fault Point. Production uses `NoContractFaults`.
pub trait ContractFaultObserver: Sync {
    fn reached(&self, point: ContractFaultPoint) -> impl Future<Output = ()> + Send;
}

/// The production observer. It does nothing.
pub struct NoContractFaults;

impl ContractFaultObserver for NoContractFaults {
    async fn reached(&self, _point: ContractFaultPoint) {}
}

/// The time source of the Model Gateway. The Worker waits on the runtime timer. A test supplies
/// a Deterministic Test Scheduler, so that a retry delay or a lease renewal is a test step.
pub trait GatewayClock: Sync {
    /// Completes when `delay` has elapsed.
    fn wait(&self, delay: Duration) -> impl Future<Output = ()> + Send;
}

#[cfg(test)]
#[path = "model_gateway_ports_tests.rs"]
mod tests;
