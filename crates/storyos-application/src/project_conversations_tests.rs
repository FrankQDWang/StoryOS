use storyos_contracts::{
    PROJECT_CONVERSATION_LABEL_MAX_CHARACTERS as LABEL, PROJECT_CONVERSATION_LIST_MAX_ENTRIES,
    PROJECT_CONVERSATION_RUNS_MAX_ENTRIES, ProjectConversationCompleteness as Completeness,
};
use storyos_core::{
    AgentRunStatus, CurrentPassageAssembly, InstructionBindingInput, ModelAdapter,
    assemble_current_passage_context,
};

use super::{
    AgentRunShown, ProjectConversationListItem, ProjectConversationReader,
    ProjectConversationRunItem, StoredConversationRuns, list_project_conversations,
    project_conversation_label, read_project_conversation,
};
use crate::{
    AgentRunContext, AgentRunDecisionInspect, AgentRunRecord, ProjectId, ProjectReadError,
    ProjectScope, UserId, WorkingTargetAvailability,
};

/// The Run read of the Run `run_id`.
fn record(run_id: String) -> AgentRunRecord {
    AgentRunRecord {
        adapter: ModelAdapter::HostFake,
        project_agent_id: String::new(),
        conversation_id: "conversation-a".to_owned(),
        memory_settings_revision: String::new(),
        captured_memory_settings: None,
        context: AgentRunContext {
            record: assemble_current_passage_context(&CurrentPassageAssembly {
                operation_requirement_id: String::new(),
                input_snapshot_id: String::new(),
                run_id: run_id.clone(),
                owner_user_id: "user-a".to_owned(),
                project_id: "project-a".to_owned(),
                author_message: String::new(),
                chapter_id: "chapter-a".to_owned(),
                chapter_revision_id: None,
                proposal_target_block_ids: None,
                chapter_body: String::new(),
                instruction: InstructionBindingInput::Absent,
                destination_identity: String::new(),
            }),
            assembly_manifest_id: String::new(),
            destination_context_manifest_id: None,
            outbound_disclosure_manifest_id: None,
            working_target_availability: WorkingTargetAvailability::Current,
            reference_availability: Vec::new(),
            joinable_block_ids: Vec::new(),
        },
        run_id,
        status: AgentRunStatus::Completed,
        started_at: String::new(),
        ended_at: None,
        stop_reason: None,
        decision: AgentRunDecisionInspect::Absent,
        results: None,
        skill_uses: None,
        plan: None,
        timeline: None,
        unknown_calls: Vec::new(),
        run_preview: None,
        model: None,
        compactions: Vec::new(),
        reference_recovery: None,
        original_result_retrieval: None,
        unknown_create_successor: None,
    }
}

/// Gives the first `limit` of `count` stored items, as the store does.
struct FixtureReader {
    count: usize,
}

fn reader(count: usize) -> FixtureReader {
    FixtureReader { count }
}

impl ProjectConversationReader for FixtureReader {
    async fn read_project_conversations(
        &self,
        _scope: &ProjectScope,
        limit: usize,
    ) -> Result<Option<Vec<ProjectConversationListItem>>, ProjectReadError> {
        assert_eq!(limit, PROJECT_CONVERSATION_LIST_MAX_ENTRIES + 1);
        let entry = |index| ProjectConversationListItem {
            conversation_id: format!("conversation-{index}"),
            label: format!("message {index}"),
            first_run_created_at: "2026-11-16T09:30:00.000Z".to_owned(),
            newest_run_created_at: "2026-11-16T10:15:00.000Z".to_owned(),
            newest_run_status: AgentRunStatus::Completed,
            branched_from: None,
        };
        Ok(Some((0..self.count.min(limit)).map(entry).collect()))
    }

    async fn read_project_conversation(
        &self,
        _scope: &ProjectScope,
        _conversation_id: &str,
        _through_run_id: Option<&str>,
        limit: usize,
    ) -> Result<Option<StoredConversationRuns>, ProjectReadError> {
        assert_eq!(limit, PROJECT_CONVERSATION_RUNS_MAX_ENTRIES);
        let run = |index| ProjectConversationRunItem {
            run_id: format!("run-{}", self.count - index),
            conversation_id: "conversation-a".to_owned(),
            versions: Vec::new(),
            author_message: format!("message {index}"),
            chapter_id: "chapter-a".to_owned(),
            status: AgentRunStatus::Completed,
            created_at: "2026-11-16T10:15:00.000Z".to_owned(),
            shown: AgentRunShown {
                decision: AgentRunDecisionInspect::Absent,
                results: Vec::new(),
                skill_uses: Vec::new(),
                plan: None,
                unknown_create_successor: None,
                ended_at: None,
                stop_reason: None,
                timeline: Vec::new(),
                unknown_calls: Vec::new(),
            },
        };
        Ok(Some(StoredConversationRuns {
            newest_first: (0..self.count.min(limit)).map(run).collect(),
            newest_run: record(format!("run-{}", self.count)),
            older: self.count > limit,
            branched_from: None,
        }))
    }
}

fn scope() -> ProjectScope {
    ProjectScope::new(UserId::new("user-a"), ProjectId::new("project-a"))
}

#[tokio::test]
async fn the_list_keeps_the_newest_entries_at_its_bound() {
    let max = PROJECT_CONVERSATION_LIST_MAX_ENTRIES;
    let mut results = Vec::new();
    for count in [0, max, max + 1] {
        let list = list_project_conversations(&reader(count), &scope()).await;
        let list = list.unwrap().unwrap();
        let last = list.items.last().map(|item| item.conversation_id.clone());
        results.push((list.items.len(), last, list.completeness));
    }

    let last = Some("conversation-63".to_owned());
    assert_eq!(
        results,
        [
            (0, None, Completeness::Complete),
            (64, last.clone(), Completeness::Complete),
            (64, last, Completeness::Truncated),
        ]
    );
}

#[tokio::test]
async fn the_read_keeps_the_newest_runs_at_its_bound_with_the_oldest_of_them_first() {
    let max = PROJECT_CONVERSATION_RUNS_MAX_ENTRIES;
    let mut results = Vec::new();
    for count in [1, max, max + 1] {
        let read =
            read_project_conversation(&reader(count), &scope(), "conversation-a", None).await;
        let read = read.unwrap().unwrap();
        let ids = [read.runs.first(), read.runs.last()].map(|run| run.unwrap().run_id.clone());
        assert_eq!(read.newest_run.run_id, ids[1]);
        results.push((read.runs.len(), ids, read.completeness));
    }

    let ids = |first: usize, last: usize| [format!("run-{first}"), format!("run-{last}")];
    assert_eq!(
        results,
        [
            (1, ids(1, 1), Completeness::Complete),
            (64, ids(1, 64), Completeness::Complete),
            (64, ids(2, 65), Completeness::Truncated),
        ]
    );
}

#[test]
fn the_label_is_the_start_of_the_first_message_cut_at_a_character_boundary() {
    let at_bound = "雨".repeat(LABEL);
    let labels = [
        "Help with this passage.",
        &at_bound,
        &format!("{at_bound}落"),
    ]
    .map(project_conversation_label);

    assert_eq!(labels, ["Help with this passage.", &at_bound, &at_bound]);
}
