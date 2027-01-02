//! The `propose_edit` script of the fake model (ADR 0091). For each request with a prose change
//! intent, the fake proposes changes for the declared targets with a `finish` call beside it: the
//! revision of a referenced candidate with the growth scripts, or else a change of each target.
//! For a prose change intent with no scripted changes, it proposes the summary text for the first
//! target, with the text as the summary.
//! With no script, the fake proposes when the request has no `propose_edit` result after its last
//! counted `finish` output. The end of the message scripts the other cases, by the count of the
//! `propose_edit` results of the request:
//!
//! - `SCRIPT:propose_two_candidates`: one call that revises each referenced candidate.
//! - `SCRIPT:propose_refused_once`: the first call names a block that is not a target, alone,
//!   and the next call is correct.
//! - `SCRIPT:propose_refused_twice`: the same with two such calls before the correct one.
//! - `SCRIPT:propose_always_refused`: five calls that name a block that is not a target, then
//!   only `finish`.
//! - `SCRIPT:propose_twice`: two correct calls in one response.
//! - `SCRIPT:propose_again`: a correct call alone, then a second correct call alone.
//! - `SCRIPT:propose_alone`: a correct call alone, then only `finish`.
//! - `SCRIPT:propose_blank_before_finish`: a correct call alone, then a response with no text and
//!   no function call (`tool_loop_plan`), then only `finish`.
//! - `SCRIPT:propose_finish_first`: a `finish` call before a correct call in one response.
//! - `SCRIPT:propose_research_finish_first`: as `propose_finish_first`, and a `submit_research`
//!   call that cites no captured source after the correct call.
//! - `SCRIPT:propose_mixed`: two calls that name a block that is not a target in one response,
//!   then one such call, then one call with no arguments.
//! - `SCRIPT:incomplete`: one correct call with the incomplete stream state.
//!
//! With no script of this list, `SCRIPT:remove_locations` gives the empty candidate text to each
//! changed target, and `SCRIPT:remove_last_location` to the last one: the removal of the block
//! (ADR 0116). `SCRIPT:split_first_remove_last` also adds a second line to the first one,
//! with an empty line before it and after it.
//! `SCRIPT:remove_first_location` gives the empty text to the first one only.
//! `SCRIPT:remove_unexplained` removes the last one and clears its explanation.
//! `SCRIPT:line_feed_last_location` gives the last one only a line feed. `SCRIPT:empty_revision`
//! gives the empty text to a candidate revision, and to each changed target as
//! `SCRIPT:remove_locations`.
//! `SCRIPT:grow_removal` removes each joinable block of a growth. `SCRIPT:grow_mixed` removes the
//! first one and changes the others.
//!
//! `SCRIPT:propose_block <block identity> [<block identity>...]` at the end of a message of each
//! intent gets one call that changes each named Block, with a `finish` call beside it, while the
//! request has no `propose_edit` result. The new version of an open suggestion of the request keeps
//! its text and adds a sentence. A read script before it runs first (ADR 0117). A
//! `<chapter id>:<block identity>` names a Block of another Chapter.
//! `SCRIPT:propose_text <block identity> <text>` does the same for one Block with `<text>`.
//! `SCRIPT:remove_block <block identity> [<block identity>...]` does the same with the empty
//! candidate text, the removal of each named Block (ADR 0116).
//!
//! `SCRIPT:reread_changed` before one of these three scripts puts no `finish` call beside the call, and it
//! makes the call again after each refusal, until the refusal of the limit. When the result of the refusal
//! names Blocks to read again, the next request first gets one `read_chapter` call for each of them.
//!
//! `SCRIPT:finish_later` in a message with no other script, or before the growth script, puts no
//! `finish` call beside the call of the case with no script. The next request then gets only
//! `finish`, so a test can hold the Worker at the dispatch of that second RunStep (ADR 0111).

use storyos_application::CreateRequest;
use storyos_core::{
    DeclaredTargetKind, NativeStreamItem, PROSE_CHANGE_TEXT, ProseChangeCandidate, ToolOperation,
};

use crate::create_plan::Intent;

use crate::prose_changes::{
    chapter_targets, produce_fake_candidate_revision, produce_fake_changes, referenced_candidates,
};

/// The script that moves the `finish` call of the case with no script to the next request.
const FINISH_LATER: &str = "SCRIPT:finish_later";

/// The script that reads each Block again that the result of a refused call names.
const REREAD_CHANGED: &str = "SCRIPT:reread_changed";

/// The script token `<chapter>:<block>-<block>` of each Block that the result `output` names as
/// `Chapter <chapter>, block <block>`.
fn named_blocks(output: &str) -> Vec<String> {
    (output.split("Chapter ").skip(1))
        .filter_map(|named| {
            let (chapter, rest) = named.split_once(", block ")?;
            let block: String = rest.chars().take_while(char::is_ascii_digit).collect();
            Some(format!("{chapter}:{block}-{block}"))
        })
        .collect()
}

/// The calls of one request, and whether a `finish` call follows them. `None` when the script
/// does not apply.
pub(crate) fn calls(
    request: &CreateRequest,
    call: &dyn Fn(&str, String, String) -> NativeStreamItem,
) -> Option<(Vec<NativeStreamItem>, bool)> {
    let name = ToolOperation::ProposeEdit.function_name();
    let message = request.author_message.as_str();
    let exposed = request
        .tool_exposure
        .tools
        .iter()
        .any(|tool| tool.name == name);
    let results = request
        .tool_outputs
        .iter()
        .filter(|output| output.name == name)
        .count();
    let summary = "Kept the narrator voice.";
    let named = (message.rsplit_once("SCRIPT:propose_block "))
        .map(|(_, block_ids)| (block_ids, PROSE_CHANGE_TEXT, summary))
        .or_else(|| {
            (message.rsplit_once("SCRIPT:remove_block ")).map(|(_, ids)| (ids, "", summary))
        })
        .or_else(|| {
            let (_, change) = message.rsplit_once("SCRIPT:propose_text ")?;
            let (block_id, text) = change.split_once(' ')?;
            Some((block_id, text, summary))
        });
    if let Some((block_ids, text, summary)) = named {
        let open_text = |block_id: &str| {
            (request.declared_targets.iter())
                .find(|target| {
                    target.block_id == block_id
                        && target.kind == DeclaredTargetKind::PendingCandidate
                })
                .map(|target| target.block_text.as_str())
                .filter(|text| !text.is_empty())
        };
        let changes: Vec<ProseChangeCandidate> = (block_ids.split_whitespace())
            .map(|named| (named.split_once(':')).unwrap_or((&request.chapter_id, named)))
            .map(|(chapter_id, block_id)| ProseChangeCandidate {
                chapter_id: chapter_id.to_owned(),
                manuscript_block_id: block_id.to_owned(),
                base_authoritative_revision_id: String::new(),
                candidate_text: (open_text(block_id).filter(|_| !text.is_empty())).map_or_else(
                    || text.to_owned(),
                    |open| format!("{open} Keep the voice consistent."),
                ),
                explanation: "Preserve the narrator voice in the named Block.".to_owned(),
            })
            .collect();
        let proposed = call(name, format!("_{results}_0"), arguments(&changes, summary));
        if message.contains(REREAD_CHANGED) {
            let last = (request.tool_outputs.last()).filter(|output| output.name == name);
            let opened = last.is_some_and(|last| !last.output.contains("no Proposal opened"));
            let reads: Vec<_> = (last.iter().flat_map(|last| named_blocks(&last.output)))
                .enumerate()
                .map(|(index, token)| {
                    call(
                        ToolOperation::ReadChapter.function_name(),
                        format!("_again_{results}_{index}"),
                        crate::read_chapter_plan::arguments(&token),
                    )
                })
                .collect();
            let calls = match opened {
                true => Vec::new(),
                false if reads.is_empty() => vec![proposed],
                false => reads,
            };
            let finish = calls.is_empty();
            return exposed.then_some((calls, finish));
        }
        return exposed.then(|| {
            (
                (results == 0).then_some(proposed).into_iter().collect(),
                true,
            )
        });
    }
    let (intent, produce) = crate::create_plan::intent(request);
    // A prose change text with no changes opens the Proposal of the first target (Stage 1).
    let single = match intent {
        Intent::ProseChange(text) if !produce => {
            Some((chapter_targets(request).next()?.location(), text))
        }
        _ => None,
    };
    if !(produce || single.is_some()) || !exposed {
        return None;
    }
    // A steering input continues a Run after a counted `finish` call. With no script, the fake
    // proposes again for it: only the results after the last counted `finish` output count.
    let counted_finish = |output: &&storyos_application::ToolOutput| {
        output.name == ToolOperation::Finish.function_name()
            && !output
                .output
                .contains(storyos_core::AUTHOR_FINISH_DOES_NOT_COUNT_RESULT)
    };
    let step_results = request
        .tool_outputs
        .iter()
        .rev()
        .take_while(|output| !counted_finish(output))
        .filter(|output| output.name == name)
        .count();
    let proposal = |index: usize, script: &str| {
        let changes = if script.ends_with("SCRIPT:propose_two_candidates") {
            referenced_candidates(request)
                .flat_map(|target| {
                    produce_fake_candidate_revision(
                        &[target.location()],
                        script,
                        &target.block_text,
                    )
                })
                .collect()
        } else if let Some((target, text)) = &single {
            vec![ProseChangeCandidate {
                chapter_id: target.chapter_id.clone(),
                manuscript_block_id: target.block_id.clone(),
                base_authoritative_revision_id: target.base_revision_id.clone(),
                candidate_text: text.clone(),
                explanation: "Preserve the narrator voice in the first passage.".to_owned(),
            }]
        } else {
            produce_fake_changes(request, script)
        };
        let summary = single
            .as_ref()
            .map_or("Kept the narrator voice.", |(_, text)| text.as_str());
        call(
            name,
            format!("_{results}_{index}"),
            arguments(&changes, summary),
        )
    };
    let correct = |index| proposal(index, message);
    let undeclared = |index| proposal(index, "SCRIPT:undeclared_location");
    let after_finish = |calls: Vec<NativeStreamItem>| {
        let answer = crate::tool_loop_plan::answer(request);
        let finish =
            crate::tool_loop_plan::finish_items(request, &format!("_{results}_9"), &answer);
        [finish, calls].concat()
    };
    let script = message.rsplit_once("SCRIPT:").map(|(_, script)| script);
    Some(match (script, results) {
        (Some("propose_refused_once"), 0) => (vec![undeclared(0)], false),
        (Some("propose_refused_once"), 1) => (vec![correct(0)], true),
        (Some("propose_refused_twice"), 0 | 1) => (vec![undeclared(0)], false),
        (Some("propose_refused_twice"), 2) => (vec![correct(0)], true),
        (Some("propose_always_refused"), 0..5) => (vec![undeclared(0)], false),
        (Some("propose_twice"), 0) => (vec![correct(0), correct(1)], true),
        (Some("propose_again"), 0 | 1) => (vec![correct(0)], false),
        (Some("propose_alone"), 0) => (vec![correct(0)], false),
        (Some("propose_blank_before_finish"), 0) => (vec![correct(0)], false),
        (Some("propose_finish_first"), 0) => (after_finish(vec![correct(0)]), false),
        (Some("propose_research_finish_first"), 0) => {
            let research = serde_json::json!({
                "summary": "The tides.",
                "claims": [{"text": "Two high waters.", "citations": ["uncaptured"]}],
            });
            let research = call(
                ToolOperation::SubmitResearch.function_name(),
                format!("_{results}_8"),
                research.to_string(),
            );
            (after_finish(vec![correct(0), research]), false)
        }
        (Some("incomplete"), 0) => {
            let mut incomplete = correct(0);
            incomplete.state = storyos_core::StreamItemState::Incomplete;
            (vec![incomplete], false)
        }
        (Some("propose_mixed"), 0) => (vec![undeclared(0), undeclared(1)], false),
        (Some("propose_mixed"), 2) => (vec![undeclared(0)], false),
        (Some("propose_mixed"), 3) => (
            vec![call(name, format!("_{results}_0"), "{}".into())],
            false,
        ),
        (
            Some(
                "propose_refused_once"
                | "propose_refused_twice"
                | "propose_always_refused"
                | "propose_twice"
                | "propose_again"
                | "propose_alone"
                | "propose_blank_before_finish"
                | "propose_mixed"
                | "propose_finish_first"
                | "propose_research_finish_first",
            ),
            _,
        ) => (Vec::new(), true),
        _ if step_results == 0 => (vec![correct(0)], !message.contains(FINISH_LATER)),
        _ => (Vec::new(), true),
    })
}

/// The `propose_edit` arguments of `changes` with `summary`. The text has line breaks, so a
/// refused call shows that it keeps its text.
pub(crate) fn arguments(changes: &[ProseChangeCandidate], summary: &str) -> String {
    let changes: Vec<_> = changes
        .iter()
        .map(|change| {
            serde_json::json!({
                "block_id": change.manuscript_block_id,
                "candidate_text": change.candidate_text,
                "explanation": change.explanation,
            })
        })
        .collect();
    format!(
        "{:#}",
        serde_json::json!({"summary": summary, "changes": changes})
    )
}
