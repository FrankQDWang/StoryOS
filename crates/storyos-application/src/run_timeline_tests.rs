use storyos_core::{SubrunState, ToolUse, ToolUseState};

use super::*;

fn place(decision_position: u64, call_position: u64) -> CallPlace {
    CallPlace {
        decision_position,
        call_position,
    }
}

fn read(id: &str, decision_position: u64, call_position: u64) -> PlacedToolUse {
    PlacedToolUse {
        place: place(decision_position, call_position),
        tool_call_id: id.to_owned(),
        tool_use: ToolUse::ChapterRead {
            state: ToolUseState::Done,
            number: 1,
            read: None,
        },
    }
}

fn subrun(id: &str, decision_position: u64, call_position: u64) -> PlacedSubrun {
    PlacedSubrun {
        place: place(decision_position, call_position),
        entry: SubrunEntry {
            subrun_id: id.to_owned(),
            title: "Subrun".to_owned(),
            state: SubrunState::Completed,
        },
    }
}

fn input(id: &str, input_position: u64, read: bool) -> PlacedSteeringInput {
    PlacedSteeringInput {
        input_position,
        input: AgentRunSteeringInspect {
            steering_input_id: id.to_owned(),
            input_position: input_position.to_string(),
            author_message: "Keep the fog.".to_owned(),
            input_snapshot_id: read.then(|| format!("snapshot-{id}")),
            model_attempt_id: None,
        },
    }
}

/// The ID of each item, in the order of the Run Timeline.
fn ids(items: &[RunTimelineItem]) -> Vec<&str> {
    (items.iter())
        .map(|item| match item {
            RunTimelineItem::ToolUse { tool_call_id, .. } => tool_call_id.as_str(),
            RunTimelineItem::SteeringInput(input) => input.steering_input_id.as_str(),
            RunTimelineItem::Subrun(entry) => entry.subrun_id.as_str(),
        })
        .collect()
}

#[test]
fn two_calls_of_one_run_step_keep_the_order_of_their_call_positions() {
    let timeline = run_timeline(
        &[read("read-1", 0, 1), read("read-0", 1, 0)],
        &[subrun("subrun-0", 0, 0)],
        &[],
    );

    assert_eq!(ids(&timeline), ["subrun-0", "read-1", "read-0"]);
}

#[test]
fn inputs_that_no_run_step_read_come_last_in_the_order_of_their_positions() {
    let timeline = run_timeline(
        &[read("read", 0, 0)],
        &[],
        &[input("input-3", 3, false), input("input-2", 2, false)],
    );

    assert_eq!(ids(&timeline), ["read", "input-2", "input-3"]);
}

#[test]
fn an_input_comes_before_the_calls_of_the_run_step_that_read_it() {
    let timeline = run_timeline(
        &[read("read-0", 0, 0), read("read-1", 1, 0)],
        &[],
        &[input("input", 1, true)],
    );

    assert_eq!(ids(&timeline), ["read-0", "input", "read-1"]);
}

#[test]
fn an_input_that_a_run_step_with_no_tool_use_read_comes_after_the_earlier_calls() {
    let timeline = run_timeline(
        &[read("read", 0, 0)],
        &[],
        &[input("input", 1, true), input("later", 2, false)],
    );

    assert_eq!(ids(&timeline), ["read", "input", "later"]);
}
