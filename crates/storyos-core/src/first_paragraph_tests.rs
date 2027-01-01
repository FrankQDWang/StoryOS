use super::*;
use crate::FUNCTION_CALL_NATIVE_TYPE;

fn message(state: StreamItemState, text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: "msg".to_owned(),
        role: StreamItemRole::Assistant,
        state,
        text: Some(text.to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    }
}

fn call(name: &str, arguments: &str) -> NativeStreamItem {
    NativeStreamItem {
        role: StreamItemRole::Tool,
        text: None,
        call_id: Some("call".to_owned()),
        arguments: Some(arguments.to_owned()),
        native_type: Some(FUNCTION_CALL_NATIVE_TYPE.to_owned()),
        name: Some(name.to_owned()),
        ..message(StreamItemState::Provisional, "")
    }
}

#[test]
fn a_change_has_its_first_paragraph_at_a_line_end_or_at_the_end_of_its_text() {
    let cases = [
        (
            r#"{"changes":[{"block_id":"b","candidate_text":"Rain"#,
            false,
        ),
        (
            r#"{"changes":[{"block_id":"b","candidate_text":"Rain\n"#,
            true,
        ),
        // The line end comes before the first paragraph.
        (
            r#"{"changes":[{"block_id":"b","candidate_text":"\n\nRain"#,
            false,
        ),
        (
            r#"{"changes":[{"block_id":"b","candidate_text":"Rain""#,
            true,
        ),
        // The first change deletes its Block.
        (
            r#"{"changes":[{"block_id":"b","candidate_text":""},{"#,
            false,
        ),
        (r#"{"summary":"Rain\nfell.","changes":["#, false),
    ];
    for (arguments, change) in cases {
        let want = FirstParagraphs {
            change,
            message: false,
        };
        assert_eq!(
            FirstParagraphs::of(&[call("propose_edit", arguments)]),
            want,
            "{arguments}"
        );
        let other = FirstParagraphs::of(&[call("search_manuscript", arguments)]);
        assert_eq!(other, FirstParagraphs::default(), "{arguments}");
    }
}

#[test]
fn a_message_has_its_first_paragraph_at_a_line_end_at_its_end_or_at_the_next_item() {
    let open = message(StreamItemState::Provisional, "Rain");
    let cases = [
        (vec![open.clone()], false),
        (
            vec![message(StreamItemState::Provisional, "Rain\n\nfell")],
            true,
        ),
        (vec![message(StreamItemState::Complete, "Rain")], true),
        (vec![message(StreamItemState::Complete, " ")], false),
        // A call or an empty message before the message does not end it.
        (
            vec![call("read_chapter", r#"{"chapter":1}"#), open.clone()],
            false,
        ),
        (
            vec![message(StreamItemState::Complete, ""), open.clone()],
            false,
        ),
        (vec![open, call("finish", "{")], true),
    ];
    for (items, message) in cases {
        let want = FirstParagraphs {
            change: false,
            message,
        };
        assert_eq!(FirstParagraphs::of(&items), want, "{items:?}");
    }
}
