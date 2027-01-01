//! The Host Tool `start_subrun` (ADR 0103): a Run of the author gives one reading task
//! to a Subrun and waits for its final answer. The Tool needs no approval: a call is
//! `pending`, then `settled` or `refused`.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AgentRunStatus, IntakeRefusal, ToolCallState, ToolIntake, ToolOperation, ToolResultText,
    ToolSpec, WritingScope,
};

pub const START_SUBRUN_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.start-subrun.v1",
    operation: ToolOperation::StartSubrun,
    intake_contract: &[],
    envelope: None,
    result_text_max_bytes: crate::TOOL_RESULT_TEXT_MAX_BYTES,
};

/// The most characters of the title of a Subrun.
pub const SUBRUN_TITLE_MAX_CHARS: usize = 40;
/// The most characters of the brief of a Subrun.
pub const SUBRUN_BRIEF_MAX_CHARS: usize = 4000;
/// The most Subrun Requests of one Run of the author.
pub const SUBRUN_REQUESTS_MAX: u64 = 4;

/// The description of the Tool for the model (item 1 of #436).
pub const START_SUBRUN_DESCRIPTION: &str = "Give one reading task to a Subrun and wait for its \
final answer. The Subrun has a new context: it sees only the brief, and not this conversation. It \
can read the manuscript text that you can read, and the memory, and it can change nothing. One author request can start \
at most 4 Subruns.";

/// The result of a call whose Subrun ended with no final answer.
pub const SUBRUN_NO_RESULT: &str = "The Subrun ended with no result.";

/// The result of a call whose Subrun ended because its request was too long.
pub const SUBRUN_TOO_LONG: &str = "The Subrun ended with no result, because its reading was too \
long for one Subrun. Give a smaller task.";

/// The result of a call whose Subrun has an answer that can tell later text.
const SUBRUN_ANSWER_WITHHELD: &str = "The Subrun has an answer, but it can tell text after the \
place where the author works, so it is not here. The author can read it in the subtask. Tell the \
author that the answer is in the subtask, and do not start the same task again.";

/// The strict JSON Schema of the arguments.
pub(crate) fn parameters() -> Value {
    json!({
        "type": "object",
        "properties": {
            "title": {
                "type": "string",
                "description": format!(
                    "A short title of the task on one line, at most {SUBRUN_TITLE_MAX_CHARS} \
                     characters."
                )
            },
            "brief": {
                "type": "string",
                "description": format!(
                    "The complete task, at most {SUBRUN_BRIEF_MAX_CHARS} characters."
                )
            },
            "whole_book": {
                "type": "boolean",
                "description": "True only when the author request itself asks about the whole \
                                manuscript or about text after the place where the author works. \
                                The Subrun then reads the whole manuscript, and you do not get an \
                                answer that can tell later text. Else false."
            }
        },
        "required": ["title", "brief", "whole_book"],
        "additionalProperties": false
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    title: String,
    brief: String,
    // A stored call from before the field does not have it.
    #[serde(default)]
    whole_book: bool,
}

/// The typed intake. The ToolCall record cannot hold U+0000, so a text with it does not fit. The
/// rules of a call are not part of the intake: the Host refuses a call that breaks one of them
/// with `subrun_refusal`.
pub(crate) fn intake(arguments: &Value) -> Result<ToolIntake, IntakeRefusal> {
    let Arguments {
        title,
        brief,
        whole_book,
    } = Arguments::deserialize(arguments).map_err(|_| IntakeRefusal::Malformed)?;
    match title.contains('\0') || brief.contains('\0') {
        true => Err(IntakeRefusal::UnstorableText),
        false => Ok(ToolIntake::StartSubrun {
            title,
            brief,
            whole_book,
        }),
    }
}

/// Why the Host refused one `start_subrun` call by its rules. A call that a rule refuses has no
/// Subrun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubrunRefusal {
    Title,
    Brief,
    RequestCount,
}

impl SubrunRefusal {
    /// The stable label of the refusal, for the `refusal` of the ToolCall row.
    pub fn label(self) -> &'static str {
        match self {
            Self::Title => "subrun_title",
            Self::Brief => "subrun_brief",
            Self::RequestCount => "subrun_request_count",
        }
    }

    /// The result of the refused call.
    pub fn result_text(self) -> &'static str {
        match self {
            Self::Title => "The title must have 1 through 40 characters on one line.",
            Self::Brief => "The brief must have 1 through 4000 characters.",
            Self::RequestCount => "One author request can start at most 4 Subruns.",
        }
    }
}

/// The first rule that a call with `title` and `brief` breaks, for a Run with `requests` Subrun
/// Requests. The rules are in the order of the results. The title has 1 through 40 characters on
/// one line, and it is not only white space. The brief has 1 through 4000 characters, and it is
/// not only white space. The Run has fewer than 4 Subrun Requests. The caller examines only a
/// call that has no Subrun Request.
pub fn subrun_refusal(title: &str, brief: &str, requests: u64) -> Option<SubrunRefusal> {
    let text = |text: &str, max: usize| !text.trim().is_empty() && text.chars().count() <= max;
    if !text(title, SUBRUN_TITLE_MAX_CHARS) || title.chars().any(crate::update_plan::line_break) {
        return Some(SubrunRefusal::Title);
    }
    if !text(brief, SUBRUN_BRIEF_MAX_CHARS) {
        return Some(SubrunRefusal::Brief);
    }
    (requests >= SUBRUN_REQUESTS_MAX).then_some(SubrunRefusal::RequestCount)
}

/// The refused resolution of a call that breaks `refusal`: its state, its refusal label, and its
/// result.
pub fn refused_subrun_call(
    refusal: SubrunRefusal,
) -> (ToolCallState, Option<&'static str>, ToolResultText) {
    (
        ToolCallState::Refused,
        Some(refusal.label()),
        crate::host_tool_result(refusal.result_text()),
    )
}

/// How a Subrun ended: its status, its final answer text, and whether its request was too long.
#[derive(Clone, Copy, Debug)]
pub struct SubrunEnd<'a> {
    pub status: AgentRunStatus,
    pub final_answer: Option<&'a str>,
    pub too_long: bool,
}

/// Whether a Subrun with `status` works: it is `queued` or `claimed`. No command continues a
/// Subrun, so each other status is its end. A call continues a Subrun that works, and the
/// cancellation of the parent cancels it.
pub fn subrun_works(status: AgentRunStatus) -> bool {
    matches!(status, AgentRunStatus::Queued | AgentRunStatus::Claimed)
}

/// The Writing Scope of a new Subrun of a RunStep with the scope `parent`. `whole_book` starts a Whole-Book
/// Review. A RunStep with no later text reads the whole manuscript, so its Subrun needs no wider scope, and
/// the parent gets the answer.
pub fn subrun_scope(parent: Option<WritingScope>, whole_book: bool) -> Option<WritingScope> {
    match parent {
        Some(WritingScope::PermittedPrefix { .. }) | None if whole_book => {
            Some(WritingScope::WholeBookReview)
        }
        parent => parent,
    }
}

/// The Writing Scope of the RunStep of the parent that gets the result, and the one of the Subrun.
#[derive(Clone, Copy, Debug)]
pub struct SubrunScopes<'a> {
    pub parent: Option<&'a WritingScope>,
    pub subrun: Option<&'a WritingScope>,
}

/// The result of the call of the parent for its Subrun at `end`, or `None` while the Subrun
/// works. The result is the final answer text of a completed Subrun when the ToolCall record can
/// hold it (ADR 0103) and the Writing Scope of the parent admits it. A Subrun refused because its
/// request was too long gives `SUBRUN_TOO_LONG`. Each other end gives `SUBRUN_NO_RESULT`.
pub fn subrun_result(end: SubrunEnd<'_>, scopes: SubrunScopes<'_>) -> Option<ToolResultText> {
    let admitted = (scopes.parent).is_some_and(|parent| parent.admits_answer(scopes.subrun));
    let text = match subrun_result_kind(end.status, end.final_answer.map(str::len), end.too_long) {
        SubrunResultKind::Working => return None,
        SubrunResultKind::Answer if !admitted => SUBRUN_ANSWER_WITHHELD,
        SubrunResultKind::Answer => end.final_answer?,
        SubrunResultKind::TooLong => SUBRUN_TOO_LONG,
        SubrunResultKind::NoResult => SUBRUN_NO_RESULT,
    };
    Some(crate::host_tool_result(text))
}

pub(crate) enum SubrunResultKind {
    Working,
    Answer,
    TooLong,
    NoResult,
}

/// The parent call and Agent Trace use the same rule without a second read of the answer text.
pub(crate) fn subrun_result_kind(
    status: AgentRunStatus,
    answer_bytes: Option<usize>,
    too_long: bool,
) -> SubrunResultKind {
    if subrun_works(status) {
        SubrunResultKind::Working
    } else if status == AgentRunStatus::Completed
        && matches!(answer_bytes, Some(1..=crate::TOOL_RESULT_TEXT_MAX_BYTES))
    {
        SubrunResultKind::Answer
    } else if status == AgentRunStatus::Refused && too_long {
        SubrunResultKind::TooLong
    } else {
        SubrunResultKind::NoResult
    }
}

#[cfg(test)]
#[path = "start_subrun_tests.rs"]
mod tests;
