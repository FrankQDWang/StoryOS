//! Decide whether one staged active-context compaction may install.

use crate::{canonical_json, hex_sha256};

pub const ACTIVE_COMPACTION_REQUEST_PREFIX: &str = "Compact active context between calls.";
/// After the prefix, the words that name each RunStep position where the Host fake compacts, for
/// example `At RunSteps 0 1.`
pub const ACTIVE_COMPACTION_POSITIONS_PREFIX: &str = "At RunSteps";
pub const HOST_FAKE_COMPACTION_PRODUCER: &str = "host_fake_summary";
pub const HOST_FAKE_COMPACTION_OUTPUT: &str =
    "Bounded later-request summary. Semantic preservation is unknown.";
pub const COMPACTION_LOSS_SEMANTIC_PRESERVATION_UNKNOWN: &str = "semantic_preservation_unknown";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompactionInstallRefusal {
    RestrictedSource,
    ExactRequiredUnsatisfied,
    ChangedInput,
    SummaryOverItemLimit,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompactionInstallFacts {
    pub source_restricted: bool,
    pub exact_required_satisfied: bool,
    pub staged_input_digest: String,
    pub current_input_digest: String,
    /// Whether the summary fits the item token limit of the later request.
    pub summary_within_item_limit: bool,
}

/// Whether the Host fake compacts at the RunStep of `facts`. The prefix alone asks for one
/// compaction: at the first RunStep that compacts. The prefix with `At RunSteps <position> ...`
/// asks for a compaction at each named position.
fn host_fake_compacts(facts: &CompactionRequestFacts<'_>) -> bool {
    let Some(rest) = facts
        .author_message
        .strip_prefix(ACTIVE_COMPACTION_REQUEST_PREFIX)
    else {
        return false;
    };
    match rest
        .trim_start()
        .strip_prefix(ACTIVE_COMPACTION_POSITIONS_PREFIX)
    {
        Some(named) => named
            .split('.')
            .next()
            .unwrap_or_default()
            .split_whitespace()
            .any(|position| position == facts.decision_position),
        None => !facts.compacted_earlier,
    }
}

/// Digest the exact author message and Working Target captured for one install check.
pub fn active_context_input_digest(
    author_message: &str,
    chapter_revision_id: &str,
    chapter_body: &str,
) -> String {
    format!(
        "sha256:{}",
        hex_sha256(
            canonical_json(&serde_json::json!({
                "author_message": author_message,
                "chapter_revision_id": chapter_revision_id,
                "chapter_body": chapter_body,
            }))
            .as_bytes(),
        )
    )
}

/// Install only when the staged input is still current, unrestricted, and exact-required complete,
/// and the summary fits one Context item.
pub fn decide_compaction_install(
    facts: &CompactionInstallFacts,
) -> Result<(), CompactionInstallRefusal> {
    if facts.source_restricted {
        return Err(CompactionInstallRefusal::RestrictedSource);
    }
    if !facts.exact_required_satisfied {
        return Err(CompactionInstallRefusal::ExactRequiredUnsatisfied);
    }
    if facts.staged_input_digest != facts.current_input_digest {
        return Err(CompactionInstallRefusal::ChangedInput);
    }
    if !facts.summary_within_item_limit {
        return Err(CompactionInstallRefusal::SummaryOverItemLimit);
    }
    Ok(())
}

impl CompactionInstallRefusal {
    /// The recorded reason of the refusal.
    pub fn code(self) -> &'static str {
        match self {
            Self::RestrictedSource => "restricted_source",
            Self::ExactRequiredUnsatisfied => "exact_required_unsatisfied",
            Self::ChangedInput => "changed_input",
            Self::SummaryOverItemLimit => "summary_over_item_limit",
        }
    }
}

/// The durable state of the active compaction of one AgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompactionRecordState {
    Absent,
    /// The summary request has a dispatch claim and no recorded result.
    SummaryClaimed,
    Staged,
    /// The install check passed, and the Context Assembly of the later request is committed.
    Accepted,
    Installed,
    Refused,
}

/// The step of the active compaction phase before the decision request of the AgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompactionStep {
    /// No compaction applies, or the install refused: send the decision request with the
    /// ordinary continuation.
    OrdinaryRequest,
    /// Send the summary request through the Model Gateway, and stage its result.
    RequestSummary,
    /// Observe the summary request that a lost claim committed. It sends nothing again.
    ReobserveSummary,
    /// Install the staged result for the decision request, or refuse it.
    InstallOrRefuse,
    /// Send the decision request as the later request: the summary and a new transport.
    LaterRequest,
}

/// The share, in percent, of the window after the output bound at which compaction starts
/// (author decision on #1108).
pub const COMPACTION_THRESHOLD_PERCENT: u64 = 80;

/// The compaction threshold of one model and use binding: 80 percent of the window after the
/// output bound. `None` when the output bound fills the window.
pub fn compaction_threshold(window_tokens: u64, output_bound: u64) -> Option<u64> {
    window_tokens
        .checked_sub(output_bound)
        .filter(|room| *room > 0)
        .map(|room| room * COMPACTION_THRESHOLD_PERCENT / 100)
}

/// The facts that decide whether the next request compacts automatically.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CompactionTrigger {
    /// The context window of the profile, or `None` when no evidence states it.
    pub window_tokens: Option<u64>,
    /// The output bound of the use binding, or `None` when it is unknown.
    pub output_bound: Option<u64>,
    /// The reported input and output tokens of the last response of the chain, or `None` when
    /// the destination did not report them.
    pub prior_reported_tokens: Option<u64>,
    /// The counted tokens of the text that the request sends. The reported usage of the prior
    /// response counts each text that the Provider conversation already holds (ADR 0056).
    pub sent_input_tokens: u64,
}

/// Whether the expected input of the next request reaches the threshold. An unknown window, an
/// unknown output bound, or unreported usage gives no automatic compaction.
pub fn compaction_due(trigger: &CompactionTrigger) -> bool {
    match (
        trigger.window_tokens,
        trigger.output_bound,
        trigger.prior_reported_tokens,
    ) {
        (Some(window), Some(output_bound), Some(prior)) => {
            compaction_threshold(window, output_bound).is_some_and(|threshold| {
                prior.saturating_add(trigger.sent_input_tokens) >= threshold
            })
        }
        _ => false,
    }
}

/// The loaded facts of the first decision request of an AgentRun and the prior response of its
/// Conversation. The phase decides the compaction of the request from them.
#[derive(Clone, Copy, Debug)]
pub struct CompactionRequestFacts<'a> {
    pub model_registration_revision: &'a str,
    /// The stored request bounds of the use binding.
    pub budget_bounds: &'a str,
    pub author_message: &'a str,
    /// The decision Context Assembly of the request, or `None` when it does not decode.
    pub decision: Option<&'a crate::CurrentPassageAssemblyRecord>,
    /// The text of each declared target that the request sends.
    pub declared_target_texts: &'a [String],
    /// The reported input and output tokens of the prior response, or `None` when unreported.
    pub prior_reported_tokens: Option<u64>,
    /// The Decision of the prior response. The request sends the output of each of its calls.
    pub prior_decision_id: Option<&'a str>,
    /// Whether the prior response read the current input of the request.
    pub prior_input: crate::PriorInput,
    /// Whether the prior response is a response of this Run with no function call.
    pub prior_response: crate::PriorResponseCalls,
    /// The output text that the Host gives each call of the prior response that no selected tool
    /// result answers: the Host sentence for a call of the response with the `finish` call of an
    /// earlier Run (ADR 0111 section 4), and the sentence of an unexecuted call of a last RunStep
    /// (ADR 0091 section 5). The request sends these outputs.
    pub host_call_outputs: &'a [String],
    /// The Decision position of the RunStep of the request.
    pub decision_position: &'a str,
    /// Whether the Run compacted at an earlier RunStep.
    pub compacted_earlier: bool,
}

impl CompactionTrigger {
    /// The window of the pinned profile, the output bound of the use binding, and the expected
    /// input of the request.
    pub fn from_facts(facts: &CompactionRequestFacts<'_>) -> Self {
        Self {
            window_tokens: crate::model_registration(facts.model_registration_revision)
                .and_then(|registration| registration.capability_profile.context_window)
                .map(|window| window.tokens),
            output_bound: crate::BudgetBounds::parse(facts.budget_bounds)
                .and_then(crate::BudgetBounds::request_bounds)
                .map(|bounds| u64::from(bounds.max_output_tokens)),
            prior_reported_tokens: facts.prior_reported_tokens,
            sent_input_tokens: facts.decision.map_or(
                /*default*/ 0,
                |record| sent_input_tokens(record, facts),
            ),
        }
    }
}

/// The counted tokens of the text of `record` that the request sends (ADR 0056). A request with
/// no Tool result sends the new turn: each selected item, each selection reference text, and
/// each declared target text. A later RunStep sends the outputs of the calls of its prior
/// response, and the current input again only when the prior response did not read it (ADR 0085).
/// After a response of the Run with no function call, it sends the Host sentence in place of the
/// outputs (ADR 0110 section 5). The first request of a Run that continues the response with the
/// `finish` call of an earlier Run sends the output of each call of that response (ADR 0111).
/// The request continues a prior response, so it does not send the `SKILL.md` of a Skill of the
/// Conversation (ADR 0089 section 5) or the earlier turns of the Conversation (ADR 0102).
fn sent_input_tokens(
    record: &crate::CurrentPassageAssemblyRecord,
    facts: &CompactionRequestFacts<'_>,
) -> u64 {
    let current = record.selected.iter().filter(|item| {
        !crate::is_function_output(record, item)
            && !crate::is_conversation_skill(record, item)
            && !crate::is_earlier_turn(record, item)
    });
    if let Some(sentence) = facts.prior_response.host_sentence() {
        let sentence = crate::assemble_context::count_context_item_tokens(sentence);
        return match facts.prior_input {
            crate::PriorInput::Current => sentence,
            crate::PriorInput::Replaced => {
                input_tokens(current, record, facts.declared_target_texts) + sentence
            }
        };
    }
    let tool_results = crate::function_outputs(record);
    let host_call_outputs = facts
        .host_call_outputs
        .iter()
        .map(|output| crate::assemble_context::count_context_item_tokens(output));
    let outputs: u64 = tool_results
        .iter()
        .filter(|(source, _)| facts.prior_decision_id == Some(source.decision_id.as_str()))
        .map(|(_, item)| item.token_count)
        .chain(host_call_outputs)
        .sum();
    if !tool_results.is_empty() && facts.prior_input == crate::PriorInput::Current {
        return outputs;
    }
    input_tokens(current, record, facts.declared_target_texts) + outputs
}

/// The counted tokens of `items`, of each selection reference text of `record`, and of each
/// declared target text.
fn input_tokens<'r>(
    items: impl IntoIterator<Item = &'r crate::assemble_context::SelectedProjection>,
    record: &crate::CurrentPassageAssemblyRecord,
    declared_target_texts: &[String],
) -> u64 {
    let references = record
        .operation_requirement
        .selection_references
        .iter()
        .flatten()
        .filter_map(|admitted| admitted.selected_text.as_deref());
    let sent_texts = references
        .chain(declared_target_texts.iter().map(String::as_str))
        .map(crate::assemble_context::count_context_item_tokens);
    items
        .into_iter()
        .map(|item| item.token_count)
        .chain(sent_texts)
        .sum()
}

/// Whether the full input of the later request `later` reaches the window after the output
/// bound. The later request continues no prior response, so each text that it sends counts: the
/// summary, the current input, and each Tool result (ADR 0093). An unknown window or output bound
/// gives `false`.
pub fn later_request_too_long(
    model_registration_revision: &str,
    budget_bounds: &str,
    later: &crate::CurrentPassageAssemblyRecord,
    declared_target_texts: &[String],
) -> bool {
    conversation_too_long(&CompactionTrigger {
        window_tokens: crate::model_registration(model_registration_revision)
            .and_then(|registration| registration.capability_profile.context_window)
            .map(|window| window.tokens),
        output_bound: crate::BudgetBounds::parse(budget_bounds)
            .and_then(crate::BudgetBounds::request_bounds)
            .map(|bounds| u64::from(bounds.max_output_tokens)),
        prior_reported_tokens: Some(0),
        sent_input_tokens: input_tokens(&later.selected, later, declared_target_texts),
    })
}

/// Whether a decision request of a Run of the author is too long when it has no prior response.
/// Such a request sends its full input with the earlier turns of the Conversation and each Tool
/// result of the Run, so each text counts (ADR 0056, ADR 0102). The compaction trigger checks a
/// request that continues a prior response (ADR 0093).
pub fn full_decision_request_too_long(
    prior_response: bool,
    model_registration_revision: &str,
    budget_bounds: &str,
    decision: &crate::CurrentPassageAssemblyRecord,
    declared_target_texts: &[String],
) -> bool {
    !prior_response
        && later_request_too_long(
            model_registration_revision,
            budget_bounds,
            decision,
            declared_target_texts,
        )
}

/// Whether the decision request of a RunStep compacts first. The expected input can reach the
/// threshold at each RunStep, or the author message can ask the Host fake to compact (ADR 0093).
pub fn compaction_requested(facts: &CompactionRequestFacts<'_>) -> bool {
    (crate::model_registration(facts.model_registration_revision)
        .is_some_and(|registration| registration.adapter == crate::ModelAdapter::HostFake)
        && host_fake_compacts(facts))
        || compaction_due(&CompactionTrigger::from_facts(facts))
}

/// The decision request after the compaction phase.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DecisionRequestKind {
    /// The later request with the installed summary.
    Later,
    /// The request with the ordinary continuation.
    Ordinary,
    /// The AgentRun refuses before dispatch with `conversation_too_long`.
    TooLong,
}

/// Decides the decision request after the compaction phase. A compaction that started and did
/// not install leaves the full chain. When the expected input then reaches the window after the
/// output bound, the request cannot fit. When no prior response reference is usable, the request
/// sends the full input, and `full_input_too_long` says if it does not fit (ADR 0102).
pub fn decision_request_kind(
    installed: bool,
    compaction_started: bool,
    facts: Option<&CompactionRequestFacts<'_>>,
    full_input_too_long: bool,
) -> DecisionRequestKind {
    if installed {
        return DecisionRequestKind::Later;
    }
    match facts {
        Some(facts)
            if compaction_started
                && conversation_too_long(&CompactionTrigger::from_facts(facts)) =>
        {
            DecisionRequestKind::TooLong
        }
        _ if compaction_started && full_input_too_long => DecisionRequestKind::TooLong,
        _ => DecisionRequestKind::Ordinary,
    }
}

/// Whether the expected input reaches the window after the output bound. Then a request that
/// keeps the full chain cannot fit. An unknown window, output bound, or usage gives `false`.
pub fn conversation_too_long(trigger: &CompactionTrigger) -> bool {
    match (
        trigger.window_tokens,
        trigger.output_bound,
        trigger.prior_reported_tokens,
    ) {
        (Some(window), Some(output_bound), Some(prior)) => {
            prior.saturating_add(trigger.sent_input_tokens) >= window.saturating_sub(output_bound)
        }
        _ => false,
    }
}

/// Decides the next compaction step from the compaction request, the response chain of the
/// Conversation, and the record state. With no prior response, nothing is to be compacted. A
/// compaction that has a record continues, also when the request changes.
pub fn next_compaction_step(
    requested: bool,
    prior_response: bool,
    record: CompactionRecordState,
) -> CompactionStep {
    if !requested && record == CompactionRecordState::Absent {
        return CompactionStep::OrdinaryRequest;
    }
    match record {
        CompactionRecordState::Absent if prior_response => CompactionStep::RequestSummary,
        CompactionRecordState::Absent | CompactionRecordState::Refused => {
            CompactionStep::OrdinaryRequest
        }
        CompactionRecordState::SummaryClaimed => CompactionStep::ReobserveSummary,
        CompactionRecordState::Staged => CompactionStep::InstallOrRefuse,
        CompactionRecordState::Accepted | CompactionRecordState::Installed => {
            CompactionStep::LaterRequest
        }
    }
}

/// One known input of a compaction result.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CompactionKnownInput {
    ModelAttempt {
        id: String,
    },
    Manifest {
        id: String,
    },
    Projection {
        source_class: String,
        source_version: String,
    },
}

/// The facts of the prior decision Attempt of the Conversation that a compaction summarizes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompactionSource {
    pub model_attempt_id: String,
    pub manifest_id: String,
    /// The (source class, source version) of each selected Context item, in order.
    pub selected: Vec<(String, String)>,
    pub item_ids: Vec<String>,
}

/// The content of one compaction result from the observation of its summary request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StagedCompaction {
    pub producer: &'static str,
    pub mapping_revision: String,
    pub output_text: String,
    pub loss_facts: Vec<&'static str>,
    pub known_inputs: Vec<CompactionKnownInput>,
    pub preserved_item_ids: Vec<String>,
    /// `None` when the summary request supplied a summary, otherwise the refusal reason.
    pub refusal: Option<&'static str>,
}

/// The summary that one exchange of the summary request supplied, as the destination reported.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SummaryObservation {
    pub adapter: crate::ModelAdapter,
    pub mapping_revision: String,
    /// The complete summary text, or `None` for no complete result.
    pub summary: Option<String>,
}

/// The reason of a compaction that has no summary: the request got no complete result.
pub const COMPACTION_SUMMARY_UNAVAILABLE: &str = "summary_unavailable";

/// The Host-managed result of one summary request. Its known inputs are the prior decision
/// Attempt, its manifest, and each selected projection. Its semantic preservation is unknown.
pub fn stage_compaction(
    source: &CompactionSource,
    observation: SummaryObservation,
) -> StagedCompaction {
    let mut known_inputs = vec![
        CompactionKnownInput::ModelAttempt {
            id: source.model_attempt_id.clone(),
        },
        CompactionKnownInput::Manifest {
            id: source.manifest_id.clone(),
        },
    ];
    known_inputs.extend(
        source
            .selected
            .iter()
            .map(
                |(source_class, source_version)| CompactionKnownInput::Projection {
                    source_class: source_class.clone(),
                    source_version: source_version.clone(),
                },
            ),
    );
    let producer = match observation.adapter {
        crate::ModelAdapter::HostFake => HOST_FAKE_COMPACTION_PRODUCER,
        crate::ModelAdapter::VolcengineAgentPlanResponses => AGENT_PLAN_COMPACTION_PRODUCER,
    };
    let refusal = observation
        .summary
        .is_none()
        .then_some(COMPACTION_SUMMARY_UNAVAILABLE);
    StagedCompaction {
        producer,
        mapping_revision: observation.mapping_revision,
        output_text: observation.summary.unwrap_or_default(),
        loss_facts: vec![COMPACTION_LOSS_SEMANTIC_PRESERVATION_UNKNOWN],
        known_inputs,
        preserved_item_ids: source.item_ids.clone(),
        refusal,
    }
}

/// The text of the one complete assistant message of a summary response. A refusal, a tool
/// item, or a missing or incomplete message supplies no summary.
pub fn summary_text(items: &[crate::NativeStreamItem]) -> Option<String> {
    if items
        .iter()
        .any(|item| item.refusal.is_some() || item.role != crate::StreamItemRole::Assistant)
    {
        return None;
    }
    let mut messages = items.iter().filter(|item| item.text.is_some());
    let message = messages.next()?;
    (messages.next().is_none() && message.state == crate::StreamItemState::Complete)
        .then(|| message.text.clone())
        .flatten()
        .filter(|text| !text.trim().is_empty())
}

/// The producer of a summary that the Agent Plan route made.
pub const AGENT_PLAN_COMPACTION_PRODUCER: &str = "agent_plan_summary";

/// The Context Assembly of a summary request: the Purpose of active compaction and no selected
/// project content. The request sends one Host instruction, and the continuation chain of the
/// Conversation supplies the history. At a later RunStep, the request also sends the output of
/// each call in `sent_call_ids`, so the record keeps the `tool_result` item and source of each of
/// those calls (ADR 0085). The admission and the manifest then cover each sent result.
pub fn compaction_assembly_record(
    decision: &crate::CurrentPassageAssemblyRecord,
    sent_call_ids: &[&str],
) -> crate::CurrentPassageAssemblyRecord {
    let mut record = decision.clone();
    record.operation_requirement.purpose =
        crate::assemble_context::ContextPurpose::ActiveContextCompaction;
    let sent: Vec<crate::ToolResultSource> = decision
        .operation_requirement
        .tool_results
        .iter()
        .flatten()
        .filter(|source| sent_call_ids.contains(&source.call_id.as_str()))
        .cloned()
        .collect();
    let versions: Vec<String> = sent
        .iter()
        .map(crate::ToolResultSource::source_version)
        .collect();
    // The output of a load that waits for this request is a `skill_instruction` item.
    let outputs: Vec<(crate::ContextSourceClass, &String)> = decision
        .selected
        .iter()
        .filter(|item| crate::is_function_output(decision, item))
        .filter(|item| versions.contains(&item.source_version))
        .map(|item| (item.source_class, &item.source_version))
        .collect();
    let is_sent =
        |class: crate::ContextSourceClass, version: &String| outputs.contains(&(class, version));
    record
        .considered
        .retain(|item| is_sent(item.source_class, &item.source_version));
    record
        .selected
        .retain(|item| is_sent(item.source_class, &item.source_version));
    record.rejected.clear();
    record.operation_requirement.tool_results = (!sent.is_empty()).then_some(sent);
    record
}

/// Whether the summary fits the item token limit of the decision Context Assembly.
pub fn summary_fits_item(decision: &crate::CurrentPassageAssemblyRecord, summary: &str) -> bool {
    crate::assemble_context::count_context_item_tokens(summary)
        <= decision.operation_requirement.item_token_limit
}

/// The Context Assembly of the later request: the decision Context Assembly with the summary of
/// the same Conversation as the first selected item. The summary is a Derived Summary, so the
/// sufficiency of the Exact Required input does not change. Each Tool result whose candidate in
/// `candidates` has the stub form is a stub (ADR 0093 section 5). The summary replaces the
/// earlier turns of the Conversation (ADR 0102).
pub fn later_request_record(
    decision: &crate::CurrentPassageAssemblyRecord,
    compaction_id: &str,
    summary: &str,
    candidates: &[crate::ToolResultCandidate<'_>],
) -> crate::CurrentPassageAssemblyRecord {
    let mut record = decision.clone();
    crate::remove_earlier_turns(&mut record);
    crate::tool_result_context::stub_selected_results(&mut record, candidates);
    let token_count = crate::assemble_context::count_context_item_tokens(summary);
    record.considered.insert(
        /*index*/ 0,
        crate::assemble_context::ConsideredSource {
            source_class: crate::ContextSourceClass::ConversationSummary,
            source_version: compaction_id.to_owned(),
            token_count,
            eligible: true,
        },
    );
    record.selected.insert(
        /*index*/ 0,
        crate::assemble_context::SelectedProjection {
            source_class: crate::ContextSourceClass::ConversationSummary,
            source_version: compaction_id.to_owned(),
            projection_mode: crate::assemble_context::ProjectionMode::DerivedSummary,
            token_count,
            content: summary.to_owned(),
        },
    );
    record
}

#[cfg(test)]
#[path = "compact_active_context_tests.rs"]
mod tests;
