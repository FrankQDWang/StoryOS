//! The Tool Uses, the Subrun entries, and the Steering Inputs of a Run Timeline, in its order.

use storyos_application::{AgentRunSteeringInspect, RunTimelineItem, SubrunEntry};
use storyos_core::ToolUse;

pub(crate) fn tool_uses(timeline: &[RunTimelineItem]) -> Vec<ToolUse> {
    (timeline.iter())
        .filter_map(|item| match item {
            RunTimelineItem::ToolUse { tool_use, .. } => Some(tool_use.clone()),
            _ => None,
        })
        .collect()
}

pub(crate) fn subruns(timeline: &[RunTimelineItem]) -> Vec<SubrunEntry> {
    (timeline.iter())
        .filter_map(|item| match item {
            RunTimelineItem::Subrun(entry) => Some(entry.clone()),
            _ => None,
        })
        .collect()
}

/// The Steering Inputs of the Run Timeline of `record`. A read with no Run Timeline has none.
pub(crate) fn steering_inputs(
    record: &storyos_application::AgentRunRecord,
) -> Vec<AgentRunSteeringInspect> {
    (record.timeline.iter().flatten())
        .filter_map(|item| match item {
            RunTimelineItem::SteeringInput(input) => Some(input.clone()),
            _ => None,
        })
        .collect()
}
