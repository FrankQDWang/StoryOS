//! The Tool Uses of one Run, for the Run read and the Subrun read (ADR 0119). The record comes
//! from the stored ToolCalls of the Run. It has no table.

use serde_json::Value;

use crate::{
    HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC, LOAD_SKILL_TOOL_SPEC, PROPOSE_EDIT_TOOL_SPEC,
    PROPOSE_REPLACEMENT_TOOL_SPEC, READ_CHAPTER_TOOL_SPEC, READ_MEMORY_ENTRY_TOOL_SPEC,
    SEARCH_MANUSCRIPT_TOOL_SPEC, SEARCH_MEMORY_TOOL_SPEC, SUBMIT_RESEARCH_TOOL_SPEC, ToolCallState,
    ToolIntake, WEB_FETCH_TOOL_SPEC, WEB_SEARCH_TOOL_SPEC,
};

/// The ToolSpec revisions of the calls that can give a Tool Use.
pub const TOOL_USE_REVISIONS: [&str; 11] = [
    READ_CHAPTER_TOOL_SPEC.revision,
    SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
    HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
    READ_MEMORY_ENTRY_TOOL_SPEC.revision,
    SEARCH_MEMORY_TOOL_SPEC.revision,
    LOAD_SKILL_TOOL_SPEC.revision,
    WEB_SEARCH_TOOL_SPEC.revision,
    WEB_FETCH_TOOL_SPEC.revision,
    PROPOSE_EDIT_TOOL_SPEC.revision,
    PROPOSE_REPLACEMENT_TOOL_SPEC.revision,
    SUBMIT_RESEARCH_TOOL_SPEC.revision,
];

/// Whether the call of a Tool Use works or is done.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolUseState {
    /// The call is `dispatched`.
    Working,
    /// The call is `settled`.
    Done,
}

/// One Tool Use. Each field that only the stored result gives is `Some` only when it is done.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolUse {
    /// `number` is the one of the Chapter in the book, when it has one. `read` is the Chapter ID and
    /// its title at the time of the read.
    ChapterRead {
        state: ToolUseState,
        number: Option<u32>,
        read: Option<(String, String)>,
    },
    KeywordSearch {
        state: ToolUseState,
        query: String,
        matches: Option<u32>,
    },
    HybridSearch {
        state: ToolUseState,
        question: String,
        passages: Option<u32>,
        /// The terms of a result with no search by meaning, which has only the passages with these
        /// terms. The list can be empty.
        exact_terms: Option<Vec<String>>,
    },
    /// `title` is the title of the entry at the time of the read, and `memory_entry_id` the entry
    /// that the read gave.
    MemoryRead {
        state: ToolUseState,
        title: Option<String>,
        memory_entry_id: Option<String>,
    },
    MemorySearch {
        state: ToolUseState,
        query: String,
        entries: Option<u32>,
    },
    SkillLoad {
        state: ToolUseState,
        skill: String,
    },
    /// `sources` is each search result of the call, in result order.
    WebSearch {
        state: ToolUseState,
        query: String,
        sources: Option<Vec<WebSource>>,
    },
    WebFetch {
        state: ToolUseState,
        urls: Vec<String>,
    },
    /// A `propose_edit` or `propose_replacement` call. It is done only when its suggestion exists.
    ChangeProposal {
        state: ToolUseState,
    },
    /// A `submit_research` call. It is done only when it recorded the Research Artifact.
    ResearchResult {
        state: ToolUseState,
    },
}

/// One search result of a web search: the URL that the search server reported, and its title.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WebSource {
    pub url: String,
    pub title: Option<String>,
}

/// One stored ToolCall of a Run: its ToolSpec revision, its state, its stored arguments, and the
/// part of its stored result that `result_part` gives.
#[derive(Clone, Copy, Debug)]
pub struct StoredManuscriptCall<'a> {
    pub tool_spec_revision: &'a str,
    pub state: ToolCallState,
    pub arguments: &'a Value,
    pub result_text: Option<&'a str>,
    /// The entry that a settled `read_memory_entry` call gave.
    pub memory_entry_id: Option<&'a str>,
    /// The Source Snapshots of the search results of a settled `web_search` call, in result order.
    pub web_sources: &'a [WebSource],
}

/// The part of the stored result of a call of `revision` that the Tool Use rule reads.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResultPart {
    /// The first two lines: the header of a Chapter read and of a search, which can come after
    /// one notice line, and the type and title lines of a Memory read.
    Head,
    /// The whole result: each line of a Memory search is one entry.
    Whole,
    /// No part.
    None,
}

/// The part of the stored result of a call of the ToolSpec revision `revision` that the rule reads.
pub fn result_part(revision: &str) -> ResultPart {
    match revision {
        revision if revision == SEARCH_MEMORY_TOOL_SPEC.revision => ResultPart::Whole,
        revision
            if [
                READ_CHAPTER_TOOL_SPEC.revision,
                SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
                HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
                READ_MEMORY_ENTRY_TOOL_SPEC.revision,
            ]
            .contains(&revision) =>
        {
            ResultPart::Head
        }
        _ => ResultPart::None,
    }
}

/// Whether the Tool Use rule reads the arguments of a call of `revision`. The arguments of a change
/// and of a research result are long texts, and their Tool Uses give no fact of them.
pub fn reads_arguments(revision: &str) -> bool {
    ![
        PROPOSE_EDIT_TOOL_SPEC.revision,
        PROPOSE_REPLACEMENT_TOOL_SPEC.revision,
        SUBMIT_RESEARCH_TOOL_SPEC.revision,
    ]
    .contains(&revision)
}

/// The Tool Use of one stored call: only of a dispatched or settled call of a Tool of
/// `TOOL_USE_REVISIONS`. A settled call whose result does not give the facts of its Tool Use gives
/// none.
pub fn tool_use(call: &StoredManuscriptCall<'_>) -> Option<ToolUse> {
    let state = match call.state {
        ToolCallState::Dispatched => ToolUseState::Working,
        ToolCallState::Settled => ToolUseState::Done,
        ToolCallState::Pending
        | ToolCallState::Failed
        | ToolCallState::Unknown
        | ToolCallState::Refused
        | ToolCallState::AwaitingApproval => return None,
    };
    match call.tool_spec_revision {
        revision
            if [
                PROPOSE_EDIT_TOOL_SPEC.revision,
                PROPOSE_REPLACEMENT_TOOL_SPEC.revision,
            ]
            .contains(&revision) =>
        {
            return Some(ToolUse::ChangeProposal { state });
        }
        revision if revision == SUBMIT_RESEARCH_TOOL_SPEC.revision => {
            return Some(ToolUse::ResearchResult { state });
        }
        _ => {}
    }
    let result = (state, call.result_text);
    let spec = crate::tool_spec(call.tool_spec_revision)?;
    Some(match spec.intake(call.arguments).ok()? {
        ToolIntake::ReadChapter { chapter, .. } => ToolUse::ChapterRead {
            state,
            number: u32::try_from(chapter).ok(),
            read: done(result, chapter_header)?,
        },
        ToolIntake::SearchManuscript { query, .. } => ToolUse::KeywordSearch {
            state,
            query,
            matches: done(result, |text| header_number(text, "matches"))?,
        },
        ToolIntake::HybridSearchManuscript { question, terms } => ToolUse::HybridSearch {
            state,
            question,
            passages: done(result, |text| header_number(text, "passages"))?,
            exact_terms: (call.result_text.and_then(|text| text.lines().next())
                == Some(crate::NO_SEARCH_BY_MEANING))
            .then_some(terms),
        },
        ToolIntake::ReadMemoryEntry { .. } => ToolUse::MemoryRead {
            state,
            memory_entry_id: call.memory_entry_id.map(str::to_owned),
            title: done(result, |text| {
                let title = text.lines().find_map(|line| line.strip_prefix("title: "));
                title.map(str::to_owned)
            })?,
        },
        ToolIntake::SearchMemory { query } => ToolUse::MemorySearch {
            state,
            query,
            entries: done(result, |text| {
                let entries = text
                    .lines()
                    .filter(|line| line_number(line, "id").is_some());
                u32::try_from(entries.count()).ok()
            })?,
        },
        ToolIntake::LoadSkill { skill, .. } => ToolUse::SkillLoad { state, skill },
        ToolIntake::WebSearch { query, .. } => ToolUse::WebSearch {
            state,
            query,
            sources: (state == ToolUseState::Done).then(|| call.web_sources.to_vec()),
        },
        ToolIntake::WebFetch { urls } => ToolUse::WebFetch { state, urls },
        ToolIntake::Finish { .. }
        | ToolIntake::ProposeEdit(_)
        | ToolIntake::ProposeReplacement(_)
        | ToolIntake::SubmitResearch { .. }
        | ToolIntake::ReadToolResult { .. }
        | ToolIntake::ReadSkillResource { .. }
        | ToolIntake::WriteMemory(_)
        | ToolIntake::RecordMemoryObservations(_)
        | ToolIntake::ApplyMemoryOperations(_)
        | ToolIntake::RecordCharacterIntent { .. }
        | ToolIntake::UpdatePlan { .. }
        | ToolIntake::StartSubrun { .. } => return None,
    })
}

/// `Some(None)` for a working call, the fact `fact` of the stored result of a done call, and
/// `None` when that result does not give it.
fn done<T>(
    (state, result): (ToolUseState, Option<&str>),
    fact: impl FnOnce(&str) -> Option<T>,
) -> Option<Option<T>> {
    match state {
        ToolUseState::Working => Some(None),
        ToolUseState::Done => result.and_then(fact).map(Some),
    }
}

/// The number `name` of the first line of `result` that has it.
fn header_number(result: &str, name: &str) -> Option<u32> {
    result.lines().find_map(|line| line_number(line, name))
}

/// The Chapter ID and the title of the header line of a settled read: its first line.
fn chapter_header(result: &str) -> Option<(String, String)> {
    let header: Value = serde_json::from_str(result.lines().next()?).ok()?;
    Some((
        header.get("chapter_id")?.as_str()?.to_owned(),
        header.get("title")?.as_str()?.to_owned(),
    ))
}

/// The number `name` of `line` when the line is a JSON object with that number.
fn line_number(line: &str, name: &str) -> Option<u32> {
    let number = serde_json::from_str::<Value>(line)
        .ok()?
        .get(name)?
        .as_u64()?;
    u32::try_from(number).ok()
}

#[cfg(test)]
#[path = "tool_use_tests.rs"]
mod tests;
