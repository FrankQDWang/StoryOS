use serde_json::json;
use storyos_application::{DestinationRequest, ModelProviderAdapter};

use crate::AgentPlanResponses;
use crate::skill_wire_tests::first;
use crate::tests::CanaryResolver;

/// The declaration of the Work Note in each Tool of a Run of the author other than `finish`
/// (ADR 0144).
pub(crate) fn note() -> serde_json::Value {
    json!({
        "type": ["string", "null"],
        "description": "Write this argument first. At the first call of your work and at the \
                        first call of each new part of the work: one short sentence for the \
                        author, in the language of the author, that says what this part of the \
                        work does. At each other call: null."
    })
}

/// The committed body text of `request`.
async fn body_text(request: storyos_application::CreateRequest) -> String {
    let adapter = AgentPlanResponses {
        resolver: CanaryResolver::default(),
    };
    (adapter.prepare(&DestinationRequest::Create(request)).await)
        .ok()
        .unwrap()
        .projection
        .serialized_payload
        .unwrap()
}

/// ADR 0144: the body text of a request of a Run of the author has `note` as the first member of
/// the properties of each Tool other than `finish`, so that the model writes the Work Note first.
/// The other members keep the canonical order, and the request of a Subrun declares no note.
#[tokio::test]
async fn the_body_declares_the_work_note_first_only_in_a_request_of_a_run_of_the_author() {
    let author = first(
        storyos_core::AGENT_PLAN_MAPPING_REVISION,
        storyos_core::AGENT_PLAN_REGISTRATION.revision,
    );
    let text = body_text(author).await;
    let body: serde_json::Value = serde_json::from_str(&text).unwrap();
    let tools = body["tools"].as_array().unwrap();
    // The text of each Tool from its properties to the end of the body.
    let properties = |name: &str| -> &str {
        let start = text.find(&format!("\"name\":\"{name}\"")).unwrap();
        let part = &text[start..];
        &part[part.find("\"properties\":{").unwrap()..]
    };

    assert!(tools.len() > 2);
    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        let declared = &tool["parameters"]["properties"];
        match name {
            "finish" => assert_eq!(declared.get("note"), None),
            _ => {
                assert_eq!(declared["note"], note(), "{name}");
                assert_eq!(tool["parameters"]["required"][0], "note", "{name}");
                assert!(
                    properties(name).starts_with("\"properties\":{\"note\":{"),
                    "{name}"
                );
            }
        }
    }
    // The other members keep the canonical order.
    assert!(text.starts_with("{\"input\":"));

    let subrun = body_text(crate::subrun_wire::tests::subrun()).await;
    assert!(!subrun.contains("\"note\""));
}
