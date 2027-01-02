//! The two queries of the Project Conversations of a Project. The Host
//! bounds and the label rule are here.

use std::future::Future;

use storyos_contracts::{
    PROJECT_CONVERSATION_LABEL_MAX_CHARACTERS, PROJECT_CONVERSATION_LIST_MAX_ENTRIES,
    PROJECT_CONVERSATION_RUNS_MAX_ENTRIES, ProjectConversationCompleteness,
};
use storyos_core::AgentRunStatus;

use crate::{
    AgentRunDecisionInspect, AgentRunRecord, ProjectReadError, ProjectScope,
    UnknownCreateSuccessorInspect,
};

/// One Run on the path of a Project Conversation read (ADR 0137).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectConversationRunItem {
    pub run_id: String,
    /// The Conversation of the Run. A Run before the branch point is a Run of another one.
    pub conversation_id: String,
    /// The versions of the turn of the Run in the order of admission, when the Run is a Run of
    /// the read Conversation and the turn has more than one version. Empty otherwise.
    pub versions: Vec<String>,
    pub author_message: String,
    pub chapter_id: String,
    pub status: AgentRunStatus,
    pub created_at: String,
    pub shown: AgentRunShown,
}

/// The data of a Run that the panel shows for an exchange, with their values in the Run read
/// (ADR 0115).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunShown {
    pub decision: AgentRunDecisionInspect,
    pub results: Vec<storyos_contracts::AgentRunResultInspect>,
    pub skill_uses: Vec<storyos_core::SkillUse>,
    pub plan: Option<Vec<storyos_core::PlanStep>>,
    pub unknown_create_successor: Option<UnknownCreateSuccessorInspect>,
    /// The stored time of the settlement that ended the Run, as UTC text, when it has one.
    pub ended_at: Option<String>,
    /// The proved cause of an end with no final answer.
    pub stop_reason: Option<storyos_core::StopReason>,
    /// The Run Timeline.
    pub timeline: Vec<crate::RunTimelineItem>,
    /// Each research call of the Run with an unknown outcome.
    pub unknown_calls: Vec<storyos_contracts::UnknownResearchCallInspect>,
}

/// The Run of another Conversation that the first Run of a branch comes after (ADR 0137).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConversationBranchPoint {
    pub conversation_id: String,
    pub run_id: String,
}

/// The newest Runs of the read path, the newest first, whether the path has an older Run, and
/// the branch point of the Conversation. The versions of each Run are as stored.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoredConversationRuns {
    pub newest_first: Vec<ProjectConversationRunItem>,
    /// The Run read of the first item of `newest_first` (ADR 0175).
    pub newest_run: AgentRunRecord,
    pub older: bool,
    pub branched_from: Option<ConversationBranchPoint>,
}

/// Reads the Project Conversations under an already authenticated exact Project Scope. Each read
/// writes no row.
pub trait ProjectConversationReader: Sync {
    /// Gives at most `limit` Conversations, the Conversation with the newest Run first. Gives
    /// `None` when the Project is not visible in the Project Scope.
    fn read_project_conversations(
        &self,
        scope: &ProjectScope,
        limit: usize,
    ) -> impl Future<Output = Result<Option<Vec<ProjectConversationListItem>>, ProjectReadError>> + Send;

    /// Gives the newest `limit` Runs of the path through the Run `through_run_id`, or through the
    /// newest Run of the Conversation when it is `None`, with their shown data, and whether the
    /// path has an older Run (ADR 0137). It reads the shown data of no other Run. Gives `None`
    /// when the Conversation is not visible in the Project Scope, or when `through_run_id` is not
    /// a Run of the Conversation.
    fn read_project_conversation(
        &self,
        scope: &ProjectScope,
        conversation_id: &str,
        through_run_id: Option<&str>,
        limit: usize,
    ) -> impl Future<Output = Result<Option<StoredConversationRuns>, ProjectReadError>> + Send;
}

/// One entry of the Conversation list. The first Run and the newest Run are the first and the last
/// Run in Run identity order. The times are the Receipt times of their `createAgentRun` commands.
/// The reader gives the whole first author message as `label`; the list cuts it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectConversationListItem {
    pub conversation_id: String,
    pub label: String,
    pub first_run_created_at: String,
    pub newest_run_created_at: String,
    pub newest_run_status: AgentRunStatus,
    pub branched_from: Option<ConversationBranchPoint>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectConversationList {
    pub items: Vec<ProjectConversationListItem>,
    pub completeness: ProjectConversationCompleteness,
}

/// The Runs of one path of a Conversation, the oldest first.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectConversationRead {
    pub runs: Vec<ProjectConversationRunItem>,
    /// The Run read of the last item of `runs` (ADR 0175).
    pub newest_run: AgentRunRecord,
    pub completeness: ProjectConversationCompleteness,
    pub branched_from: Option<ConversationBranchPoint>,
}

/// The label of a Conversation: the start of its first author message, at most
/// `PROJECT_CONVERSATION_LABEL_MAX_CHARACTERS` characters, cut at a character boundary.
pub fn project_conversation_label(first_author_message: &str) -> String {
    first_author_message
        .chars()
        .take(PROJECT_CONVERSATION_LABEL_MAX_CHARACTERS)
        .collect()
}

/// Keeps the first `max` items of a list in newest-first order.
fn bounded<T>(mut items: Vec<T>, max: usize) -> (Vec<T>, ProjectConversationCompleteness) {
    if items.len() > max {
        items.truncate(max);
        (items, ProjectConversationCompleteness::Truncated)
    } else {
        (items, ProjectConversationCompleteness::Complete)
    }
}

pub async fn list_project_conversations(
    reader: &impl ProjectConversationReader,
    scope: &ProjectScope,
) -> Result<Option<ProjectConversationList>, ProjectReadError> {
    let Some(stored) = reader
        .read_project_conversations(scope, PROJECT_CONVERSATION_LIST_MAX_ENTRIES + 1)
        .await?
    else {
        return Ok(None);
    };
    let (mut items, completeness) = bounded(stored, PROJECT_CONVERSATION_LIST_MAX_ENTRIES);
    for item in &mut items {
        item.label = project_conversation_label(&item.label);
    }
    let list = ProjectConversationList {
        items,
        completeness,
    };
    Ok(Some(list))
}

pub async fn read_project_conversation(
    reader: &impl ProjectConversationReader,
    scope: &ProjectScope,
    conversation_id: &str,
    through_run_id: Option<&str>,
) -> Result<Option<ProjectConversationRead>, ProjectReadError> {
    let Some(stored) = reader
        .read_project_conversation(
            scope,
            conversation_id,
            through_run_id,
            PROJECT_CONVERSATION_RUNS_MAX_ENTRIES,
        )
        .await?
    else {
        return Ok(None);
    };
    let completeness = match stored.older {
        true => ProjectConversationCompleteness::Truncated,
        false => ProjectConversationCompleteness::Complete,
    };
    let mut runs = stored.newest_first;
    runs.reverse();
    // A turn with one version shows no list of versions.
    for run in &mut runs {
        if run.versions.len() < 2 {
            run.versions.clear();
        }
    }
    Ok(Some(ProjectConversationRead {
        runs,
        newest_run: stored.newest_run,
        completeness,
        branched_from: stored.branched_from,
    }))
}

#[cfg(test)]
#[path = "project_conversations_tests.rs"]
mod tests;
