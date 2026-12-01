use super::started_candidate_texts;

/// The arguments of one `propose_edit` call with two changes. The `summary` and each
/// `explanation` hold the characters `candidate_text`.
const TWO_CHANGES: &str = r#"{"summary":"Set \"candidate_text\":\"no\" here.","changes":[{"block_id":"b1","candidate_text":"Rain\n\"hit\" \\ the \u96e8 \ud83c\udf27 roof.","explanation":"The candidate_text is shorter."},{"block_id":"b2","candidate_text":"Wind.","explanation":"{\"candidate_text\":\"no\"}"}]}"#;

/// The decoded first and second candidate texts of `TWO_CHANGES`.
const FIRST: &str = "Rain\n\"hit\" \\ the \u{96e8} \u{1f327} roof.";
const SECOND: &str = "Wind.";

/// `TWO_CHANGES` up to the end of `marker`, which is the first such text in it.
fn up_to(marker: &str) -> &'static str {
    let end = TWO_CHANGES.find(marker).expect(marker) + marker.len();
    &TWO_CHANGES[..end]
}

#[test]
fn a_complete_text_gives_each_candidate_text_in_item_order() {
    assert_eq!(
        started_candidate_texts(TWO_CHANGES),
        vec![FIRST.to_owned(), SECOND.to_owned()]
    );
}

#[test]
fn each_stop_position_gives_the_decoded_text_up_to_the_last_complete_character() {
    let cases = [
        // In a key: the first value has not started.
        (up_to(r#""b1","candidate_te"#), vec![]),
        // Before a value: the key is complete, and the value has not started.
        (up_to(r#""candidate_text":"#), vec![]),
        // At the start of the value.
        (up_to(r#""candidate_text":""#), vec![String::new()]),
        // In an escape sequence.
        (up_to(r#""candidate_text":"Rain\"#), vec!["Rain".to_owned()]),
        // In a `\u` sequence.
        (
            up_to(r#"hit\" \\ the \u96"#),
            vec!["Rain\n\"hit\" \\ the ".to_owned()],
        ),
        // After the high half of a surrogate pair.
        (
            up_to(r"\ud83c"),
            vec!["Rain\n\"hit\" \\ the \u{96e8} ".to_owned()],
        ),
        // In the low half of a surrogate pair.
        (
            up_to(r"\ud83c\udf"),
            vec!["Rain\n\"hit\" \\ the \u{96e8} ".to_owned()],
        ),
        // After the complete pair.
        (
            up_to(r"\ud83c\udf27"),
            vec!["Rain\n\"hit\" \\ the \u{96e8} \u{1f327}".to_owned()],
        ),
        // In the second value, after the first change is complete.
        (
            up_to(r#""candidate_text":"Wi"#),
            vec![FIRST.to_owned(), "Wi".to_owned()],
        ),
    ];

    let read: Vec<_> = cases
        .iter()
        .map(|(text, _)| started_candidate_texts(text))
        .collect();

    assert_eq!(
        read,
        cases
            .iter()
            .map(|(_, texts)| texts.clone())
            .collect::<Vec<_>>()
    );
}

#[test]
fn candidate_text_in_the_summary_or_an_explanation_gives_no_entry() {
    let cases = [
        // The summary holds a key and a value in an escaped form.
        up_to(r#"no\" here.""#),
        // The text stops in the summary, after the characters `candidate_text`.
        up_to(r#"{"summary":"Set \"candidate_text\":\""#),
    ];

    assert_eq!(
        cases.map(started_candidate_texts),
        [Vec::<String>::new(), Vec::new()]
    );
}

#[test]
fn a_text_with_no_candidate_text_gives_no_entry() {
    let cases = [
        "",
        "{",
        r#"{"summary":"Shorter.","changes":[]}"#,
        r#"{"summary":"Shorter.","changes":[{"block_id":"b1","explanation":"Why."}]}"#,
        // A `candidate_text` key outside `changes`.
        r#"{"candidate_text":"Top.","changes":[{"block_id":"b1"}]}"#,
        // A `candidate_text` key in an object of a change.
        r#"{"changes":[{"block_id":"b1","nested":{"candidate_text":"Deep."}}]}"#,
        "not JSON",
    ];

    assert_eq!(
        cases.map(started_candidate_texts),
        cases.map(|_| Vec::<String>::new())
    );
}
