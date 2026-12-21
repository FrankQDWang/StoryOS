//! The Run Timeline: the Tool Uses, the Subrun Requests, and the Steering Inputs of a Run in time
//! order. The store gives the stored items with their places, and this module gives the order.

use storyos_core::ToolUse;

use crate::{AgentRunSteeringInspect, SubrunEntry};

/// One item of the Run Timeline.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RunTimelineItem {
    ToolUse {
        tool_call_id: String,
        tool_use: ToolUse,
    },
    SteeringInput(AgentRunSteeringInspect),
    Subrun(SubrunEntry),
}

/// The place of a call: its RunStep and its position in that RunStep.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CallPlace {
    pub decision_position: u64,
    pub call_position: u64,
}

/// The Tool Use of one stored call, with the place of the call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacedToolUse {
    pub place: CallPlace,
    pub tool_call_id: String,
    pub tool_use: ToolUse,
}

/// One Subrun Request, with the place of its `start_subrun` call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacedSubrun {
    pub place: CallPlace,
    pub entry: SubrunEntry,
}

/// One Steering Input, with its stored input position.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacedSteeringInput {
    pub input_position: u64,
    pub input: AgentRunSteeringInspect,
}

/// The place of an item in the Run Timeline. An input that a RunStep read comes before the calls
/// of that RunStep, and an input that no RunStep read comes after each item that has a RunStep.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Place {
    RunStep {
        decision_position: u64,
        call: Option<u64>,
    },
    NotRead {
        input_position: u64,
    },
}

impl From<CallPlace> for Place {
    fn from(place: CallPlace) -> Self {
        Self::RunStep {
            decision_position: place.decision_position,
            call: Some(place.call_position),
        }
    }
}

/// The Run Timeline of `tool_uses`, `subruns`, and `inputs`. The RunStep at the position of a
/// Steering Input read it when the input has an input snapshot.
pub fn run_timeline(
    tool_uses: &[PlacedToolUse],
    subruns: &[PlacedSubrun],
    inputs: &[PlacedSteeringInput],
) -> Vec<RunTimelineItem> {
    let tool_uses = tool_uses.iter().map(|placed| {
        let item = RunTimelineItem::ToolUse {
            tool_call_id: placed.tool_call_id.clone(),
            tool_use: placed.tool_use.clone(),
        };
        (Place::from(placed.place), item)
    });
    let subruns = (subruns.iter()).map(|placed| {
        (
            placed.place.into(),
            RunTimelineItem::Subrun(placed.entry.clone()),
        )
    });
    let inputs = inputs.iter().map(|placed| {
        let place = match placed.input.input_snapshot_id {
            Some(_) => Place::RunStep {
                decision_position: placed.input_position,
                call: None,
            },
            None => Place::NotRead {
                input_position: placed.input_position,
            },
        };
        (place, RunTimelineItem::SteeringInput(placed.input.clone()))
    });
    let mut placed: Vec<(Place, RunTimelineItem)> =
        tool_uses.chain(subruns).chain(inputs).collect();
    placed.sort_by_key(|(place, _)| *place);
    placed.into_iter().map(|(_, item)| item).collect()
}

#[cfg(test)]
#[path = "run_timeline_tests.rs"]
mod tests;
