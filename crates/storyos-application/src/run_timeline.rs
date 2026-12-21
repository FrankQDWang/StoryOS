//! The Run Timeline: the Work Notes, the Tool Uses, the Subrun Requests, and the Steering Inputs of
//! a Run in time order. The store gives the stored items with their places, and this module gives
//! the order.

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
    /// The Work Note of one call (ADR 0144). It comes before the item of its call.
    WorkNote {
        tool_call_id: String,
        text: String,
    },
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

/// The Work Note of one stored call, with the place of the call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacedWorkNote {
    pub place: CallPlace,
    pub tool_call_id: String,
    pub text: String,
}

/// One Steering Input, with its stored input position.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlacedSteeringInput {
    pub input_position: u64,
    pub input: AgentRunSteeringInspect,
}

/// The place of an item in the Run Timeline. An input that a RunStep read comes before the calls
/// of that RunStep, the Work Note of a call comes before the item of the call, and an input that
/// no RunStep read comes after each item that has a RunStep.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Place {
    RunStep {
        decision_position: u64,
        call: Option<(u64, CallPart)>,
    },
    NotRead {
        input_position: u64,
    },
}

/// The part of a call in the Run Timeline.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum CallPart {
    WorkNote,
    Item,
}

impl CallPlace {
    fn part(self, part: CallPart) -> Place {
        Place::RunStep {
            decision_position: self.decision_position,
            call: Some((self.call_position, part)),
        }
    }
}

impl From<CallPlace> for Place {
    fn from(place: CallPlace) -> Self {
        place.part(CallPart::Item)
    }
}

/// The Run Timeline of `notes`, `tool_uses`, `subruns`, and `inputs`. The RunStep at the position
/// of a Steering Input read it when the input has an input snapshot.
pub fn run_timeline(
    notes: &[PlacedWorkNote],
    tool_uses: &[PlacedToolUse],
    subruns: &[PlacedSubrun],
    inputs: &[PlacedSteeringInput],
) -> Vec<RunTimelineItem> {
    let notes = notes.iter().map(|placed| {
        let item = RunTimelineItem::WorkNote {
            tool_call_id: placed.tool_call_id.clone(),
            text: placed.text.clone(),
        };
        (placed.place.part(CallPart::WorkNote), item)
    });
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
    let mut placed: Vec<(Place, RunTimelineItem)> = notes
        .chain(tool_uses)
        .chain(subruns)
        .chain(inputs)
        .collect();
    placed.sort_by_key(|(place, _)| *place);
    placed.into_iter().map(|(_, item)| item).collect()
}

#[cfg(test)]
#[path = "run_timeline_tests.rs"]
mod tests;
