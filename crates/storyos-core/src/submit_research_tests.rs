use serde_json::json;

use super::*;

#[test]
fn the_intake_takes_a_summary_and_claims_and_refuses_a_text_that_the_store_cannot_keep() {
    let claim = |text: &str| json!({"text": text, "citations": ["s1", "g1"]});
    let cases = [
        (
            json!({"summary": "The tides.", "claims": [claim("Two high waters.")]}),
            Ok(ToolIntake::SubmitResearch {
                summary: "The tides.".to_owned(),
                claims: vec![ClaimCandidate {
                    text: "Two high waters.".to_owned(),
                    citations: vec!["s1".to_owned(), "g1".to_owned()],
                }],
            }),
        ),
        (
            json!({"summary": "The tides.", "claims": [{"text": "One.", "citations": [7]}]}),
            Err(IntakeRefusal::Malformed),
        ),
        (
            json!({"summary": "The\u{0}tides.", "claims": [claim("One.")]}),
            Err(IntakeRefusal::UnstorableText),
        ),
        (
            json!({"summary": "The tides.", "claims": [claim("O\u{0}ne.")]}),
            Err(IntakeRefusal::UnstorableText),
        ),
        (
            json!({"summary": "The tides.", "claims": [{"text": "One.", "citations": ["s\u{0}1"]}]}),
            Err(IntakeRefusal::UnstorableText),
        ),
    ];
    for (arguments, expected) in cases {
        assert_eq!(
            SUBMIT_RESEARCH_TOOL_SPEC.intake(&arguments),
            expected,
            "{arguments}"
        );
    }
}

/// The declaration that the model gets tells the kind and the date of a source, and what an excerpt or
/// an introduction proves.
#[test]
fn the_declaration_tells_the_kind_of_a_source_and_what_its_text_proves() {
    let facts = crate::shared_tests::exposure_facts(crate::AGENT_PLAN_REGISTRATION.revision);
    let tools = crate::ToolExposure::compute(&facts).tools;
    let declaration = (tools.iter())
        .map(crate::ExposedTool::declaration)
        .find(|declaration| declaration.name == "submit_research")
        .unwrap();
    assert!(declaration.description.contains(
        " Each source has its kind and its date. A search_result is an excerpt from a search, and a \
         page is an opened page. A claim says only what the text of its source says: an excerpt, or \
         an introduction of a Chapter that the page does not show, is no read of that Chapter. "
    ));
}
