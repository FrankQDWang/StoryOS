//! The Run Timeline of the Run read: the work of a Run as one list in time order.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{AgentRunSteeringInspect, SubrunEntryInspect, ToolUseInspect};

/// One item of the Run Timeline. The `kind` tag names the item, so a later kind is one more variant.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum RunTimelineItemInspect {
    /// One Tool Use. `tool_call_id` is its ToolCall.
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
    /// The Work Note of one call (ADR 0172). It comes before the item of its call, and a call with
    /// no Tool Use, for example a failed call, can have one.
    WorkNote { tool_call_id: String, text: String },
    /// The Kept Text of one Model Attempt (ADR 0176): a text for the author that is not the final
    /// answer, because a steering input, a cancellation, or an error came.
    KeptText {
        model_attempt_id: String,
        text: String,
    },
}
