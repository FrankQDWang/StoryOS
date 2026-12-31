use super::*;
use crate::{FUNCTION_CALL_NATIVE_TYPE, StreamItemRole, StreamItemState};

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

/// Issue 2752: the text of a response with a call is its Work Note, also beside `finish`.
#[test]
fn the_text_beside_a_call_is_the_work_note() {
    let note = |text: &str, calls: &[&str]| {
        let mut items = vec![item(StreamItemRole::Assistant, Some(text), None)];
        items.extend((calls.iter()).map(|name| item(StreamItemRole::Tool, None, Some(name))));
        work_note(&items)
    };
    let text = "我先读第三章。";

    assert_eq!(
        [
            note(text, &["read_chapter"]),
            note(text, &["finish"]),
            note("先\0读。", &["read_chapter"]),
            note(" \n", &["read_chapter"]),
        ],
        [
            Some(text.to_owned()),
            Some(text.to_owned()),
            Some("先\u{fffd}读。".to_owned()),
            None,
        ]
    );
}

/// Issue 2752: only a Run of the author keeps a Work Note with its first stored call.
#[test]
fn only_a_run_of_the_author_stores_a_work_note() {
    let text = "我先读第三章。";
    let items = [
        item(StreamItemRole::Assistant, Some(text), None),
        item(StreamItemRole::Tool, None, Some("read_chapter")),
    ];
    let with_a_note: Vec<_> = (AgentRunKind::ALL.into_iter())
        .filter_map(|kind| Some((kind, stored_work_note(kind, &items)?)))
        .collect();

    assert_eq!(with_a_note, [(AgentRunKind::Author, text.to_owned())]);
}
