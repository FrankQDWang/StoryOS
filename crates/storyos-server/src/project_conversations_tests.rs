//! The wire form of one Run of the Conversation read (ADR 0115).

use serde_json::json;
use storyos_application::{
    AgentRunDecisionInspect, AgentRunShown, AgentRunSteeringInspect, ProjectConversationRunItem,
    RunTimelineItem, SubrunEntry,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{
    AgentRunStatus, PlanStep, PlanStepStatus, SkillUse, SubrunState, ToolUse, ToolUseState,
};

const RUN: &str = "018f0000-0000-7001-8000-000000000e01";
const DECISION: &str = "018f0000-0000-7001-8000-000000000e02";
const PROPOSAL: &str = "018f0000-0000-7001-8000-000000000e03";
const STEERING: &str = "018f0000-0000-7001-8000-000000000e04";
const CHAPTER: &str = "018f0000-0000-7001-8000-000000000e05";
const SUBRUN: &str = "018f0000-0000-7001-8000-000000000e06";
const CONVERSATION: &str = "018f0000-0000-7001-8000-000000000e07";
const TOOL_CALL: &str = "018f0000-0000-7001-8000-000000000e08";

/// A Run with a suggestion from its ToolCalls and each other kind of shown data gives each field
/// of the shown data with its value, and no context.
#[test]
fn a_run_with_each_kind_of_shown_data_gives_each_field_and_no_context() {
    let run = ProjectConversationRunItem {
        run_id: RUN.to_owned(),
        conversation_id: CONVERSATION.to_owned(),
        versions: Vec::new(),
        author_message: "Revise this passage.".to_owned(),
        chapter_id: CHAPTER.to_owned(),
        status: AgentRunStatus::Completed,
        created_at: "2026-12-07T09:30:00.000Z".to_owned(),
        shown: AgentRunShown {
            steering_inputs: vec![AgentRunSteeringInspect {
                steering_input_id: STEERING.to_owned(),
                input_position: "1".to_owned(),
                author_message: "Keep the voice.".to_owned(),
                input_snapshot_id: None,
                model_attempt_id: None,
            }],
            decision: AgentRunDecisionInspect::ProseChange {
                decision_id: DECISION.to_owned(),
                selected: true,
                text: "Kept the voice.".to_owned(),
                producer_input: "[]".to_owned(),
                locations: Some(Vec::new()),
                continuation_binding_id: None,
                opened_proposal_id: Some(PROPOSAL.to_owned()),
            },
            results: vec![
                AgentRunResultInspect::Proposal {
                    decision_id: DECISION.to_owned(),
                    proposal_id: PROPOSAL.to_owned(),
                    locations: Vec::new(),
                },
                AgentRunResultInspect::Answer {
                    decision_id: DECISION.to_owned(),
                    text: "Kept the voice.".to_owned(),
                },
            ],
            skill_uses: vec![
                SkillUse::AuthorSelected {
                    name: "dialogue-style-guide".to_owned(),
                },
                SkillUse::AgentSelected {
                    name: "plot-outline".to_owned(),
                    reason: "The scene needs an outline.".to_owned(),
                },
            ],
            tool_uses: vec![
                ToolUse::ChapterRead {
                    state: ToolUseState::Done,
                    number: 1,
                    read: Some((CHAPTER.to_owned(), "Chapter A".to_owned())),
                },
                ToolUse::KeywordSearch {
                    state: ToolUseState::Working,
                    query: "Lin".to_owned(),
                    matches: None,
                },
            ],
            plan: Some(vec![PlanStep {
                text: "Read the chapter.".to_owned(),
                status: PlanStepStatus::Completed,
            }]),
            subruns: Some(vec![SubrunEntry {
                subrun_id: SUBRUN.to_owned(),
                title: "Read Chapter A".to_owned(),
                state: SubrunState::Completed,
            }]),
            unknown_create_successor: None,
            ended_at: Some("2026-12-07T09:31:12.000Z".to_owned()),
            // The contract gives no Work Note before part 2 of #2505.
            timeline: vec![
                RunTimelineItem::WorkNote {
                    tool_call_id: TOOL_CALL.to_owned(),
                    text: "先读第一章。".to_owned(),
                },
                RunTimelineItem::ToolUse {
                    tool_call_id: TOOL_CALL.to_owned(),
                    tool_use: ToolUse::ChapterRead {
                        state: ToolUseState::Done,
                        number: 1,
                        read: Some((CHAPTER.to_owned(), "Chapter A".to_owned())),
                    },
                },
                RunTimelineItem::SteeringInput(AgentRunSteeringInspect {
                    steering_input_id: STEERING.to_owned(),
                    input_position: "1".to_owned(),
                    author_message: "Keep the voice.".to_owned(),
                    input_snapshot_id: None,
                    model_attempt_id: None,
                }),
                RunTimelineItem::Subrun(SubrunEntry {
                    subrun_id: SUBRUN.to_owned(),
                    title: "Read Chapter A".to_owned(),
                    state: SubrunState::Completed,
                }),
            ],
        },
    };

    assert_eq!(
        serde_json::to_value(super::conversation_run(run)).unwrap(),
        json!({
            "run_id": RUN, "conversation_id": CONVERSATION, "author_message": "Revise this passage.", "chapter_id": CHAPTER,
            "status": "completed", "created_at": "2026-12-07T09:30:00.000Z",
            "ended_at": "2026-12-07T09:31:12.000Z",
            "steering_inputs": [{"steering_input_id": STEERING, "author_message": "Keep the voice."}],
            "decision": {"kind": "prose_change", "decision_id": DECISION, "selected": true,
                         "text": "Kept the voice.", "producer_input": "[]", "locations": [],
                         "continuation": {"kind": "absent"}, "authoritative": false,
                         "opened_proposal": {"kind": "present", "proposal_id": PROPOSAL}},
            "results": [
                {"kind": "proposal", "decision_id": DECISION, "proposal_id": PROPOSAL, "locations": []},
                {"kind": "answer", "decision_id": DECISION, "text": "Kept the voice."}
            ],
            "skill_uses": [
                {"provenance": "author_selected", "name": "dialogue-style-guide"},
                {"provenance": "agent_selected", "name": "plot-outline",
                 "reason": "The scene needs an outline."}
            ],
            "tool_uses": [
                {"kind": "chapter_read", "state": "done", "number": 1, "chapter_id": CHAPTER,
                 "title": "Chapter A"},
                {"kind": "keyword_search", "state": "working", "query": "Lin"}
            ],
            "plan": [{"text": "Read the chapter.", "status": "completed"}],
            "subruns": [{"subrun_id": SUBRUN, "title": "Read Chapter A", "state": "completed"}],
            "timeline": [
                {"kind": "tool_use", "tool_call_id": TOOL_CALL,
                 "tool_use": {"kind": "chapter_read", "state": "done", "number": 1, "chapter_id": CHAPTER,
                              "title": "Chapter A"}},
                {"kind": "steering_input", "steering_input": {"steering_input_id": STEERING,
                 "input_position": "1", "author_message": "Keep the voice.", "input_snapshot_id": null,
                 "model_attempt_id": null}},
                {"kind": "subrun", "subrun": {"subrun_id": SUBRUN, "title": "Read Chapter A",
                 "state": "completed"}}
            ],
            "unknown_create_successor": {"kind": "absent"}
        })
    );
}
