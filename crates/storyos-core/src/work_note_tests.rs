use super::*;
use crate::StreamItemState;

fn item(role: StreamItemRole, text: Option<&str>, name: Option<&str>) -> NativeStreamItem {
    NativeStreamItem {
        role,
        item_id: "item_1".to_owned(),
        state: StreamItemState::Complete,
        text: text.map(str::to_owned),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: name.map(|_| FUNCTION_CALL_NATIVE_TYPE.to_owned()),
        name: name.map(str::to_owned),
    }
}

/// Issue 2752: the first call of the response decides. With `finish` first, the text is no Work Note.
/// With another call first, it is the Work Note, also when a `finish` call comes after it.
#[test]
fn the_first_call_decides_if_the_text_is_a_work_note() {
    let note = |text: &str, calls: &[&str]| {
        let mut items = vec![item(StreamItemRole::Assistant, Some(text), None)];
        items.extend((calls.iter()).map(|name| item(StreamItemRole::Tool, None, Some(name))));
        work_note(&items)
    };
    let text = "我先读第三章。";

    assert_eq!(
        [
            note(text, &["read_chapter"]),
            note(text, &["read_chapter", "finish"]),
            note(text, &["finish", "read_chapter"]),
            note(text, &["finish"]),
            note("先\0读。", &["read_chapter"]),
            note(" \n", &["read_chapter"]),
        ],
        [
            Some(text.to_owned()),
            Some(text.to_owned()),
            None,
            None,
            Some("先\u{fffd}读。".to_owned()),
            None,
        ]
    );
}
