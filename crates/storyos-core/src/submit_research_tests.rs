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

/// The refusal names each citation with no source, so the model can correct these and keep the others. A
/// result that cannot hold all of them gives the count of the others.
#[test]
fn the_refusal_names_the_citations_that_are_in_no_tag() {
    let source = crate::CitableSource {
        id: "source-1".to_owned(),
        cited: crate::CitedSource::Snapshot(crate::SourceKind::Page),
        locator: "https://example.org/".to_owned(),
        title: None,
        published: None,
        owner_user_id: "user-1".to_owned(),
        project_id: "project-1".to_owned(),
        run_id: "run-1".to_owned(),
    };
    let citable = crate::CitableSources {
        owner_user_id: source.owner_user_id.clone(),
        project_id: source.project_id.clone(),
        run_id: source.run_id.clone(),
        sources: vec![source],
    };
    let uuid = |number: usize| format!("018f0000-0000-7001-8000-{number:012}");
    let long = "x".repeat(SUBMIT_RESEARCH_TOOL_SPEC.result_text_max_bytes);
    let many: Vec<String> = (1..=30).map(uuid).collect();
    let named: Vec<String> = (1..=20)
        .map(|number| format!("{:?}", uuid(number)))
        .collect();
    let cases = [
        (
            vec![vec!["source-1", "b"], vec!["a", "b", "source-1"]],
            r#""b", "a""#.to_owned(),
        ),
        (
            vec![many.iter().map(String::as_str).collect()],
            format!("{}, 10 not shown here", named.join(", ")),
        ),
        (vec![vec![&long]], "1 not shown here".to_owned()),
    ];
    for (claims, citations) in cases {
        let claims: Vec<ClaimCandidate> = (claims.iter())
            .map(|ids| ClaimCandidate {
                text: "High water was at 10.42.".to_owned(),
                citations: ids.iter().map(|id| (*id).to_owned()).collect(),
            })
            .collect();
        let result = crate::validate_research_synthesis("The tides.", &claims, &citable)
            .map_err(|refusal| SubmitResearchRefusal::Synthesis(refusal).result());
        let text = result.unwrap_err().text;
        assert_eq!(
            text,
            format!(
                "The Host refused this call because a citation is not the id of a source or a gap in a \
                 tool_sources tag of this Run, so StoryOS recorded no research result. Citations in no \
                 tag: {citations}."
            )
        );
        assert!(text.len() <= SUBMIT_RESEARCH_TOOL_SPEC.result_text_max_bytes);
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
