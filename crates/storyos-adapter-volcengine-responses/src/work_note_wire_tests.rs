use storyos_application::{DestinationRequest, ModelProviderAdapter};

use crate::AgentPlanResponses;
use crate::skill_wire_tests::first;
use crate::tests::CanaryResolver;

/// The declaration of the Work Note of the Tools of a Run of the author. Core owns its text and
/// the rule of the Tools that declare it (ADR 0144).
pub(crate) fn note() -> serde_json::Value {
    let request = first(
        storyos_core::AGENT_PLAN_MAPPING_REVISION,
        storyos_core::AGENT_PLAN_REGISTRATION.revision,
    );
    let declarations = request.tool_exposure.declarations();
    declarations[0].parameters["properties"]["note"].clone()
}

/// ADR 0144: the body text of a request of a Run of the author has `note` as the first member of
/// the properties of each Tool that declares it, so that the model writes the Work Note first.
/// The other members keep the canonical order.
#[tokio::test]
async fn the_body_text_puts_the_work_note_first_in_the_properties_of_each_tool() {
    let adapter = AgentPlanResponses {
        resolver: CanaryResolver::default(),
    };
    let request = first(
        storyos_core::AGENT_PLAN_MAPPING_REVISION,
        storyos_core::AGENT_PLAN_REGISTRATION.revision,
    );
    let text = (adapter.prepare(&DestinationRequest::Create(request)).await)
        .ok()
        .unwrap()
        .projection
        .serialized_payload
        .unwrap();
    let body: serde_json::Value = serde_json::from_str(&text).unwrap();
    // The text of the properties of the Tool `name`.
    let properties = |name: &str| -> &str {
        let start = text.find(&format!("\"name\":\"{name}\"")).unwrap();
        let part = &text[start..];
        &part[part.find("\"properties\":{").unwrap()..]
    };
    let declaring: Vec<&str> = (body["tools"].as_array().unwrap().iter())
        .filter(|tool| tool["parameters"]["properties"].get("note").is_some())
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();

    assert!(declaring.len() > 2);
    for name in declaring {
        assert!(
            properties(name).starts_with("\"properties\":{\"note\":{"),
            "{name}"
        );
    }
    assert!(text.starts_with("{\"input\":"));
}
