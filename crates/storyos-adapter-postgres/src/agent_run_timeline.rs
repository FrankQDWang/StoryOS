//! The Run Timeline of the Run read: the Tool Uses, the Subrun Requests, and the Steering Inputs
//! of a Run in time order. The order comes from the stored places of the calls and of the inputs.

use storyos_application::{
    AgentRunSteeringInspect, CreateAgentRunError, RunTimelineItem, SubrunEntry,
};
use storyos_core::TOOL_USE_REVISIONS;

use crate::agent_run_tool_uses::StoredCall;
use crate::create_agent_run::agent_run_parse_error;

/// One item of the Run Timeline and the place of its call: its RunStep and its position there.
pub(crate) struct PlacedCall {
    decision_position: u64,
    call_position: u64,
    item: RunTimelineItem,
}

/// The Tool Use of each call of `calls` that gives one, and each Subrun Request of `subruns`,
/// with the place of its call.
pub(crate) fn call_items(
    calls: &[StoredCall],
    subruns: &[(u64, u64, SubrunEntry)],
) -> Vec<PlacedCall> {
    let tool_uses = (calls.iter())
        .filter(|call| TOOL_USE_REVISIONS.contains(&call.tool_spec_revision.as_str()))
        .filter_map(|call| {
            let tool_use = storyos_core::tool_use(&call.manuscript_call())?;
            Some(PlacedCall {
                decision_position: call.decision_position,
                call_position: call.call_position,
                item: RunTimelineItem::ToolUse {
                    tool_call_id: call.tool_call_id.clone(),
                    tool_use,
                },
            })
        });
    let subruns = (subruns.iter()).map(|(decision_position, call_position, entry)| PlacedCall {
        decision_position: *decision_position,
        call_position: *call_position,
        item: RunTimelineItem::Subrun(entry.clone()),
    });
    tool_uses.chain(subruns).collect()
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

/// The Run Timeline of the items of `calls` and of the Steering Inputs `inputs`. A Steering Input
/// with no Operation Requirement at its position is an input that no RunStep read.
pub(crate) fn timeline(
    calls: Vec<PlacedCall>,
    inputs: &[AgentRunSteeringInspect],
) -> Result<Vec<RunTimelineItem>, CreateAgentRunError> {
    let mut placed = Vec::with_capacity(calls.len() + inputs.len());
    for input in inputs {
        let position = input
            .input_position
            .parse()
            .map_err(agent_run_parse_error)?;
        let place = match input.input_snapshot_id {
            Some(_) => Place::RunStep {
                decision_position: position,
                call: None,
            },
            None => Place::NotRead {
                input_position: position,
            },
        };
        placed.push((place, RunTimelineItem::SteeringInput(input.clone())));
    }
    for call in calls {
        let place = Place::RunStep {
            decision_position: call.decision_position,
            call: Some(call.call_position),
        };
        placed.push((place, call.item));
    }
    placed.sort_by_key(|(place, _)| *place);
    Ok(placed.into_iter().map(|(_, item)| item).collect())
}
