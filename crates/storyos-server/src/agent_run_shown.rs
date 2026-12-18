//! The wire form of the data of a Run that the panel shows for an exchange. The Run read and the
//! Conversation read give them in the same form (ADR 0115).

use storyos_application::SubrunEntry;
use storyos_contracts as contracts;
use storyos_core::{PlanStep, PlanStepStatus, SkillUse, ToolUse, ToolUseState};

/// No field when the Run used no Skill (ADR 0089).
pub(super) fn skill_uses(uses: Option<Vec<SkillUse>>) -> Option<Vec<contracts::SkillUseInspect>> {
    uses.filter(|uses| !uses.is_empty()).map(|uses| {
        uses.into_iter()
            .map(|skill_use| match skill_use {
                SkillUse::AuthorSelected { name } => {
                    contracts::SkillUseInspect::AuthorSelected { name }
                }
                SkillUse::AgentSelected { name, reason } => {
                    contracts::SkillUseInspect::AgentSelected { name, reason }
                }
            })
            .collect()
    })
}

/// No field when the Run has no Tool Use (ADR 0119).
pub(super) fn tool_uses(uses: Option<Vec<ToolUse>>) -> Option<Vec<contracts::ToolUseInspect>> {
    let state = |state| match state {
        ToolUseState::Working => contracts::ToolUseStateInspect::Working,
        ToolUseState::Done => contracts::ToolUseStateInspect::Done,
    };
    uses.filter(|uses| !uses.is_empty()).map(|uses| {
        uses.into_iter()
            .map(|tool_use| match tool_use {
                ToolUse::ChapterRead {
                    state: of,
                    number,
                    read,
                } => {
                    let (chapter_id, title) = read.unzip();
                    contracts::ToolUseInspect::ChapterRead {
                        state: state(of),
                        number,
                        chapter_id,
                        title,
                    }
                }
                ToolUse::KeywordSearch {
                    state: of,
                    query,
                    matches,
                } => contracts::ToolUseInspect::KeywordSearch {
                    state: state(of),
                    query,
                    matches,
                },
                ToolUse::HybridSearch {
                    state: of,
                    question,
                    passages,
                } => contracts::ToolUseInspect::HybridSearch {
                    state: state(of),
                    question,
                    passages,
                },
                ToolUse::MemoryRead {
                    state: of,
                    title,
                    entry,
                } => contracts::ToolUseInspect::MemoryRead {
                    state: state(of),
                    title,
                    entry_number: Some(entry.to_string()),
                },
                ToolUse::MemorySearch {
                    state: of,
                    query,
                    entries,
                } => contracts::ToolUseInspect::MemorySearch {
                    state: state(of),
                    query,
                    entries,
                },
                ToolUse::SkillLoad { state: of, skill } => contracts::ToolUseInspect::SkillLoad {
                    state: state(of),
                    skill,
                },
                ToolUse::WebSearch { state: of, query } => contracts::ToolUseInspect::WebSearch {
                    state: state(of),
                    query,
                },
                ToolUse::WebFetch { state: of, urls } => contracts::ToolUseInspect::WebFetch {
                    state: state(of),
                    urls,
                },
            })
            .collect()
    })
}

pub(super) fn plan(steps: Option<Vec<PlanStep>>) -> Option<Vec<contracts::PlanStepInspect>> {
    steps.map(|steps| {
        steps
            .into_iter()
            .map(|step| contracts::PlanStepInspect {
                text: step.text,
                status: match step.status {
                    PlanStepStatus::Pending => contracts::PlanStepStatusInspect::Pending,
                    PlanStepStatus::InProgress => contracts::PlanStepStatusInspect::InProgress,
                    PlanStepStatus::Completed => contracts::PlanStepStatusInspect::Completed,
                },
            })
            .collect()
    })
}

pub(super) fn subruns(
    entries: Option<Vec<SubrunEntry>>,
) -> Option<Vec<contracts::SubrunEntryInspect>> {
    entries.map(|entries| {
        (entries.into_iter())
            .map(|entry| contracts::SubrunEntryInspect {
                subrun_id: entry.subrun_id,
                title: entry.title,
                state: super::subrun::subrun_state(entry.state),
            })
            .collect()
    })
}
