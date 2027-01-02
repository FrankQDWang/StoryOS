use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Whether the ToolCall of a Tool Use works (`dispatched`) or is done (`settled`).
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ToolUseStateInspect {
    Working,
    Done,
}

/// One search result of a `web_search` call: the URL that the search server reported, and its
/// title when the result gives one. The URL is not checked: a client links only a safe scheme.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WebSourceInspect {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
}

/// One Tool Use of a Run (ADR 0119). No entry has a result text or a ToolCall identity. A field
/// that only the result of the call gives is present only when the state is `done`.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ToolUseInspect {
    /// A `read_chapter` call. `number` is the one of the Chapter in the book, when it has one, and
    /// the title is the title at the time of the read.
    ChapterRead {
        state: ToolUseStateInspect,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        number: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        chapter_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
    },
    /// A `search_manuscript` call and the count of the matches of its result.
    KeywordSearch {
        state: ToolUseStateInspect,
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        matches: Option<u32>,
    },
    /// A `hybrid_search_manuscript` call and the count of the passages of its result.
    HybridSearch {
        state: ToolUseStateInspect,
        question: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        passages: Option<u32>,
        // The exact terms of the call when the search by meaning was not available, so the result has
        // only the passages with these terms. The list can be empty. No field for each other call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        exact_terms: Option<Vec<String>>,
    },
    /// A `read_memory_entry` call. The title is the title at the time of the read, and the entry
    /// is the entry that the read gave.
    MemoryRead {
        state: ToolUseStateInspect,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        memory_entry_id: Option<String>,
    },
    /// A `search_memory` call and the count of the entries of its result.
    MemorySearch {
        state: ToolUseStateInspect,
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        entries: Option<u32>,
    },
    /// A `load_skill` call.
    SkillLoad {
        state: ToolUseStateInspect,
        skill: String,
    },
    /// A `web_search` call and each search result of its result, in result order.
    WebSearch {
        state: ToolUseStateInspect,
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        sources: Option<Vec<WebSourceInspect>>,
    },
    /// A `web_fetch` call.
    WebFetch {
        state: ToolUseStateInspect,
        urls: Vec<String>,
    },
    /// A `propose_edit` call. It is `done` only when it opened or revised a Proposal.
    ChangeProposal { state: ToolUseStateInspect },
    /// A `submit_research` call. It is `done` only when it recorded a Research Artifact.
    ResearchResult { state: ToolUseStateInspect },
}
