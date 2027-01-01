//! The Agent Trace record of the evidence of one Run. Each list of Blocks is their numbers as ranges.

use serde_json::{Value, json};
use storyos_adapter_postgres::{
    AgentTraceDelivery, AgentTraceManuscript, AgentTraceManuscriptCall, AgentTraceRequestState,
    AgentTraceTokens, AgentTraceUsage,
};
use storyos_core::{
    AgentRunKind, GivenText, ManuscriptCallEvidence, OmissionReason, ReturnedSpan, ToolCallState,
    WritingScope,
};

/// What the manuscript Tools of a request can read.
fn readable(kind: AgentRunKind, scope: Option<&WritingScope>) -> &'static str {
    match (kind, scope) {
        (_, Some(WritingScope::PermittedPrefix { .. })) => "permitted_prefix",
        (_, Some(WritingScope::NoLaterText { .. })) => "no_later_text",
        (_, Some(WritingScope::WholeBookReview)) => "whole_book_review",
        (AgentRunKind::Author | AgentRunKind::Subrun, None) => "none",
        (
            AgentRunKind::MemoryCapture
            | AgentRunKind::MemoryConsolidation
            | AgentRunKind::IntentPass,
            None,
        ) => "project",
    }
}

pub(super) fn record(project_id: &str, run_id: &str, run: AgentTraceManuscript) -> Value {
    let evidence = &run.evidence;
    let calls =
        (run.calls.iter().zip(&evidence.calls)).map(|(call, given)| self::call(call, given));
    let current = run.scope.current_chapter.unzip();
    json!({
        "kind": "manuscript_evidence", "project_id": project_id, "run_id": run_id,
        "run_kind": run.kind.name(), "state": storyos_application::wire_agent_run_status(run.state),
        "scope": {
            "writing": run.scope.writing.iter().map(|(position, scope)| json!({
                "position": position, "manuscript": readable(run.kind, scope.as_ref()),
                "insertion_point": scope.as_ref().and_then(WritingScope::insertion_point),
            })).collect::<Vec<_>>(),
            "current_chapter_id": current.0, "current_revision_id": current.1,
        },
        "model_turns": run.model_turns, "continued_runs": run.continued_runs,
        "requests": run.requests.iter().map(|request| json!({
            "position": request.position, "attempt_id": request.attempt_id, "request": state(request.state),
            "text_items": request.text_items,
        })).collect::<Vec<_>>(),
        "opening": evidence.opening.iter().map(|opening| json!({
            "position": opening.decision_position, "chapter_id": opening.chapter_id,
            "revision_id": opening.revision_id, "blocks": opening.blocks, "chars": opening.chars,
        })).collect::<Vec<_>>(),
        "calls": calls.collect::<Vec<_>>(),
        "batches": evidence.batches.iter().map(|batch| json!({
            "position": batch.decision_position, "calls": batch.calls, "given": self::given(&batch.given),
            "attempt_id": run.calls.iter().find(|call| call.position == batch.decision_position)
                .map(|call| &call.attempt_id),
        })).collect::<Vec<_>>(),
        "missing_revisions": evidence.missing_revisions,
        "drafts": run.drafts.iter().map(|draft| json!({
            "position": draft.position, "attempt_id": draft.attempt_id, "tool_call_id": draft.tool_call_id,
            "proposal_id": draft.proposal_id,
            "chapter_id": draft.chapter_id, "base_revision_id": draft.base_revision_id,
            "block_id": draft.block_id, "block": draft.block,
        })).collect::<Vec<_>>(),
        "citations": {
            "manuscript": "not_stated",
            "memory": run.memory_uses.iter().map(|used| json!({
                "position": used.position,
                "memory_entry_id": used.memory_entry_id, "version": used.version,
                "source": if used.read { "read" } else { "index" }, "sentence_found": used.sentence_found,
            })).collect::<Vec<_>>(),
            "research": run.research_citations.iter().map(|cited| json!({
                "position": cited.position,
                "research_artifact_id": cited.research_artifact_id, "claim": cited.claim,
                "kind": cited.kind, "source_id": cited.source_id,
            })).collect::<Vec<_>>(),
        },
        "first_paragraph": {
            "start": "admission", "end": "stored_stream_part",
            "change_us": run.first_paragraph.change_us, "answer_us": run.first_paragraph.answer_us,
        },
        "cost": cost(&run.usage),
    })
}

fn call(call: &AgentTraceManuscriptCall, evidence: &ManuscriptCallEvidence) -> Value {
    let omission = match (call.state, call.omission_record) {
        (ToolCallState::Settled, false) => "unknown",
        (ToolCallState::Settled, true) => "recorded",
        (
            ToolCallState::Pending
            | ToolCallState::Dispatched
            | ToolCallState::Failed
            | ToolCallState::Unknown
            | ToolCallState::Refused
            | ToolCallState::AwaitingApproval,
            _,
        ) => "not_applicable",
    };
    json!({
        "position": call.position, "call_position": call.call_position, "tool_call_id": call.tool_call_id,
        "attempt_id": call.attempt_id, "operation": call.operation.function_name(),
        "state": call.state.as_str(), "refusal": call.refusal, "omission_record": omission,
        "returned": returned(&evidence.returned),
        "omitted": evidence.omitted.iter().map(|omitted| json!({
            "chapter_id": omitted.chapter_id, "revision_id": omitted.revision_id,
            "reason": match omitted.reason {
                OmissionReason::ResultLimit => "result_limit",
                OmissionReason::RankLimit => "rank_limit",
            },
            "blocks": ranges(omitted.blocks.clone()),
        })).collect::<Vec<_>>(),
        "omitted_unnamed": evidence.omitted_unnamed,
        "expands": evidence.expands.iter().map(|expansion| json!({
            "tool_call_id": expansion.tool_call_id, "chapter_id": expansion.chapter_id,
            "revision_id": expansion.revision_id, "blocks": ranges(expansion.blocks.clone()),
        })).collect::<Vec<_>>(),
        "given": given(&evidence.given),
        "delivery": call.delivery.as_ref().map(delivery),
    })
}

/// One item for each Chapter Revision of a result: its whole Blocks, and each part of a Block.
fn returned(spans: &[ReturnedSpan]) -> Vec<Value> {
    let mut chapters: Vec<(&str, &str, Vec<usize>, Vec<Value>)> = Vec::new();
    for span in spans {
        let key = (span.chapter_id.as_str(), span.revision_id.as_str());
        let place = match (chapters.iter())
            .position(|(chapter, revision, ..)| (*chapter, *revision) == key)
        {
            Some(place) => place,
            None => {
                chapters.push((key.0, key.1, Vec::new(), Vec::new()));
                chapters.len() - 1
            }
        };
        let (.., whole, parts) = &mut chapters[place];
        if span.chars == span.block_chars {
            whole.push(span.block);
        } else {
            parts.push(json!({
                "block": span.block, "first_char": span.first_char, "chars": span.chars,
                "block_chars": span.block_chars,
            }));
        }
    }
    (chapters.into_iter())
        .map(|(chapter_id, revision_id, whole, parts)| json!({
            "chapter_id": chapter_id, "revision_id": revision_id, "blocks": ranges(whole), "parts": parts,
        }))
        .collect()
}

fn delivery(delivery: &AgentTraceDelivery) -> Value {
    json!({
        "position": delivery.position, "attempt_id": delivery.attempt_id,
        "request": state(delivery.state),
        "form": if delivery.kept_result_tokens.is_some() { "excerpt" } else { "exact" },
        "kept_result_tokens": delivery.kept_result_tokens,
        "later_requests": delivery.later_requests,
    })
}

fn state(state: AgentTraceRequestState) -> &'static str {
    match state {
        AgentTraceRequestState::Sent => "sent",
        AgentTraceRequestState::Refused => "refused",
        AgentTraceRequestState::NotSent => "not_sent",
        AgentTraceRequestState::Unknown => "unknown",
    }
}

fn given(given: &GivenText) -> Value {
    json!({
        "new": given.new, "overlap_in_batch": given.overlap_in_batch,
        "repeat_of_opening": given.repeat_of_opening, "repeat_of_earlier_call": given.repeat_of_earlier_call,
        "repeat_of_earlier_run": given.repeat_of_earlier_run, "reread": given.reread,
    })
}

fn cost(usage: &AgentTraceUsage) -> Value {
    let tokens = |tokens: &AgentTraceTokens| json!({"requests": tokens.requests, "input_tokens": tokens.input, "output_tokens": tokens.output});
    json!({
        "charge": null, "charge_basis": "no_recorded_price",
        "model_requests": usage.model_requests, "reported": tokens(&usage.reported),
        "cached_input_tokens": (usage.cached_requests > 0).then_some(usage.cached_input),
        "cached_requests": usage.cached_requests,
        "estimated": tokens(&usage.estimated), "unknown_requests": usage.unknown_requests,
    })
}

/// The numbers `blocks` as ranges, for example `1-3,7`.
fn ranges(mut blocks: Vec<usize>) -> String {
    blocks.sort_unstable();
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for block in blocks {
        match ranges.last_mut() {
            Some((_, last)) if block <= *last + 1 => *last = block,
            _ => ranges.push((block, block)),
        }
    }
    let text = |(first, last): &(usize, usize)| match first == last {
        true => first.to_string(),
        false => format!("{first}-{last}"),
    };
    ranges.iter().map(text).collect::<Vec<_>>().join(",")
}

#[cfg(test)]
#[path = "agent_trace_manuscript_tests.rs"]
mod tests;
