//! The Chapter read script of the fake model (ADR 0095). An author message
//! `SCRIPT:read_chapter <number>[,<number>...][;<number>[,<number>...]...]` gets one
//! `read_chapter` call for each number of a group, in order, in one response, with the call
//! identifiers `call_read_chapter_0`, `call_read_chapter_1`, and so on across the groups. The
//! first request gets the first group, and the request that sends the outputs of the reads of the
//! groups before a group gets that group. Each number is the JSON text of the argument `chapter`,
//! so a script can also give a value that is not an integer. A number can have a range of Blocks,
//! `<number>:<first>-<last>`, where `<first>` and `<last>` are the JSON text of `first_block` and
//! `last_block`, for example `2:3-null`. A group can end with `|<text>`, which gives its response a
//! message with `<text>` before the calls, the Work Note (ADR 0172). The token `subrun` in place of a
//! number gets the `start_subrun` call of `subrun_plan` with the call identifier
//! `call_start_subrun_<index>`. Each other request gets the usual script of the fake model, so
//! the next request calls `finish`. The script can follow the compaction prefix of the Host fake (ADR 0093).

use storyos_application::CreateRequest;
use storyos_core::{StreamItemState, ToolChoice, ToolOperation};

use crate::create_plan::{FakeCreate, assistant_item};
use crate::research_plan::function_call;

/// The token of a group that gets a `start_subrun` call.
const SUBRUN: &str = "subrun";

/// The scripted response of `request`, or `None` when the usual script applies.
pub(crate) fn plan(request: &CreateRequest) -> Option<FakeCreate> {
    let groups = crate::script_message(&request.author_message)
        .lines()
        .next()?
        .strip_prefix("SCRIPT:read_chapter ")?;
    let reads = ToolOperation::ReadChapter.function_name();
    let subruns = ToolOperation::StartSubrun.function_name();
    let sent = request.tool_outputs.len();
    if request.tool_choice == ToolChoice::None
        || request
            .tool_outputs
            .iter()
            .any(|output| output.name != reads && output.name != subruns)
    {
        return None;
    }
    // The index of the first call of each group is the count of the calls before it.
    let mut first = 0;
    for group in groups.split(';') {
        let (numbers, text) = match group.split_once('|') {
            Some((numbers, text)) => (numbers, Some(text)),
            None => (group, None),
        };
        let numbers: Vec<&str> = numbers.split(',').map(str::trim).collect();
        if first == sent {
            let message =
                text.map(|text| assistant_item("msg_note", StreamItemState::Complete, text));
            let calls = numbers.iter().enumerate().map(|(index, number)| {
                let suffix = format!("_{}", first + index);
                match *number {
                    SUBRUN => crate::subrun_plan::call(request, &suffix),
                    number => {
                        function_call(ToolOperation::ReadChapter, &suffix, &arguments(number))
                    }
                }
            });
            return Some(FakeCreate {
                items: message.into_iter().chain(calls).collect(),
            });
        }
        first += numbers.len();
    }
    None
}

/// The arguments of the call of the script token `token`: `<number>` or
/// `<number>:<first>-<last>`. The separator is the first `-` after the first character of the range,
/// so `<first>` can have a sign.
pub(crate) fn arguments(token: &str) -> String {
    match token.split_once(':') {
        Some((chapter, range)) => {
            let separator = range.char_indices().skip(1).find(|&(_, c)| c == '-');
            let (first, last) = match separator {
                Some((index, _)) => (&range[..index], &range[index + 1..]),
                None => (range, "null"),
            };
            format!("{{\"chapter\":{chapter},\"first_block\":{first},\"last_block\":{last}}}")
        }
        None => format!("{{\"chapter\":{token}}}"),
    }
}

#[cfg(test)]
#[path = "read_chapter_plan_tests.rs"]
mod tests;
