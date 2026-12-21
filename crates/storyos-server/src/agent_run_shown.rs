//! The wire form of the data of a Run that the panel shows for an exchange. The Run read and the
//! Conversation read give them in the same form (ADR 0115).

use storyos_application::{AgentRunSteeringInspect, RunTimelineItem, SubrunEntry};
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
    uses.filter(|uses| !uses.is_empty())
        .map(|uses| uses.into_iter().map(tool_use).collect())
}

/// No field when the Run has no item.
pub(super) fn timeline(
    items: Option<Vec<RunTimelineItem>>,
) -> Option<Vec<contracts::RunTimelineItemInspect>> {
    let items: Vec<_> = (items?.into_iter())
        .filter_map(|item| match item {
            RunTimelineItem::ToolUse {
                tool_call_id,
                tool_use: used,
            } => Some(contracts::RunTimelineItemInspect::ToolUse {
                tool_call_id,
                tool_use: tool_use(used),
            }),
            RunTimelineItem::SteeringInput(input) => {
                Some(contracts::RunTimelineItemInspect::SteeringInput {
                    steering_input: steering_input(input),
                })
            }
            RunTimelineItem::Subrun(entry) => Some(contracts::RunTimelineItemInspect::Subrun {
                subrun: subrun(entry),
            }),
            // The contract has no Work Note yet. Part 2 of #2505 adds its kind with the panel and
            // removes this arm.
            RunTimelineItem::WorkNote { .. } => None,
        })
        .collect();
    (!items.is_empty()).then_some(items)
}

fn tool_use(tool_use: ToolUse) -> contracts::ToolUseInspect {
    let state = |state| match state {
        ToolUseState::Working => contracts::ToolUseStateInspect::Working,
        ToolUseState::Done => contracts::ToolUseStateInspect::Done,
    };
    match tool_use {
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
            memory_entry_id,
        } => contracts::ToolUseInspect::MemoryRead {
            state: state(of),
            title,
            memory_entry_id,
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
        ToolUse::WebSearch {
            state: of,
            query,
            sources,
        } => contracts::ToolUseInspect::WebSearch {
            state: state(of),
            query,
            sources: sources.map(|sources| {
                (sources.into_iter())
                    .map(|source| contracts::WebSourceInspect {
                        url: source.url,
                        title: source.title,
                    })
                    .collect()
            }),
        },
        ToolUse::WebFetch { state: of, urls } => contracts::ToolUseInspect::WebFetch {
            state: state(of),
            urls,
        },
    }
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
    entries.map(|entries| entries.into_iter().map(subrun).collect())
}

fn steering_input(input: AgentRunSteeringInspect) -> contracts::AgentRunSteeringInspect {
    contracts::AgentRunSteeringInspect {
        steering_input_id: input.steering_input_id,
        input_position: input.input_position,
        author_message: input.author_message,
        input_snapshot_id: input.input_snapshot_id,
        model_attempt_id: input.model_attempt_id,
    }
}

fn subrun(entry: SubrunEntry) -> contracts::SubrunEntryInspect {
    contracts::SubrunEntryInspect {
        subrun_id: entry.subrun_id,
        title: entry.title,
        state: super::subrun::subrun_state(entry.state),
    }
}
