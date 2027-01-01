//! The Model Provider Adapter of the Contract-Faithful Fake Destination.

mod capture_plan;
mod consolidation_plan;
mod create_plan;
mod embedding;
mod intent_plan;
mod load_plan;
mod propose_edit_plan;
mod propose_replacement_plan;
mod prose_changes;
mod read_chapter_plan;
mod read_memory_entry_plan;
mod read_plan;
mod recovery_plan;
mod research_plan;
mod search_manuscript_plan;
mod search_memory_plan;
mod skill_resource_plan;
mod stream_preview_plan;
mod subrun_plan;
mod tool_loop_plan;
mod update_plan_plan;
mod write_memory_plan;

pub use embedding::{
    EMBEDDING_INPUT_TOO_LONG, EMBEDDING_NOT_SUBMITTED_MARKER, EMBEDDING_REJECTION_MARKER,
    EMBEDDING_UNKNOWN_MARKER, FakeEmbeddingExchange, FakeEmbeddings, fake_vector,
};
pub use load_plan::LOAD_REASON;
pub use subrun_plan::{START_SUBRUN_SCRIPT, SUBRUN_ANSWER_PREFIX, SUBRUN_SCRIPT_TITLE};
pub use tool_loop_plan::LIMIT_ANSWER;
pub use update_plan_plan::{UPDATE_PLAN_SCRIPT, UPDATE_PLAN_STEPS};

use storyos_application::{
    CacheUse, CreatePurpose, CreateRequest, DestinationRequest, ModelProviderAdapter,
    ModelResponse, ModelStreamSink, ModelUsage, Observation, PreDispatchRefusal, PreparedRequest,
    RejectionCondition, ResponseReference, StreamControl, WirePayloadProjection,
};
use storyos_core::{
    ContextSourceClass, DeclaredTargetKind, HOST_FAKE_MAPPING_REVISION,
    HOST_FAKE_TOOL_LOOP_MAPPING_REVISION, ModelAdapter, RequestInput, RequestInputItem,
    StreamItemState,
};

const HOST_FAKE_EXECUTION_PROFILE: &str = "storyos.host-fake.execution.v1";

/// Derives every observation from the request alone, so a restart loses nothing.
pub struct FakeDestination;

/// The single-use prepared exchange of one fake request.
pub struct FakeExchange(FakePlan);

enum FakePlan {
    /// The planned response, its reference, and the partial items that the fake commits first.
    Create(
        create_plan::FakeCreate,
        String,
        Vec<storyos_core::NativeStreamItem>,
    ),
    UnknownCreate(Option<ResponseReference>),
    Observed(Observation),
}

impl ModelProviderAdapter for FakeDestination {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::HostFake];
    type Prepared = FakeExchange;

    #[tracing::instrument(skip_all, level = "debug")]
    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<FakeExchange>, PreDispatchRefusal> {
        let create = match request {
            DestinationRequest::Create(create) => create,
            DestinationRequest::Abort(abort) => {
                return Ok(PreparedRequest {
                    projection: projection(
                        wire_digest(&serde_json::json!({
                            "operation": "abort",
                            "model_attempt_id": abort.ticket.model_attempt_id(),
                            "response_reference": abort.response_reference,
                            "mapping_revision": HOST_FAKE_MAPPING_REVISION,
                        })),
                        /*serialized_payload*/ None,
                    ),
                    prepared: FakeExchange(FakePlan::Observed(Observation::Terminal(
                        ModelResponse {
                            state: storyos_core::StreamItemState::Complete,
                            items: Vec::new(),
                            usage: ModelUsage::Unknown,
                            cache_use: CacheUse::Unknown,
                            response_reference: abort.response_reference.clone(),
                        },
                    ))),
                });
            }
            DestinationRequest::Retrieve(retrieve) => {
                return Ok(PreparedRequest {
                    projection: projection(
                        wire_digest(&serde_json::json!({
                            "operation": "retrieve",
                            "response_reference": retrieve.response_reference,
                            "mapping_revision": HOST_FAKE_MAPPING_REVISION,
                        })),
                        /*serialized_payload*/ None,
                    ),
                    prepared: FakeExchange(FakePlan::Observed(recovery_plan::retrieve(retrieve))),
                });
            }
        };
        if create.purpose == CreatePurpose::CompactionSummary {
            return Ok(summary(create));
        }
        // A Subrun has no author message, so the fake reads the script of its reply from its
        // brief. The recorded request keeps the brief only as its Context item (ADR 0103).
        let recorded = create;
        let subrun;
        let create = if create.purpose == CreatePurpose::Subrun {
            subrun = with_brief(create);
            &subrun
        } else {
            create
        };
        // A decision request of the earlier mapping held the reply form (ADR 0091).
        if create.route.mapping_revision != HOST_FAKE_TOOL_LOOP_MAPPING_REVISION {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        // The real route refuses a capture request with no input item or no output Tool.
        if matches!(create.purpose, CreatePurpose::MemoryCapture(_)) && !create.capture_complete() {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        // The real route refuses a pass request with no entries item and no observations item, no
        // output Tool, or a prior response reference.
        if create.purpose == CreatePurpose::MemoryConsolidation && !create.pass_complete() {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        // The real route refuses an intent pass request with no file item, no output Tool, or a
        // prior response reference.
        if create.purpose == CreatePurpose::IntentPass && !create.intent_pass_complete() {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        // The real route refuses a Subrun request with no brief item, no `finish`, or a prior
        // response reference.
        if create.purpose == CreatePurpose::Subrun && !create.subrun_complete() {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        let mapping_revision = HOST_FAKE_TOOL_LOOP_MAPPING_REVISION;
        let input = recorded.input();
        let mut wire = current_input(recorded, &input);
        if let Some(sentence) = input.host_sentence() {
            wire["host_sentence"] = serde_json::json!(sentence);
        }
        wire["mapping_revision"] = serde_json::json!(mapping_revision);
        if let Some(reference) = &create.previous_response_reference {
            wire["previous_response_reference"] = serde_json::json!(reference);
        }
        wire["tool_choice"] = serde_json::json!(create.tool_choice.as_str());
        match create.purpose {
            CreatePurpose::MemoryCapture(kind) => {
                wire["purpose"] = serde_json::json!("memory_capture");
                wire["capture_input"] = serde_json::json!(match kind {
                    storyos_core::CaptureInputKind::Conversation => "conversation",
                    storyos_core::CaptureInputKind::Chapter => "chapter",
                });
            }
            CreatePurpose::MemoryConsolidation => {
                wire["purpose"] = serde_json::json!("memory_consolidation");
            }
            CreatePurpose::IntentPass => {
                wire["purpose"] = serde_json::json!("intent_pass");
            }
            CreatePurpose::Subrun => {
                wire["purpose"] = serde_json::json!("subrun");
            }
            CreatePurpose::Decision => {}
            CreatePurpose::CompactionSummary => {}
            CreatePurpose::ToolQualification(_) => {}
        }
        wire["tools"] = create
            .tool_exposure
            .tools
            .iter()
            .map(|tool| tool.name)
            .collect();
        // The record has each Tool output that the request sends, as the real wire sends it.
        wire["tool_outputs"] = (input.items.iter())
            .filter_map(|item| match item {
                RequestInputItem::CallOutput(position) => Some(&create.tool_outputs[*position]),
                RequestInputItem::CurrentInput { .. }
                | RequestInputItem::HostSentence(_)
                | RequestInputItem::FunctionCall(_)
                | RequestInputItem::UnexecutedCallOutput(_)
                | RequestInputItem::ChangedChapters => None,
            })
            .map(|output| serde_json::json!({"call_id": output.call_id, "output": output.output}))
            .collect();
        let unexecuted: Vec<&String> = (input.items.iter())
            .filter_map(|item| match item {
                RequestInputItem::UnexecutedCallOutput(position) => {
                    Some(&create.unexecuted_call_ids[*position])
                }
                RequestInputItem::CurrentInput { .. }
                | RequestInputItem::HostSentence(_)
                | RequestInputItem::FunctionCall(_)
                | RequestInputItem::CallOutput(_)
                | RequestInputItem::ChangedChapters => None,
            })
            .collect();
        if !unexecuted.is_empty() {
            wire["unexecuted_call_ids"] = serde_json::json!(unexecuted);
        }
        if input.items.contains(&RequestInputItem::ChangedChapters) {
            wire["changed_chapters"] =
                storyos_core::changed_chapters_sentence(&create.changed_chapters).into();
        }
        with_reasoning_effort(&mut wire, create);
        let bytes = storyos_core::canonical_json(&wire);
        let mut projection = projection(
            format!("sha256:{}", storyos_core::hex_sha256(bytes.as_bytes())),
            Some(bytes),
        );
        projection.mapping_revision = mapping_revision.to_owned();
        // A continuation rejection applies only to the first RunStep of a Run, unless the script
        // loses each reference, and a RunStep that continues from a recovered response is not
        // lost again.
        let run_create = tool_loop_plan::run_request(create);
        let later_step = !run_create.tool_outputs.is_empty()
            && !create
                .author_message
                .ends_with(recovery_plan::STEP_REFERENCE_EXPIRES);
        let rejection = create
            .previous_response_reference
            .as_deref()
            .filter(|_| !later_step)
            .and_then(recovery_plan::continuation_rejection);
        let after_recovery = create
            .previous_response_reference
            .as_deref()
            .is_some_and(recovery_plan::follows_recovery);
        let unknown = match create.successor_of {
            Some(_) => None,
            None if after_recovery => None,
            None => recovery_plan::unknown_create(
                &create.author_message,
                &projection.digest,
                mapping_revision,
            ),
        };
        let unanswered = recovery_plan::leaves_prior_calls_unanswered(create)
            .then_some(recovery_plan::UNANSWERED_CALL_REASON)
            .or_else(|| stub_names_unsent_call(create).then_some(STUB_CALL_MISSING_REASON))
            .or_else(|| {
                tool_loop_plan::outside_script(create)
                    .then_some(tool_loop_plan::UNSCRIPTED_REQUEST_REASON)
            });
        let rejected = unanswered
            .map(|reason| (RejectionCondition::NoCondition, reason))
            .or(rejection.map(|condition| (condition, "")));
        let plan = match (rejected, unknown) {
            (Some((condition, detail)), _) => FakePlan::Observed(Observation::Rejected {
                condition,
                detail: detail.to_owned(),
            }),
            (None, Some(reference)) => FakePlan::UnknownCreate(reference),
            (None, None) => {
                let planned = match create.purpose {
                    CreatePurpose::MemoryCapture(_) => capture_plan::plan(create),
                    CreatePurpose::MemoryConsolidation => consolidation_plan::plan(create),
                    CreatePurpose::IntentPass => intent_plan::plan(create),
                    CreatePurpose::Decision | CreatePurpose::Subrun => {
                        tool_loop_plan::plan(&run_create)
                    }
                    CreatePurpose::CompactionSummary => tool_loop_plan::plan(&run_create),
                    CreatePurpose::ToolQualification(_) => tool_loop_plan::plan(&run_create),
                };
                let preview = stream_preview_plan::partial_items(create, &planned);
                let reference = recovery_plan::mint_response_reference(
                    &projection.digest,
                    match create.successor_of {
                        Some(_) => recovery_plan::SUCCESSOR_RESPONSE,
                        None => recovery_plan::continuation_code(&create.author_message),
                    },
                    &planned.items,
                );
                FakePlan::Create(planned, reference, preview)
            }
        };
        Ok(PreparedRequest {
            projection,
            prepared: FakeExchange(plan),
        })
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn exchange(
        &self,
        prepared: FakeExchange,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let (planned, reference, preview) = match prepared.0 {
            FakePlan::Create(planned, reference, preview) => (planned, reference, preview),
            FakePlan::UnknownCreate(response_reference) => {
                return Observation::OutcomeUnknown { response_reference };
            }
            FakePlan::Observed(observation) => return observation,
        };
        let partial = (!preview.is_empty()).then_some(preview.as_slice());
        for events in partial.into_iter().chain([planned.items.as_slice()]) {
            if sink.append(events).await == StreamControl::Stop {
                return Observation::OutcomeUnknown {
                    response_reference: None,
                };
            }
        }
        Observation::Terminal(ModelResponse {
            state: storyos_core::StreamItemState::Complete,
            items: planned.items,
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: Some(reference),
        })
    }
}

/// `create` with the brief of the Subrun as its author message.
fn with_brief(create: &CreateRequest) -> CreateRequest {
    let brief = (create.context.iter())
        .find(|item| item.source_class == ContextSourceClass::SubrunBrief)
        .map(|item| item.content.clone());
    CreateRequest {
        author_message: brief.unwrap_or_default(),
        ..create.clone()
    }
}

/// The author message after the compaction prefix of the Host fake and the sentence that names
/// its RunStep positions, if any.
fn script_message(message: &str) -> &str {
    let Some(rest) = message.strip_prefix(storyos_core::ACTIVE_COMPACTION_REQUEST_PREFIX) else {
        return message;
    };
    let rest = rest.trim_start();
    match rest.strip_prefix(storyos_core::ACTIVE_COMPACTION_POSITIONS_PREFIX) {
        Some(named) => named
            .split_once('.')
            .map_or("", |(_, after)| after.trim_start()),
        None => rest,
    }
}

/// The reason of the rejection of a request with a stub that names a call that the request does
/// not send (#1507).
const STUB_CALL_MISSING_REASON: &str = "stub_call_missing";

/// Whether an output that `create` sends is a stub that names a call that the request does not
/// send: as its own call, or as the call that a read stub read (ADR 0093). A full input
/// sends the call of each output. A request with a prior response reference sends only the
/// outputs of the calls of that response.
fn stub_names_unsent_call(create: &CreateRequest) -> bool {
    let sent: Vec<&storyos_application::ToolOutput> = create
        .tool_outputs
        .iter()
        .filter(|output| {
            create.previous_response_reference.is_none()
                || output.origin == storyos_application::ToolOutputOrigin::PriorResponse
        })
        .collect();
    // The stub escapes each identity as the Host boundary does (ADR 0093).
    let escaped = |id: &str| {
        id.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let reads = |text: &str, id: &str| {
        let sentence = format!("with the call_id {}.", escaped(id));
        [
            format!("{sentence}</tool_result>"),
            format!("{sentence} The tool_sources tag"),
        ]
        .iter()
        .any(|end| text.contains(end.as_str()))
    };
    sent.iter()
        .filter(|output| output.output.contains("form=\"stub\""))
        .any(|output| {
            let own = format!("<tool_result source=\"{}\" ", escaped(&output.call_id));
            !output.output.starts_with(&own)
                || !sent.iter().any(|call| reads(&output.output, &call.call_id))
        })
}

/// The current input that a request sends, as `input` gives it. A changed input says that it
/// replaces the earlier input (ADR 0085).
fn current_input(create: &CreateRequest, input: &RequestInput) -> serde_json::Value {
    let Some(replaced) = input.current_input() else {
        return serde_json::json!({});
    };
    let mut wire = match &create.passage_input {
        Some(input) => input.clone(),
        None => serde_json::json!({
            "author_message": create.author_message,
            "chapter_id": create.chapter_id,
        }),
    };
    wire["context"] = create
        .context
        .iter()
        .filter(|item| {
            !matches!(
                item.source_class,
                ContextSourceClass::HostControl | ContextSourceClass::ToolResult
            )
        })
        .map(|item| {
            serde_json::json!({"source_class": item.source_class.name(), "content": item.content})
        })
        .collect();
    if !create.earlier_author_messages.is_empty() {
        wire["earlier_author_messages"] = serde_json::json!(create.earlier_author_messages);
    }
    if let Some(earlier) = &create.earlier_turns {
        wire["earlier_turns"] = serde_json::json!({
            "older_turns_left_out": earlier.older_turns_left_out,
            "turns": earlier.turns.iter().map(|turn| {
                (turn.messages.iter())
                    .map(|message| serde_json::json!([message.source.message_kind, message.text]))
                    .chain(turn.no_answer.map(|reason| serde_json::json!(["no_answer", reason])))
                    .collect::<Vec<_>>()
            }).collect::<Vec<_>>(),
        });
    }
    wire["declared_targets"] = create
        .declared_targets
        .iter()
        .map(|target| {
            let kind = match target.kind {
                DeclaredTargetKind::ChapterBlock => "chapter_block",
                DeclaredTargetKind::PendingCandidate => "pending_candidate",
                DeclaredTargetKind::JoinableBlock { .. } => "joinable_block",
            };
            serde_json::json!({"block_id": target.block_id, "kind": kind})
        })
        .collect();
    if replaced {
        wire["replaces_earlier_input"] = serde_json::json!(true);
    }
    wire
}

/// Records the Reasoning Effort of the Run as the real route sends it: each request except the
/// probe (ADR 0110).
fn with_reasoning_effort(wire: &mut serde_json::Value, create: &CreateRequest) {
    let probe = matches!(create.purpose, CreatePurpose::ToolQualification(_));
    if let (Some(effort), false) = (create.route.reasoning_effort, probe) {
        wire["reasoning"] = serde_json::json!({ "effort": effort.as_str() });
    }
}

/// The fixed Host-managed summary of the fake destination, as one complete assistant item.
fn summary(create: &CreateRequest) -> PreparedRequest<FakeExchange> {
    let mut wire = serde_json::json!({
        "operation": "compaction_summary",
        "previous_response_reference": create.previous_response_reference,
        "mapping_revision": HOST_FAKE_MAPPING_REVISION,
    });
    with_reasoning_effort(&mut wire, create);
    // The outputs that answer the calls of the prior response, as the tool loop wire sends them.
    let answers = !create.tool_outputs.is_empty() || !create.unexecuted_call_ids.is_empty();
    let serialized_payload = (answers || create.route.reasoning_effort.is_some()).then(|| {
        wire["tool_outputs"] = create
            .tool_outputs
            .iter()
            .map(|output| serde_json::json!({"call_id": output.call_id, "output": output.output}))
            .collect();
        if !create.unexecuted_call_ids.is_empty() {
            wire["unexecuted_call_ids"] = serde_json::json!(create.unexecuted_call_ids);
        }
        storyos_core::canonical_json(&wire)
    });
    let digest = wire_digest(&wire);
    if recovery_plan::leaves_prior_calls_unanswered(create) {
        return PreparedRequest {
            projection: projection(digest, serialized_payload),
            prepared: FakeExchange(FakePlan::Observed(Observation::Rejected {
                condition: RejectionCondition::NoCondition,
                detail: recovery_plan::UNANSWERED_CALL_REASON.to_owned(),
            })),
        };
    }
    let item = create_plan::assistant_item(
        "summary",
        StreamItemState::Complete,
        storyos_core::HOST_FAKE_COMPACTION_OUTPUT,
    );
    let reference = recovery_plan::mint_response_reference(&digest, /*code*/ 0, &[]);
    PreparedRequest {
        projection: projection(digest, serialized_payload),
        prepared: FakeExchange(FakePlan::Observed(Observation::Terminal(ModelResponse {
            state: storyos_core::StreamItemState::Complete,
            items: vec![item],
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: Some(reference),
        }))),
    }
}

fn projection(digest: String, serialized_payload: Option<String>) -> WirePayloadProjection {
    WirePayloadProjection {
        execution_profile: HOST_FAKE_EXECUTION_PROFILE.to_owned(),
        mapping_revision: HOST_FAKE_MAPPING_REVISION.to_owned(),
        digest,
        serialized_payload,
        cache_setting: None,
    }
}

fn wire_digest(wire: &serde_json::Value) -> String {
    format!(
        "sha256:{}",
        storyos_core::hex_sha256(storyos_core::canonical_json(wire).as_bytes())
    )
}

#[cfg(test)]
#[path = "stub_rejection_tests.rs"]
mod stub_rejection_tests;

#[cfg(test)]
#[path = "capture_refusal_tests.rs"]
mod capture_refusal_tests;

#[cfg(test)]
#[path = "pass_refusal_tests.rs"]
mod pass_refusal_tests;

#[cfg(test)]
#[path = "intent_plan_tests.rs"]
mod intent_plan_tests;

#[cfg(test)]
#[path = "tool_loop_plan_tests.rs"]
mod tool_loop_plan_tests;
