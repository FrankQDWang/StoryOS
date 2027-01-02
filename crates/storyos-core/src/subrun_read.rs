//! The reads of a Subrun for the panel (ADR 0103): the state of a
//! Subrun, and the entries of its RunSteps from its stored responses and ToolCalls. An entry has
//! no Chapter text, no passage text, and no Memory Entry text.

use crate::{AgentRunStatus, StoredManuscriptCall, SubrunEnd, ToolUse, ToolUseState};

/// The state of a Subrun for the author.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubrunState {
    /// The Subrun did not end. The Subrun of a paused parent Run is in this state.
    Working,
    /// The Subrun ended `completed` with a final answer.
    Completed,
    /// Each other end that is not a cancellation.
    NoResult,
    /// The Subrun is `cancelled`.
    Stopped,
}

/// The state of a Subrun at `end`.
pub fn subrun_state(end: SubrunEnd<'_>) -> SubrunState {
    if crate::subrun_works(end.status) {
        return SubrunState::Working;
    }
    match (end.status, end.final_answer) {
        (AgentRunStatus::Cancelled, _) => SubrunState::Stopped,
        (AgentRunStatus::Completed, Some(answer)) if !answer.is_empty() => SubrunState::Completed,
        _ => SubrunState::NoResult,
    }
}

/// One entry of the RunSteps of a Subrun.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SubrunStep {
    /// A text that the Subrun wrote in a response beside its function calls.
    Text { text: String },
    /// A settled `read_chapter` call: the Chapter and its title at the time of the read.
    ChapterRead { chapter_id: String, title: String },
    /// A settled `search_manuscript` call: the query and the count of the matches of its result.
    KeywordSearch { query: String, matches: u32 },
    /// A settled `hybrid_search_manuscript` call: the question and the count of the passages of
    /// its result.
    HybridSearch { question: String, passages: u32 },
    /// A settled `read_memory_entry` call: the title of the entry at the time of the read.
    MemoryRead { title: String },
    /// A settled `search_memory` call: the query and the count of the entries of its result.
    MemorySearch { query: String, entries: u32 },
}

/// The entries of the RunSteps of a Subrun, in RunStep order and in the order of the output
/// items. `texts` are the texts of its responses beside function calls, each with its RunStep and
/// the call position of the first ToolCall after it in its response. `calls` are its ToolCalls,
/// each with its RunStep and its call position. Only a settled call of a read Tool gives an
/// entry, so a `finish` call gives none.
pub fn subrun_steps(
    texts: &[(u64, u64, String)],
    calls: &[(u64, u64, StoredManuscriptCall<'_>)],
) -> Vec<SubrunStep> {
    // A text comes before the call at its position.
    let texts = (texts.iter())
        .map(|(step, before, text)| ((*step, *before, 0), SubrunStep::Text { text: text.clone() }));
    let calls = (calls.iter())
        .filter_map(|(step, position, call)| Some(((*step, *position, 1), call_step(call)?)));
    let mut steps: Vec<_> = texts.chain(calls).collect();
    // The sort is stable, so two texts with the same place keep their order.
    steps.sort_by_key(|(place, _)| *place);
    steps.into_iter().map(|(_, step)| step).collect()
}

/// The entry of one stored call: the Tool Use of a settled call of a read Tool.
fn call_step(call: &StoredManuscriptCall<'_>) -> Option<SubrunStep> {
    match crate::tool_use(call)? {
        ToolUse::ChapterRead {
            state: ToolUseState::Done,
            read: Some((chapter_id, title)),
            ..
        } => Some(SubrunStep::ChapterRead { chapter_id, title }),
        ToolUse::KeywordSearch {
            state: ToolUseState::Done,
            query,
            matches: Some(matches),
        } => Some(SubrunStep::KeywordSearch { query, matches }),
        ToolUse::HybridSearch {
            state: ToolUseState::Done,
            question,
            passages: Some(passages),
            ..
        } => Some(SubrunStep::HybridSearch { question, passages }),
        ToolUse::MemoryRead {
            state: ToolUseState::Done,
            title: Some(title),
            ..
        } => Some(SubrunStep::MemoryRead { title }),
        ToolUse::MemorySearch {
            state: ToolUseState::Done,
            query,
            entries: Some(entries),
        } => Some(SubrunStep::MemorySearch { query, entries }),
        ToolUse::ChapterRead { .. }
        | ToolUse::KeywordSearch { .. }
        | ToolUse::HybridSearch { .. }
        | ToolUse::MemoryRead { .. }
        | ToolUse::MemorySearch { .. }
        | ToolUse::SkillLoad { .. }
        | ToolUse::WebSearch { .. }
        | ToolUse::WebFetch { .. }
        | ToolUse::ChangeProposal { .. }
        | ToolUse::ResearchResult { .. } => None,
    }
}

#[cfg(test)]
#[path = "subrun_read_tests.rs"]
mod tests;
