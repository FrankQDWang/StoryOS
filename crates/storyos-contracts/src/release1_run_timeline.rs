//! The Run Timeline of the Run read: the work of a Run as one list in time order.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{AgentRunSteeringInspect, SubrunEntryInspect, ToolUseInspect};

/// One item of the Run Timeline. The `kind` tag names the item, so a later kind is one more variant.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum RunTimelineItemInspect {
    /// One Tool Use. `tool_call_id` is the ToolCall that the research source read of the Run also
    /// gives for each source of that call.
    ToolUse {
        tool_call_id: String,
        tool_use: ToolUseInspect,
    },
    /// One Steering Input of the Run.
    SteeringInput {
        steering_input: AgentRunSteeringInspect,
    },
    /// One Subrun Request of the Run.
    Subrun { subrun: SubrunEntryInspect },
    /// The Work Note of one call (ADR 0144). It comes before the item of its call, and a call with
    /// no Tool Use, for example a failed call, can have one.
    WorkNote { tool_call_id: String, text: String },
}
