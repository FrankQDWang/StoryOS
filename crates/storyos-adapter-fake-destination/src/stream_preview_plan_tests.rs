use storyos_core::{
    PROSE_CHANGE_TEXT, ProseChangeCandidate, RunPreview, StreamItemState, ToolOperation,
};

fn change(candidate_text: &str) -> ProseChangeCandidate {
    ProseChangeCandidate {
        chapter_id: String::new(),
        manuscript_block_id: "b1".to_owned(),
        base_authoritative_revision_id: String::new(),
        candidate_text: candidate_text.to_owned(),
        explanation: "Keep the voice.".to_owned(),
    }
}

/// The partial call that the fake commits first stops in the first half of the characters of
/// the last `candidate_text` of the arguments that the fake writes.
#[test]
fn the_partial_call_stops_in_the_first_half_of_the_last_candidate_text() {
    let arguments = crate::propose_edit_plan::arguments(
        &[change("First text."), change(PROSE_CHANGE_TEXT)],
        "Kept the voice.",
    );
    let call = crate::research_plan::function_call(ToolOperation::ProposeEdit, "", &arguments);

    let partial = super::partial_call(&call).unwrap();

    assert_eq!(
        (partial.state, RunPreview::of_items(&[partial])),
        (
            StreamItemState::Provisional,
            Some(RunPreview {
                answer_text: None,
                change_texts: Some(vec![
                    "First text.".to_owned(),
                    "Guard the narrator v".to_owned()
                ]),
            })
        )
    );
}
