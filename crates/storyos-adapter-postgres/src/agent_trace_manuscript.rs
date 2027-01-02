//! The evidence of one Run: the manuscript text that StoryOS gave, the sources that the draft names, the
//! time of its first paragraph, and the usage. The records have identities and quantities, and no text.

use std::collections::{BTreeMap, BTreeSet};

use storyos_application::{CreateAgentRunError, ModelUsage, ProjectScope};
use storyos_core::{
    AgentRunKind, AgentRunStatus, AgentTraceAccess, GotChapterBlocks, ManuscriptEvidence,
    ToolCallState, ToolOperation,
};

use super::agent_trace_item::AgentTraceContent;
use super::agent_trace_manuscript_facts::{self as facts, Facts};
use super::{agent_run_database_error, end_agent_run_read};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

/// The manuscript text that the Tools of the Run can read.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentTraceScope {
    /// `project`: each Tool reads the Head of each Chapter of the Project at its call.
    pub manuscript: &'static str,
    /// The Current Chapter of the first request and its Revision.
    pub current_chapter: Option<(String, String)>,
}

/// What happened to the request that had a tool result.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AgentTraceRequestState {
    Sent,
    /// The provider refused the request.
    Refused,
    NotSent,
    /// The outcome of the request is not known, or the Run has not sent it.
    Unknown,
}

/// The last request of one decision position. It has no Attempt before its dispatch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentTraceRequest {
    pub position: u64,
    pub attempt_id: Option<String>,
    pub state: AgentTraceRequestState,
    /// The indexes of the output items of its response that have a message text, from 0.
    pub text_items: Vec<i64>,
}

/// The first request with the result of one call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentTraceDelivery {
    pub position: u64,
    pub attempt_id: Option<String>,
    pub state: AgentTraceRequestState,
    /// The tokens that the request keeps of a result that it cuts.
    pub kept_result_tokens: Option<u64>,
    /// The count of the later requests whose record lists the result. A request that continues a response
    /// does not send the result again.
    pub later_requests: usize,
}

pub struct AgentTraceManuscriptCall {
    pub tool_call_id: String,
    pub position: u64,
    pub call_position: i32,
    pub attempt_id: String,
    pub operation: ToolOperation,
    pub state: ToolCallState,
    pub refusal: Option<String>,
    /// Whether the settled call has the record of the Blocks that it left out. A call from before the
    /// record has none.
    pub omission_record: bool,
    /// Whether the result has only a part of a Block, or of the open suggestion of a Block.
    pub cut_block: bool,
    pub delivery: Option<AgentTraceDelivery>,
}

/// One Block that a `propose_edit` call changed, or a Decision from before that Tool, which has no call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentTraceDraft {
    pub position: u64,
    pub attempt_id: String,
    pub tool_call_id: Option<String>,
    pub proposal_id: Option<String>,
    pub chapter_id: String,
    pub base_revision_id: String,
    pub block_id: String,
    /// The number of the Block in the base Revision, from 1.
    pub block: Option<usize>,
}

/// One Memory Entry that the final answer names as used (ADR 0131).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentTraceMemoryUse {
    /// The decision position of the `finish` call that names it.
    pub position: u64,
    pub memory_entry_id: String,
    pub version: i64,
    /// Whether the Run read the entry. Else the Run had only its line in the Memory index.
    pub read: bool,
    /// Whether the text that the Run read has the sentence that the answer names.
    pub sentence_found: bool,
}

/// One citation of a claim of a research result.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentTraceResearchCitation {
    pub position: u64,
    pub research_artifact_id: String,
    /// The number of the claim, from 1.
    pub claim: usize,
    pub kind: String,
    pub source_id: String,
}

/// The elapsed microseconds from the admission of the Run to the store of the first complete paragraph
/// of the first change that opened, and of the final answer.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AgentTraceFirstParagraph {
    pub change_us: Option<i64>,
    pub answer_us: Option<i64>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AgentTraceTokens {
    pub requests: usize,
    pub input: u64,
    pub output: u64,
}

/// The usage of the requests of the Run that left StoryOS. The price of the route is not recorded, so there is no charge.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AgentTraceUsage {
    pub model_requests: usize,
    pub reported: AgentTraceTokens,
    /// The cached part of the reported input, and the count of the requests that reported it.
    pub cached_input: u64,
    pub cached_requests: usize,
    pub estimated: AgentTraceTokens,
    pub unknown_requests: usize,
}

pub struct AgentTraceManuscript {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub scope: AgentTraceScope,
    /// The count of the decision positions whose request the provider got.
    pub model_turns: usize,
    pub requests: Vec<AgentTraceRequest>,
    /// The count of the earlier Runs whose text the first request of this Run continues.
    pub continued_runs: usize,
    pub evidence: ManuscriptEvidence,
    /// The calls in the order of `evidence.calls`.
    pub calls: Vec<AgentTraceManuscriptCall>,
    pub drafts: Vec<AgentTraceDraft>,
    pub memory_uses: Vec<AgentTraceMemoryUse>,
    pub research_citations: Vec<AgentTraceResearchCitation>,
    pub first_paragraph: AgentTraceFirstParagraph,
    pub usage: AgentTraceUsage,
}

impl PostgresProjectReader {
    /// The evidence of one Run in the current Project Scope, in one snapshot.
    pub async fn agent_trace_manuscript(
        &self,
        scope: &ProjectScope,
        run_id: &str,
    ) -> Result<Option<AgentTraceManuscript>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = manuscript(&client, scope, run_id).await;
        end_agent_run_read(&client, result).await
    }
}

/// The text of the Block `number`, from 1, of a Chapter Revision that the evidence of an author Run
/// names.
pub(super) async fn block_text(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    revision_id: &str,
    number: u32,
) -> Result<Option<AgentTraceContent>, CreateAgentRunError> {
    let Some(facts) = (facts::read(client, scope, run_id).await?)
        .filter(|facts| AgentTraceAccess::calls(facts.kind) == AgentTraceAccess::Author)
    else {
        return Ok(None);
    };
    let named: BTreeSet<_> = (revisions(&facts).into_iter())
        .filter(|(_, revision)| *revision == revision_id)
        .collect();
    let texts = (crate::open_blocks::revision_blocks(client, scope, &named).await)
        .map_err(agent_run_database_error)?;
    let index = usize::try_from(number).ok().and_then(|n| n.checked_sub(1));
    let block = (texts.into_iter().next()).zip(index);
    Ok(block
        .and_then(|(text, index)| text.blocks.into_iter().nth(index))
        .map(|(_, text)| AgentTraceContent {
            content: Some(text),
        }))
}

async fn manuscript(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<AgentTraceManuscript>, CreateAgentRunError> {
    let Some(facts) = facts::read(client, scope, run_id).await? else {
        return Ok(None);
    };
    let texts = crate::open_blocks::revision_blocks(client, scope, &revisions(&facts))
        .await
        .map_err(agent_run_database_error)?;
    let calls: Vec<_> = facts.calls.iter().map(|(call, _)| call.clone()).collect();
    let evidence =
        storyos_core::manuscript_evidence(&facts.opening, &calls, &facts.earlier, &texts);
    let calls = (facts.calls.iter())
        .map(|(call, stored)| AgentTraceManuscriptCall {
            tool_call_id: call.tool_call_id.clone(),
            position: call.decision_position,
            call_position: call.call_position,
            attempt_id: stored.attempt_id.clone(),
            operation: call.operation,
            state: stored.state,
            refusal: stored.refusal.clone(),
            omission_record: stored.omission_record,
            cut_block: !call.unshown.partial.is_empty(),
            delivery: delivery(&facts.requests, &call.tool_call_id),
        })
        .collect();
    let requests: Vec<_> = facts
        .requests
        .into_iter()
        .map(|(request, _)| request)
        .collect();
    let mut drafts = facts.drafts;
    for draft in &mut drafts {
        draft.block = block_number(&texts, &draft.base_revision_id, &draft.block_id);
    }
    Ok(Some(AgentTraceManuscript {
        kind: facts.kind,
        state: facts.state,
        scope: facts.scope,
        model_turns: (requests.iter())
            .filter(|request| match request.state {
                AgentTraceRequestState::Sent | AgentTraceRequestState::Refused => true,
                AgentTraceRequestState::NotSent | AgentTraceRequestState::Unknown => false,
            })
            .count(),
        requests,
        continued_runs: facts.continued_runs,
        evidence,
        calls,
        drafts,
        memory_uses: facts.memory_uses,
        research_citations: facts.research_citations,
        first_paragraph: facts.first_paragraph,
        usage: usage(&facts.usage),
    }))
}

/// Each Chapter Revision that the facts name.
fn revisions(facts: &Facts) -> BTreeSet<(&str, &str)> {
    let given = (facts.opening.iter().flat_map(|request| &request.chapters))
        .chain(facts.calls.iter().flat_map(|(call, _)| &call.shown))
        .chain(facts.earlier.iter().flat_map(|earlier| &earlier.shown))
        .map(|shown| (shown.chapter_id.as_str(), shown.revision_id.as_str()));
    let unshown = (facts.calls.iter().map(|(call, _)| &call.unshown))
        .chain(facts.earlier.iter().map(|earlier| &earlier.unshown));
    let left_out = unshown.flat_map(|unshown| {
        let partial = (unshown.partial.iter())
            .map(|part| (part.chapter_id.as_str(), part.revision_id.as_str()));
        let omitted = (unshown.omitted.iter())
            .map(|omitted| (omitted.chapter_id.as_str(), omitted.revision_id.as_str()));
        partial.chain(omitted)
    });
    let drafts = (facts.drafts.iter())
        .map(|draft| (draft.chapter_id.as_str(), draft.base_revision_id.as_str()));
    given.chain(left_out).chain(drafts).collect()
}

fn block_number(texts: &[GotChapterBlocks], revision_id: &str, block_id: &str) -> Option<usize> {
    let revision = texts.iter().find(|text| text.revision_id == revision_id)?;
    let index = (revision.blocks.iter()).position(|(known, _)| known == block_id)?;
    Some(index + 1)
}

/// The first request of `requests`, in the order of the Run, that has the result of `tool_call_id`.
fn delivery(
    requests: &[(AgentTraceRequest, ResultTokens)],
    tool_call_id: &str,
) -> Option<AgentTraceDelivery> {
    let mut with_result = (requests.iter())
        .filter_map(|(request, results)| Some((request, results.get(tool_call_id)?)));
    let (first, kept) = with_result.next()?;
    Some(AgentTraceDelivery {
        position: first.position,
        attempt_id: first.attempt_id.clone(),
        state: first.state,
        kept_result_tokens: *kept,
        later_requests: with_result.count(),
    })
}

fn usage(requests: &[(ModelUsage, Option<u64>)]) -> AgentTraceUsage {
    let mut total = AgentTraceUsage {
        model_requests: requests.len(),
        ..AgentTraceUsage::default()
    };
    let add = |tokens: &mut AgentTraceTokens, input, output| {
        tokens.requests += 1;
        tokens.input += input;
        tokens.output += output;
    };
    for (usage, cached) in requests {
        match *usage {
            ModelUsage::Reported {
                input_tokens,
                output_tokens,
            } => add(&mut total.reported, input_tokens, output_tokens),
            ModelUsage::Estimated {
                input_tokens,
                output_tokens,
            } => add(&mut total.estimated, input_tokens, output_tokens),
            ModelUsage::Unknown => total.unknown_requests += 1,
        }
        if let Some(cached) = cached {
            total.cached_requests += 1;
            total.cached_input += cached;
        }
    }
    total
}

/// The kept tokens of each ToolCall whose result one request has.
pub(super) type ResultTokens = BTreeMap<String, Option<u64>>;

#[cfg(test)]
#[path = "agent_trace_manuscript_tests.rs"]
mod tests;
