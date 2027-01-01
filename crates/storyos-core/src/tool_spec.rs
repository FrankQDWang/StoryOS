//! The trusted StoryOS ToolSpecs of the research tools (ADR 0034, ADR 0084) and of the Host Tools
//! (ADR 0091). A ToolSpec does not name the service behind it; the Tool Registration binds the
//! service.
//!
//! The callable contract is a typed intake, not a JSON Schema validator. A search takes one query
//! and an optional result count. When the server of a Registration also requires a search goal,
//! the Registration derives it from the query with `SEARCH_GOAL_PREFIX`, so the model gives one
//! free-text field and the destination receives no other content.

use serde::Deserialize;
use serde_json::{Map, Value};

/// The bound of the total text of one research tool result.
pub const TOOL_RESULT_TEXT_MAX_BYTES: usize = 256 * 1024;
const QUERY_MAX_CHARS: usize = 512;
const RESULT_COUNT_MAX: u8 = 10;
const URLS_MAX: usize = 5;
const URL_MAX_CHARS: usize = 2048;
/// The fixed text before the query in the derived search goal.
const SEARCH_GOAL_PREFIX: &str = "Rank first the pages that answer this search: ";

/// The operation of a ToolSpec.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolOperation {
    WebSearch,
    WebFetch,
    /// The Host Tool with which the Agent says that the work of the Run is complete.
    Finish,
    /// The Host Tool with which the Agent proposes a change of Chapter blocks.
    ProposeEdit,
    ProposeReplacement,
    /// The Host Tool with which the Agent gives one research synthesis (ADR 0091).
    SubmitResearch,
    /// The Host Tool with which the Agent reads a stored research result again (ADR 0093).
    ReadToolResult,
    /// The Host Tool with which the Agent loads one Skill of the catalog (ADR 0089).
    LoadSkill,
    /// The Host Tool with which the Agent reads one file of a Skill that its Run has (ADR 0089).
    ReadSkillResource,
    /// The Host Tool with which the Agent reads the text of one Chapter (ADR 0095).
    ReadChapter,
    /// The Host Tool with which the Agent finds an exact term in the manuscript (ADR 0095).
    SearchManuscript,
    /// The Host Tool with which the Agent finds the passages that answer a question (ADR 0095).
    HybridSearchManuscript,
    /// The Host Tool with which the Agent writes one Memory Entry on the request of the author
    /// (ADR 0094).
    WriteMemory,
    /// The Host Tool with which the Agent reads one Memory Entry (ADR 0094).
    ReadMemoryEntry,
    /// The Host Tool with which the Agent finds the Memory Entries that hold an exact term (ADR
    /// 0094).
    SearchMemory,
    /// The Host Tool with which a capture gives its Memory Observations and ends (ADR 0094).
    RecordMemoryObservations,
    /// The Host Tool with which a consolidation pass gives its operations and ends (ADR 0094).
    ApplyMemoryOperations,
    /// The Host Tool with which an intent pass gives the intent of its character and ends (ADR
    /// 0101).
    RecordCharacterIntent,
    /// The Host Tool with which the Agent of a Run of the author records the plan of its work
    /// (ADR 0103).
    UpdatePlan,
    /// The Host Tool with which a Run of the author gives one reading task to a Subrun (ADR
    /// 0103).
    StartSubrun,
}

/// One field that a destination may receive. A destination receives no Ambient Context.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IntakeField {
    Query,
    ResultCount,
    UrlList,
}

/// The external read of one ToolCall.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExternalRead {
    OneSearch,
    GivenUrls,
}

/// The upper bound of the effects of one ToolCall: one external read and one Outbound Disclosure
/// of one intake field. No ToolSpec declares an external write. The type has no project read,
/// Artifact write, or Authoritative State mutation, and a server annotation never changes it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ToolEffectEnvelope {
    pub external_read: ExternalRead,
    pub outbound_disclosure: IntakeField,
}

/// One versioned StoryOS ToolSpec.
#[derive(Debug, Eq, PartialEq)]
pub struct ToolSpec {
    pub revision: &'static str,
    pub operation: ToolOperation,
    /// The Destination Context Intake Contract: the only fields the destination receives.
    pub intake_contract: &'static [IntakeField],
    /// `None` for a Host Tool: it has no external effect.
    pub envelope: Option<ToolEffectEnvelope>,
    /// The result is text content of at most this many bytes in total.
    pub result_text_max_bytes: usize,
}

pub const WEB_SEARCH_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.web-search.v1",
    operation: ToolOperation::WebSearch,
    intake_contract: &[IntakeField::Query, IntakeField::ResultCount],
    envelope: Some(ToolEffectEnvelope {
        external_read: ExternalRead::OneSearch,
        outbound_disclosure: IntakeField::Query,
    }),
    result_text_max_bytes: TOOL_RESULT_TEXT_MAX_BYTES,
};

pub const WEB_FETCH_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.web-fetch.v1",
    operation: ToolOperation::WebFetch,
    intake_contract: &[IntakeField::UrlList],
    envelope: Some(ToolEffectEnvelope {
        external_read: ExternalRead::GivenUrls,
        outbound_disclosure: IntakeField::UrlList,
    }),
    result_text_max_bytes: TOOL_RESULT_TEXT_MAX_BYTES,
};

/// The Host Tool `finish` of a Subrun: one argument `answer`, the final answer of the Run, and
/// an empty result when the call counts (ADR 0091, ADR 0111). A stored call of a Run of the
/// author before ADR 0131 has this form too.
pub const FINISH_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.finish.v2",
    operation: ToolOperation::Finish,
    intake_contract: &[],
    envelope: None,
    result_text_max_bytes: 0,
};

/// The Host Tool `finish` of a Run of the author: the required list `used_memory` of the Memory
/// Entries that the answer used (ADR 0131). The text beside the call is the answer (ADR 0174).
pub const AUTHOR_FINISH_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.finish.v4",
    operation: ToolOperation::Finish,
    intake_contract: &[],
    envelope: None,
    result_text_max_bytes: 0,
};

/// The Host Tool `finish` of a stored Run of the author from before ADR 0174: the argument
/// `answer` and the list `used_memory`. No request declares it.
pub const STORED_AUTHOR_FINISH_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.finish.v3",
    operation: ToolOperation::Finish,
    intake_contract: &[],
    envelope: None,
    result_text_max_bytes: 0,
};

/// The Host Tool `propose_edit`: the content of one prose change reply (ADR 0091).
pub const PROPOSE_EDIT_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.propose-edit.v1",
    operation: ToolOperation::ProposeEdit,
    intake_contract: &[],
    envelope: None,
    result_text_max_bytes: 512,
};

/// The ToolSpec of a pinned revision. `None` is a revision that this build does not know.
pub fn tool_spec(revision: &str) -> Option<&'static ToolSpec> {
    [
        &WEB_SEARCH_TOOL_SPEC,
        &WEB_FETCH_TOOL_SPEC,
        &FINISH_TOOL_SPEC,
        &AUTHOR_FINISH_TOOL_SPEC,
        &STORED_AUTHOR_FINISH_TOOL_SPEC,
        &PROPOSE_EDIT_TOOL_SPEC,
        &crate::SUBMIT_RESEARCH_TOOL_SPEC,
        &crate::READ_TOOL_RESULT_TOOL_SPEC,
        &crate::LOAD_SKILL_TOOL_SPEC,
        &crate::READ_SKILL_RESOURCE_TOOL_SPEC,
        &crate::READ_CHAPTER_TOOL_SPEC,
        &crate::SEARCH_MANUSCRIPT_TOOL_SPEC,
        &crate::HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC,
        &crate::WRITE_MEMORY_TOOL_SPEC,
        &crate::READ_MEMORY_ENTRY_TOOL_SPEC,
        &crate::SEARCH_MEMORY_TOOL_SPEC,
        &crate::RECORD_MEMORY_OBSERVATIONS_TOOL_SPEC,
        &crate::APPLY_MEMORY_OPERATIONS_TOOL_SPEC,
        &crate::RECORD_CHARACTER_INTENT_TOOL_SPEC,
        &crate::UPDATE_PLAN_TOOL_SPEC,
        &crate::START_SUBRUN_TOOL_SPEC,
        &crate::PROPOSE_REPLACEMENT_TOOL_SPEC,
    ]
    .into_iter()
    .find(|spec| spec.revision == revision)
}

/// The validated intake of one ToolCall.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolIntake {
    WebSearch {
        query: String,
        result_count: Option<u8>,
    },
    WebFetch {
        urls: Vec<String>,
    },
    /// `answer` is the final answer of a Subrun, which can be empty (ADR 0111). The answer of a Run
    /// of the author is the text beside the call (ADR 0174). `used_memory` is the list of a Run of
    /// the author (ADR 0131), and a Subrun has none.
    Finish {
        answer: Option<String>,
        used_memory: Option<Vec<crate::UsedMemoryRow>>,
    },
    ProposeEdit(crate::ProposedEdit),
    ProposeReplacement(crate::ProposedReplacement),
    SubmitResearch {
        summary: String,
        claims: Vec<crate::ClaimCandidate>,
    },
    ReadToolResult {
        call_id: String,
    },
    LoadSkill {
        skill: String,
        reason: String,
    },
    ReadSkillResource {
        skill: String,
        path: String,
    },
    ReadChapter {
        chapter: i64,
        first_block: Option<i64>,
        last_block: Option<i64>,
    },
    SearchManuscript {
        query: String,
        after_block_id: Option<String>,
    },
    HybridSearchManuscript {
        question: String,
        terms: Vec<String>,
    },
    WriteMemory(crate::MemoryWrite),
    ReadMemoryEntry {
        entry: i64,
    },
    SearchMemory {
        query: String,
    },
    RecordMemoryObservations(Vec<crate::ObservationCandidate>),
    ApplyMemoryOperations(Vec<crate::MemoryOperationCandidate>),
    RecordCharacterIntent {
        intent: String,
        questions: Vec<String>,
    },
    UpdatePlan {
        steps: Vec<crate::PlanStep>,
    },
    StartSubrun {
        title: String,
        brief: String,
        /// The Subrun is a Whole-Book Review (`subrun_scope`).
        whole_book: bool,
    },
}

/// Why the arguments of a function call do not fit the typed intake.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IntakeRefusal {
    /// Not an object of the declared fields, or a field of the wrong type.
    Malformed,
    Query,
    ResultCount,
    UrlCount,
    Url,
    /// A text of the arguments has U+0000, which the store cannot keep in a `jsonb` value.
    UnstorableText,
    /// The `reason` of a load is empty, has more than 512 characters, or has a control character.
    Reason,
    /// The `terms` of a passage search are more than 8, or a term is empty or has more than 64
    /// characters.
    Terms,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchArguments {
    query: String,
    #[serde(default)]
    result_count: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FetchArguments {
    urls: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FinishArguments {
    answer: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthorFinishArguments {
    used_memory: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredAuthorFinishArguments {
    answer: String,
    used_memory: Vec<Value>,
}

/// The rows of a list `used_memory`. Serde also takes a list for a struct, so each row must be an
/// object.
fn used_memory_rows(rows: Vec<Value>) -> Result<Vec<crate::UsedMemoryRow>, IntakeRefusal> {
    (rows.into_iter())
        .map(|row| match row.is_object() {
            true => serde_json::from_value(row).map_err(|_| IntakeRefusal::Malformed),
            false => Err(IntakeRefusal::Malformed),
        })
        .collect()
}

/// The strict JSON Schema of the arguments of `search_memory`.
pub(crate) fn exact_search_parameters() -> Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "The exact text to find, with the same letter case. It is not a \
                                question."
            }
        },
        "required": ["query"],
        "additionalProperties": false
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExactSearchArguments {
    query: String,
}

/// The query of the arguments of an exact search, by the query rule of `web_search`. An empty
/// query, a query above 512 characters, and a query with a control character do not fit.
fn exact_search_query(arguments: &Value) -> Result<String, IntakeRefusal> {
    let ExactSearchArguments { query } =
        ExactSearchArguments::deserialize(arguments).map_err(|_| IntakeRefusal::Malformed)?;
    match query_fits(&query) {
        true => Ok(query),
        false => Err(IntakeRefusal::Query),
    }
}

/// Whether `query` fits the query rule: 1 to 512 characters, not only white space, and no
/// control character.
pub(crate) fn query_fits(query: &str) -> bool {
    !query.trim().is_empty()
        && query.chars().count() <= QUERY_MAX_CHARS
        && !query.chars().any(char::is_control)
}

impl ToolSpec {
    /// Validates the complete arguments of one function call against the typed intake. A search
    /// takes a query of 1 to 512 characters and an optional result count of 1 to 10. A fetch
    /// takes 1 to 5 absolute `http` or `https` URLs with a host and no user information. A query
    /// or a URL with a control character (Unicode category Cc: U+0000 to U+001F, U+007F, and
    /// U+0080 to U+009F) does not fit: the store cannot keep U+0000 in a `jsonb` value, and a
    /// query or a URL is one line of text.
    pub fn intake(&self, arguments: &Value) -> Result<ToolIntake, IntakeRefusal> {
        match self.operation {
            ToolOperation::WebSearch => {
                let SearchArguments {
                    query,
                    result_count,
                } = SearchArguments::deserialize(arguments)
                    .map_err(|_| IntakeRefusal::Malformed)?;
                if !query_fits(&query) {
                    return Err(IntakeRefusal::Query);
                }
                if result_count.is_some_and(|count| count == 0 || count > RESULT_COUNT_MAX) {
                    return Err(IntakeRefusal::ResultCount);
                }
                Ok(ToolIntake::WebSearch {
                    query,
                    result_count,
                })
            }
            ToolOperation::WebFetch => {
                let FetchArguments { urls } =
                    FetchArguments::deserialize(arguments).map_err(|_| IntakeRefusal::Malformed)?;
                if urls.is_empty() || urls.len() > URLS_MAX {
                    return Err(IntakeRefusal::UrlCount);
                }
                if !urls.iter().all(|url| absolute_web_url(url)) {
                    return Err(IntakeRefusal::Url);
                }
                Ok(ToolIntake::WebFetch { urls })
            }
            ToolOperation::Finish => {
                let malformed = |_| IntakeRefusal::Malformed;
                let (answer, used_memory) = if self.revision == AUTHOR_FINISH_TOOL_SPEC.revision {
                    let AuthorFinishArguments { used_memory } =
                        AuthorFinishArguments::deserialize(arguments).map_err(malformed)?;
                    (None, Some(used_memory_rows(used_memory)?))
                } else if self.revision == STORED_AUTHOR_FINISH_TOOL_SPEC.revision {
                    let StoredAuthorFinishArguments {
                        answer,
                        used_memory,
                    } = StoredAuthorFinishArguments::deserialize(arguments).map_err(malformed)?;
                    (Some(answer), Some(used_memory_rows(used_memory)?))
                } else {
                    let FinishArguments { answer } =
                        FinishArguments::deserialize(arguments).map_err(malformed)?;
                    (Some(answer), None)
                };
                // PostgreSQL refuses U+0000 in `jsonb`, which keeps the arguments.
                let sentences = used_memory.iter().flatten().map(|row| &row.sentence);
                if (answer.iter().chain(sentences)).any(|text| text.contains('\0')) {
                    return Err(IntakeRefusal::Malformed);
                }
                Ok(ToolIntake::Finish {
                    answer,
                    used_memory,
                })
            }
            ToolOperation::ProposeEdit => crate::ProposedEdit::deserialize(arguments)
                .map(ToolIntake::ProposeEdit)
                .map_err(|_| IntakeRefusal::Malformed),
            ToolOperation::ProposeReplacement => crate::propose_replacement::intake(arguments),
            ToolOperation::SubmitResearch => crate::submit_research::intake(arguments),
            ToolOperation::ReadToolResult => crate::read_tool_result::intake(arguments),
            ToolOperation::LoadSkill => crate::load_skill::intake(arguments),
            ToolOperation::ReadSkillResource => crate::read_skill_resource::intake(arguments),
            ToolOperation::ReadChapter => crate::read_chapter::intake(arguments),
            ToolOperation::SearchManuscript => crate::search_manuscript::intake(arguments),
            ToolOperation::HybridSearchManuscript => {
                crate::hybrid_search_manuscript::intake(arguments)
            }
            ToolOperation::WriteMemory => crate::write_memory::intake(arguments),
            ToolOperation::ReadMemoryEntry => crate::read_memory_entry::intake(arguments),
            ToolOperation::SearchMemory => {
                exact_search_query(arguments).map(|query| ToolIntake::SearchMemory { query })
            }
            ToolOperation::RecordMemoryObservations => {
                crate::record_memory_observations::intake(arguments)
            }
            ToolOperation::ApplyMemoryOperations => {
                crate::apply_memory_operations::tool_intake(arguments)
            }
            ToolOperation::RecordCharacterIntent => {
                crate::record_character_intent::intake(arguments)
            }
            ToolOperation::UpdatePlan => crate::update_plan::intake(arguments),
            ToolOperation::StartSubrun => crate::start_subrun::intake(arguments),
        }
    }
}

/// The argument names that one server tool takes for the fields of a typed intake. This is a
/// trusted adapter rule of the Tool Registration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ServerArguments {
    Search {
        query: &'static str,
        /// The required goal field, which receives `SEARCH_GOAL_PREFIX` and the query.
        goal: Option<&'static str>,
        result_count: &'static str,
    },
    Fetch {
        urls: &'static str,
    },
}

impl ServerArguments {
    /// The argument names that each request sends.
    pub fn always_sent(&self) -> Vec<&'static str> {
        match self {
            Self::Search { query, goal, .. } => {
                [Some(*query), *goal].into_iter().flatten().collect()
            }
            Self::Fetch { urls } => vec![*urls],
        }
    }

    /// Each argument name that a request can send. A search sends its result count only when
    /// the intake has one.
    pub fn sent(&self) -> Vec<&'static str> {
        let mut names = self.always_sent();
        if let Self::Search { result_count, .. } = self {
            names.push(*result_count);
        }
        names
    }

    /// The server arguments of an intake. `None` when the intake is of another operation.
    pub fn map(&self, intake: &ToolIntake) -> Option<Map<String, Value>> {
        let mut arguments = Map::new();
        match (self, intake) {
            (
                Self::Search {
                    query: query_name,
                    goal,
                    result_count: count_name,
                },
                ToolIntake::WebSearch {
                    query,
                    result_count,
                },
            ) => {
                arguments.insert((*query_name).to_owned(), Value::from(query.as_str()));
                if let Some(goal) = goal {
                    arguments.insert(
                        (*goal).to_owned(),
                        Value::from(format!("{SEARCH_GOAL_PREFIX}{query}")),
                    );
                }
                if let Some(count) = result_count {
                    arguments.insert((*count_name).to_owned(), Value::from(*count));
                }
            }
            (Self::Fetch { urls: urls_name }, ToolIntake::WebFetch { urls }) => {
                arguments.insert((*urls_name).to_owned(), Value::from(urls.clone()));
            }
            (
                Self::Search { .. },
                ToolIntake::WebFetch { .. }
                | ToolIntake::Finish { .. }
                | ToolIntake::ProposeEdit(_)
                | ToolIntake::ProposeReplacement(_)
                | ToolIntake::SubmitResearch { .. }
                | ToolIntake::ReadToolResult { .. }
                | ToolIntake::LoadSkill { .. }
                | ToolIntake::ReadSkillResource { .. }
                | ToolIntake::ReadChapter { .. }
                | ToolIntake::SearchManuscript { .. }
                | ToolIntake::HybridSearchManuscript { .. }
                | ToolIntake::WriteMemory(_)
                | ToolIntake::ReadMemoryEntry { .. }
                | ToolIntake::SearchMemory { .. }
                | ToolIntake::RecordMemoryObservations(_)
                | ToolIntake::ApplyMemoryOperations(_)
                | ToolIntake::RecordCharacterIntent { .. }
                | ToolIntake::UpdatePlan { .. }
                | ToolIntake::StartSubrun { .. },
            )
            | (
                Self::Fetch { .. },
                ToolIntake::WebSearch { .. }
                | ToolIntake::Finish { .. }
                | ToolIntake::ProposeEdit(_)
                | ToolIntake::ProposeReplacement(_)
                | ToolIntake::SubmitResearch { .. }
                | ToolIntake::ReadToolResult { .. }
                | ToolIntake::LoadSkill { .. }
                | ToolIntake::ReadSkillResource { .. }
                | ToolIntake::ReadChapter { .. }
                | ToolIntake::SearchManuscript { .. }
                | ToolIntake::HybridSearchManuscript { .. }
                | ToolIntake::WriteMemory(_)
                | ToolIntake::ReadMemoryEntry { .. }
                | ToolIntake::SearchMemory { .. }
                | ToolIntake::RecordMemoryObservations(_)
                | ToolIntake::ApplyMemoryOperations(_)
                | ToolIntake::RecordCharacterIntent { .. }
                | ToolIntake::UpdatePlan { .. }
                | ToolIntake::StartSubrun { .. },
            ) => {
                return None;
            }
        }
        Some(arguments)
    }
}

fn absolute_web_url(text: &str) -> bool {
    text.chars().count() <= URL_MAX_CHARS
        && !text.chars().any(|c| c.is_whitespace() || c.is_control())
        && url::Url::parse(text).is_ok_and(|url| {
            matches!(url.scheme(), "https" | "http")
                && url.host_str().is_some_and(|host| !host.is_empty())
                && url.username().is_empty()
                && url.password().is_none()
        })
}

#[cfg(test)]
#[path = "tool_spec_tests.rs"]
mod tests;
