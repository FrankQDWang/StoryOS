//! The script of the fake model (ADR 0091, ADR 0111): the fake calls `finish` with the final
//! answer in its argument `answer` in each request with `tool_choice: "required"`. Other author
//! messages script the other cases of the finish rule and the RunStep limit:
//!
//! - `SCRIPT:text_answer` gets the final answer as a text with no function call, which ends the
//!   Run (ADR 0111).
//! - A message that ends with `SCRIPT:blank_before_finish` gets a response with no text and no
//!   function call when each function output of the request answers the prior response.
//! - `SCRIPT:propose_blank_before_finish` gets a `propose_edit` call alone in the first request
//!   (`propose_edit_plan`), and then the response of `SCRIPT:blank_before_finish`.
//! - `SCRIPT:blank_first` gets a response with no text and no function call in the first request.
//! - `SCRIPT:always_blank` gets a response with no text and no function call in each request. The
//!   fake rejects a request with `tool_choice: "none"` before the last RunStep, and a request of
//!   the last RunStep with another `tool_choice`.
//! - `SCRIPT:empty_final_answer` gets a `finish` call with an empty `answer`.
//! - `SCRIPT:refuse <name> <arguments>` gets a call of `<name>` with the `<arguments>` text
//!   before the `finish` call of the first request. The later requests are as usual, so the
//!   model corrects the call. The script can follow the compaction prefix, so a Run that compacts
//!   has a second RunStep.
//! - `SCRIPT:never_finish` gets a call of an unexposed name beside each `finish` call, so no
//!   `finish` call counts. Its request with `tool_choice: "none"` gets a text and a `finish`
//!   call, and `SCRIPT:never_finish_quietly` gets only the `finish` call.
//! - `SCRIPT:submit_research ...` gets the research script of `research_plan`.
//! - `SCRIPT:read_tool_result ...` gets the read script of `read_plan`.
//! - `SCRIPT:load_skill ...` gets the load script of `load_plan`.
//! - `SCRIPT:read_skill_resource ...` gets the resource script of `skill_resource_plan`.
//! - `SCRIPT:read_chapter ...` gets the Chapter read script of `read_chapter_plan`.
//! - `SCRIPT:search_manuscript ...` and `SCRIPT:hybrid_search_manuscript ...` get the manuscript
//!   search script of `search_manuscript_plan`.
//! - `SCRIPT:write_memory ...` gets the Memory write script of `write_memory_plan`.
//! - `SCRIPT:read_memory_entry ...` gets the Memory read script of `read_memory_entry_plan`.
//! - `SCRIPT:search_memory ...` gets the Memory search script of `search_memory_plan`.
//! - `SCRIPT:update_plan` gets the plan script of `update_plan_plan`.
//! - `SCRIPT:start_subrun` gets the Subrun script of `subrun_plan`.
//! - A line `SCRIPT:used_memory [...]` gives the list `used_memory` of the `finish` call of a Run
//!   of the author, which is an empty list with no such line (ADR 0131).
//! - `SCRIPT:partial`, `SCRIPT:incomplete`, `SCRIPT:failed`, `SCRIPT:cancelled`,
//!   `SCRIPT:unknown`, `SCRIPT:tool_partial`, and `SCRIPT:refusal` get the response outcome of
//!   `create_plan::response_outcome` in the first request.

use storyos_application::{CreateRequest, PriorResponseCalls, ToolOutputOrigin};
use storyos_core::{
    ADVISORY_TEXT, NativeStreamItem, StreamItemRole, StreamItemState, ToolChoice, ToolOperation,
};

use crate::create_plan::{FakeCreate, Intent, assistant_item, complete, evidence_item};

/// The empty text of a response with no text and no function call before a `finish` call that
/// counted. Such a response gets the Host sentence and the next RunStep (ADR 0111).
const BLANK_TEXT: &str = "";

/// The final answer of the last RunStep of a Run that never finishes.
pub const LIMIT_ANSWER: &str = "I stop here at the step limit.";

/// The reason of the rejection of a request that `SCRIPT:always_blank` does not script.
pub(crate) const UNSCRIPTED_REQUEST_REASON: &str = "unscripted_request";

/// Whether `request` is outside `SCRIPT:always_blank`. That script calls no function, so each
/// RunStep before the last has `tool_choice: "required"`, and only the last has `"none"`.
pub(crate) fn outside_script(request: &CreateRequest) -> bool {
    let last = storyos_core::RunStepLimit::within(
        request.run_step.max_run_steps,
        request.run_step.decision_position,
    ) == storyos_core::RunStepLimit::Last;
    request.author_message.lines().next() == Some("SCRIPT:always_blank")
        && (request.tool_choice == ToolChoice::None) != last
}

/// The function name of `SCRIPT:never_finish` that no Run exposes.
const UNEXPOSED_NAME: &str = "look_up_notes";

pub(crate) fn plan(request: &CreateRequest) -> FakeCreate {
    if let Some(planned) = crate::research_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::read_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::load_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::skill_resource_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::read_chapter_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::search_manuscript_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::propose_replacement_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::read_memory_entry_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::search_memory_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::write_memory_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::update_plan_plan::plan(request) {
        return planned;
    }
    if let Some(planned) = crate::subrun_plan::plan(request) {
        return planned;
    }
    let message = request.author_message.as_str();
    if request.tool_outputs.is_empty()
        && let Some(planned) = crate::create_plan::response_outcome(message)
    {
        return planned;
    }
    // A steering input adds a line, and the script of the Run message stays.
    let run_script = message.lines().next().unwrap_or_default();
    let finished = request
        .tool_outputs
        .iter()
        .filter(|output| output.name == ToolOperation::Finish.function_name())
        .count();
    let never_finish = matches!(
        run_script,
        "SCRIPT:never_finish" | "SCRIPT:never_finish_quietly"
    );
    match request.tool_choice {
        ToolChoice::None if never_finish => {
            let mut planned = calls(request, finished);
            if run_script == "SCRIPT:never_finish" {
                planned.items.insert(
                    0,
                    assistant_item("1", StreamItemState::Complete, LIMIT_ANSWER),
                );
            }
            planned
        }
        ToolChoice::None => complete(&answer(request)),
        ToolChoice::Required if run_script == "SCRIPT:text_answer" => complete(&answer(request)),
        ToolChoice::Required if run_script == "SCRIPT:always_blank" => complete(BLANK_TEXT),
        ToolChoice::Required
            if run_script == "SCRIPT:blank_first"
                && request.tool_outputs.is_empty()
                // The first request of the Run, also when it continues the response with the
                // `finish` call of an earlier Run.
                && matches!(
                    request.prior_response,
                    PriorResponseCalls::Other | PriorResponseCalls::EarlierRun
                ) =>
        {
            complete(BLANK_TEXT)
        }
        ToolChoice::Required
            if (message.ends_with("SCRIPT:blank_before_finish")
                || run_script.ends_with("SCRIPT:propose_blank_before_finish"))
                && !request.tool_outputs.is_empty()
                && request
                    .tool_outputs
                    .iter()
                    .all(|output| output.origin == ToolOutputOrigin::PriorResponse) =>
        {
            complete(BLANK_TEXT)
        }
        ToolChoice::Required => calls(request, finished),
    }
}

/// The final answer of the fake for `request`: the answer of a Run with a Subrun result, an
/// empty answer for `SCRIPT:empty_final_answer`, the question of the fake, or else the advice
/// text. A question to the author is a final answer (ADR 0091).
pub(crate) fn answer(request: &CreateRequest) -> String {
    if let Some(answer) = crate::subrun_plan::answer(request) {
        return answer;
    }
    if request.author_message == "SCRIPT:empty_final_answer" {
        return String::new();
    }
    match crate::create_plan::intent(request).0 {
        Intent::Question(question) => question,
        Intent::Advice | Intent::ProseChange(_) => ADVISORY_TEXT.to_owned(),
    }
}

/// The arguments of the `finish` call of the fake for `request`.
pub(crate) fn finish_arguments(request: &CreateRequest) -> String {
    finish_with(request, &answer(request))
}

/// The arguments of a `finish` call with `answer`. When the request declares the `finish` call
/// of a Run of the author, they also have the list `used_memory`: the JSON list of the line
/// `SCRIPT:used_memory [...]` of the message, or an empty list (ADR 0131).
pub(crate) fn finish_with(request: &CreateRequest, answer: &str) -> String {
    let author = (request.tool_exposure.tools.iter())
        .any(|tool| tool.spec.revision == storyos_core::AUTHOR_FINISH_TOOL_SPEC.revision);
    if !author {
        return serde_json::json!({ "answer": answer }).to_string();
    }
    let used = (request.author_message.lines())
        .find_map(|line| line.trim().strip_prefix("SCRIPT:used_memory "))
        .and_then(|list| serde_json::from_str::<serde_json::Value>(list).ok())
        .unwrap_or_else(|| serde_json::json!([]));
    serde_json::json!({ "answer": answer, "used_memory": used }).to_string()
}

/// `request` with only the function outputs of its own Run. The first request of a Run after a
/// Run that ended at its `finish` call also answers the calls of that response (ADR 0111), but
/// those outputs are no step of this Run, so each script reads that request as the first of its
/// Run.
pub(crate) fn run_request(request: &CreateRequest) -> std::borrow::Cow<'_, CreateRequest> {
    if request.prior_response != PriorResponseCalls::EarlierRun {
        return std::borrow::Cow::Borrowed(request);
    }
    let mut own = request.clone();
    own.tool_outputs
        .retain(|output| output.origin != ToolOutputOrigin::PriorResponse);
    std::borrow::Cow::Owned(own)
}

/// A `finish` call with the final answer and no text. A request with an author message that holds
/// `Search the web: <query>` and no `web_search` output also gets one `web_search` call first when
/// the Run exposes it, and the first request of `SCRIPT:refuse` gets its scripted call first.
fn calls(request: &CreateRequest, finished: usize) -> FakeCreate {
    let call = |name: &str, suffix: String, arguments: String| NativeStreamItem {
        item_id: format!("fc_{name}{suffix}"),
        call_id: Some(format!("call_{name}{suffix}")),
        arguments: Some(arguments),
        native_type: Some(storyos_core::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
        name: Some(name.to_owned()),
        ..evidence_item(
            StreamItemRole::Tool,
            StreamItemState::Complete,
            "host_fake_function_call",
        )
    };
    let search = search_call(request);
    // Each `finish` call of a Run has its own call identifier.
    let suffix = match finished {
        0 => String::new(),
        count => format!("_{count}"),
    };
    let refused = request
        .author_message
        .split_once("SCRIPT:refuse ")
        .and_then(|(_, script)| script.split_once(' '))
        .filter(|_| request.tool_outputs.is_empty())
        .map(|(name, arguments)| call(name, "_refused".to_owned(), arguments.to_owned()));
    let run_script = request.author_message.lines().next().unwrap_or_default();
    let unexposed = run_script
        .starts_with("SCRIPT:never_finish")
        .then(|| call(UNEXPOSED_NAME, suffix.clone(), "{}".to_owned()));
    let (proposed, finish) =
        crate::propose_edit_plan::calls(request, &call).unwrap_or((Vec::new(), true));
    FakeCreate {
        items: search
            .into_iter()
            .chain(refused)
            .chain(proposed)
            .chain(unexposed)
            .chain(finish.then(|| call("finish", suffix, finish_arguments(request))))
            .collect(),
    }
}

/// One `web_search` call when the author message holds `Search the web: <query>`, the Run
/// exposes the Tool, and the request has no `web_search` output. The script can follow the
/// compaction prefix, or be the line of a steering input.
pub(crate) fn search_call(request: &CreateRequest) -> Option<NativeStreamItem> {
    let (_, query) = request.author_message.split_once("Search the web: ")?;
    let searched = request
        .tool_outputs
        .iter()
        .any(|output| output.name == ToolOperation::WebSearch.function_name());
    let exposed = (request.tool_exposure.tools.iter())
        .any(|tool| tool.spec.operation == ToolOperation::WebSearch);
    let arguments = serde_json::json!({"query": query, "result_count": null}).to_string();
    (!searched && exposed)
        .then(|| crate::research_plan::function_call(ToolOperation::WebSearch, "", &arguments))
}
