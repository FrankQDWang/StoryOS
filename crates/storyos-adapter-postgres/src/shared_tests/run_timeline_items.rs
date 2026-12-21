//! The Tool Uses and the Subrun entries of a Run Timeline, in its order. The Run read gives each
//! one only there (#2512).

use storyos_application::{RunTimelineItem, SubrunEntry};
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
