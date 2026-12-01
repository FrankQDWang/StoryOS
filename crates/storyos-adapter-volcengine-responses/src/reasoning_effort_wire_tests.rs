//! ADR 0110 section 1: each body form of a Run sends the Reasoning Effort of the Run, and the
//! probe body does not change.

use serde_json::json;
use storyos_application::{CreatePurpose, CreateRequest, RequestRoute, ToolProbeRequest};
use storyos_core::ReasoningEffort;

use crate::skill_wire_tests::{body, closing, first, summary};

fn with_effort(request: CreateRequest, effort: Option<ReasoningEffort>) -> CreateRequest {
    CreateRequest {
        route: RequestRoute {
            reasoning_effort: effort,
            ..request.route.clone()
        },
        ..request
    }
}

#[tokio::test]
async fn each_request_form_of_a_run_sends_the_effort_of_the_run_and_the_probe_sends_none() {
    let current = storyos_core::AGENT_PLAN_MAPPING_REVISION;
    let registration = storyos_core::AGENT_PLAN_REGISTRATION.revision;
    let forms = [
        ("decision", first(current, registration)),
        ("closing", closing(first(current, registration))),
        ("summary", summary(first(current, registration))),
        ("capture", crate::capture_wire::tests::conversation()),
        ("consolidation", crate::pass_wire::tests::full()),
        (
            "intent pass",
            crate::intent_wire::tests::intent_pass(&crate::intent_wire::tests::FILE, current),
        ),
        ("subrun", crate::subrun_wire::tests::subrun()),
        (
            "probe",
            CreateRequest {
                purpose: CreatePurpose::ToolQualification(ToolProbeRequest::FunctionCall),
                author_message: "StoryOS Tool probe".to_owned(),
                ..first(current, registration)
            },
        ),
    ];
    let mut sent = Vec::new();
    for (form, request) in forms {
        let mut low = body(with_effort(request.clone(), Some(ReasoningEffort::Low))).await;
        // A Run of before the record of the effort sends none.
        let none = body(with_effort(request, None)).await;
        let reasoning = low.as_object_mut().unwrap().remove("reasoning");
        // The field is the only difference of the two bodies.
        sent.push((form, reasoning, none.get("reasoning").cloned(), low == none));
    }

    let low = Some(json!({"effort": "low"}));
    assert_eq!(
        sent,
        [
            ("decision", low.clone(), None, true),
            ("closing", low.clone(), None, true),
            ("summary", low.clone(), None, true),
            ("capture", low.clone(), None, true),
            ("consolidation", low.clone(), None, true),
            ("intent pass", low.clone(), None, true),
            ("subrun", low, None, true),
            ("probe", None, None, true),
        ]
    );
}
