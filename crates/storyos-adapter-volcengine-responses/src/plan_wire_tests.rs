use serde_json::json;
use storyos_application::CreateRequest;
use storyos_core::ToolChoice;

use crate::skill_wire_tests::{body, closing, first, summary};
use crate::wire::UPDATE_PLAN_INSTRUCTION;

/// The Tools that the body declares by name, and the count of the paragraph of `update_plan` in
/// its Host instructions.
fn plan_facts(body: &serde_json::Value) -> (Vec<String>, usize) {
    let names = (body["tools"].as_array().into_iter().flatten())
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect();
    let paragraphs = (body["instructions"].as_str().unwrap()).matches(UPDATE_PLAN_INSTRUCTION);
    (names, paragraphs.count())
}

/// ADR 0103: a decision request and a closing request of a Run of the author declare
/// `update_plan` before `finish`, with the exact description and a strict schema, and have the
/// paragraph of `update_plan` one time. The request of a capture, of a consolidation pass, of an
/// intent pass, and a summary request have no such Tool and no such paragraph.
#[tokio::test]
async fn only_a_request_of_a_run_of_the_author_declares_update_plan_with_its_paragraph() {
    let decision = CreateRequest {
        tool_choice: ToolChoice::Required,
        ..first(
            storyos_core::AGENT_PLAN_MAPPING_REVISION,
            storyos_core::AGENT_PLAN_REGISTRATION.revision,
        )
    };
    let declared = body(decision.clone()).await;
    let names = plan_facts(&declared).0;
    let without_plan = |(names, paragraphs): (Vec<String>, usize)| {
        (names.iter().any(|name| name == "update_plan"), paragraphs)
    };

    assert_eq!(
        (
            &names[names.len() - 4..],
            &declared["tools"][names.len() - 4],
            plan_facts(&declared).1,
            plan_facts(&body(closing(decision.clone())).await).1,
        ),
        (
            &[
                "update_plan".to_owned(),
                "start_subrun".to_owned(),
                "propose_replacement".to_owned(),
                "finish".to_owned()
            ][..],
            &json!({
                "type": "function",
                "name": "update_plan",
                "description": "Record the plan of this work as a short list of steps, or \
                                replace the list that you recorded before. The author sees the \
                                newest list beside your work.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "steps": {
                            "type": "array",
                            "description": "The complete list of 1 to 12 steps, in their order.",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "text": {
                                        "type": "string",
                                        "description": "The step in at most 100 characters on \
                                                        one line."
                                    },
                                    "status": {
                                        "type": "string",
                                        "enum": ["pending", "in_progress", "completed"]
                                    }
                                },
                                "required": ["text", "status"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["steps"],
                    "additionalProperties": false
                },
                "strict": true
            }),
            1,
            1,
        )
    );
    assert_eq!(
        [
            without_plan(plan_facts(
                &body(crate::capture_wire::tests::conversation()).await
            )),
            without_plan(plan_facts(&body(crate::pass_wire::tests::full()).await)),
            without_plan(plan_facts(
                &body(crate::intent_wire::tests::intent_pass(
                    &crate::intent_wire::tests::FILE,
                    storyos_core::AGENT_PLAN_MAPPING_REVISION,
                ))
                .await
            )),
            without_plan(plan_facts(&body(summary(decision)).await)),
        ],
        [(false, 0); 4]
    );
}

/// ADR 0103 and the ticket #436: a decision request and a closing request of a Run of the
/// author declare `start_subrun` after `update_plan` and before `finish`, with the exact
/// description and a strict schema, and have the paragraph of `start_subrun` only one time,
/// directly after the paragraph of `update_plan`. The request of a background Run, a summary
/// request, and a request of a Subrun have no such Tool and no such paragraph.
#[tokio::test]
async fn only_a_request_of_a_run_of_the_author_declares_start_subrun_with_its_paragraph() {
    let decision = CreateRequest {
        tool_choice: ToolChoice::Required,
        ..first(
            storyos_core::AGENT_PLAN_MAPPING_REVISION,
            storyos_core::AGENT_PLAN_REGISTRATION.revision,
        )
    };
    let paragraph = crate::wire::START_SUBRUN_INSTRUCTION;
    let facts = |body: serde_json::Value| {
        let names = plan_facts(&body).0;
        let instructions = body["instructions"].as_str().unwrap().to_owned();
        (
            names.iter().any(|name| name == "start_subrun"),
            instructions.matches(paragraph).count(),
        )
    };
    let declared = body(decision.clone()).await;
    let names = plan_facts(&declared).0;
    let instructions = declared["instructions"].as_str().unwrap();

    assert_eq!(
        (
            &names[names.len() - 3],
            &declared["tools"][names.len() - 3],
            paragraph,
            instructions
                .matches(&format!("{UPDATE_PLAN_INSTRUCTION}\n\n{paragraph}"))
                .count(),
            instructions.matches(paragraph).count(),
            facts(body(closing(decision.clone())).await).1,
        ),
        (
            &"start_subrun".to_owned(),
            &json!({
                "type": "function",
                "name": "start_subrun",
                "description": "Give one reading task to a Subrun and wait for its final answer. \
                                The Subrun has a new context: it sees only the brief, and not \
                                this conversation. It can read the manuscript text that you can \
                                read, and the memory, and it can change nothing. One author \
                                request can start at most 4 Subruns.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "title": {
                            "type": "string",
                            "description": "A short title of the task on one line, at most 40 \
                                            characters."
                        },
                        "brief": {
                            "type": "string",
                            "description": "The complete task, at most 4000 characters."
                        },
                        "whole_book": {
                            "type": "boolean",
                            "description": "True only when the author request itself asks about \
                                            the whole manuscript or about text after the place \
                                            where the author works. The Subrun then reads the \
                                            whole manuscript, and you do not get an answer that \
                                            can tell later text. Else false."
                        }
                    },
                    "required": ["title", "brief", "whole_book"],
                    "additionalProperties": false
                },
                "strict": true
            }),
            "You can give one reading task to a Subrun with start_subrun. A Subrun is a helper \
             with a new context: it sees only the brief that you write, and not this \
             conversation. It can read the manuscript text that you can read, and the memory, and it \
             can change nothing. Use it when a question needs the reading of several Chapters and you need only the \
             answer, so that the Chapter texts do not fill your context. Write a brief that is \
             complete by itself: the question, the Chapters to read, and the form of the answer. \
             You get the final answer of the Subrun as the result of the call. When the work is \
             small, do it yourself.",
            1,
            1,
            1,
        )
    );
    assert_eq!(
        [
            facts(body(crate::capture_wire::tests::conversation()).await),
            facts(body(crate::pass_wire::tests::full()).await),
            facts(
                body(crate::intent_wire::tests::intent_pass(
                    &crate::intent_wire::tests::FILE,
                    storyos_core::AGENT_PLAN_MAPPING_REVISION,
                ))
                .await
            ),
            facts(body(summary(decision)).await),
            facts(body(crate::subrun_wire::tests::subrun()).await),
        ],
        [(false, 0); 5]
    );
}
