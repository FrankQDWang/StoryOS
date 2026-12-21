use super::RunPreview;
use crate::{FUNCTION_CALL_NATIVE_TYPE, NativeStreamItem, StreamItemRole, StreamItemState};

fn message(text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: "msg".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Provisional,
        text: Some(text.to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    }
}

fn reasoning(summary: &str) -> NativeStreamItem {
    NativeStreamItem {
        text: None,
        summary: Some(summary.to_owned()),
        ..message("")
    }
}

fn refusal(text: &str) -> NativeStreamItem {
    NativeStreamItem {
        text: None,
        refusal: Some(text.to_owned()),
        ..message("")
    }
}

/// A Tool item of `native_type` named `name` with `arguments`.
fn native(native_type: &str, name: &str, arguments: &str) -> NativeStreamItem {
    NativeStreamItem {
        role: StreamItemRole::Tool,
        text: None,
        call_id: Some(format!("call_{name}")),
        arguments: Some(arguments.to_owned()),
        native_type: Some(native_type.to_owned()),
        name: Some(name.to_owned()),
        ..message("")
    }
}

fn call(name: &str, arguments: &str) -> NativeStreamItem {
    native(FUNCTION_CALL_NATIVE_TYPE, name, arguments)
}

/// The Run Preview of the items of an attempt with no stored call and no stored Decision.
fn of_items(items: &[NativeStreamItem]) -> Option<RunPreview> {
    RunPreview::of_attempt(items, &[], false)
}

fn preview(answer_text: Option<&str>, change_texts: Option<&[&str]>) -> Option<RunPreview> {
    Some(RunPreview {
        answer_text: answer_text.map(str::to_owned),
        change_texts: change_texts.map(|texts| texts.iter().map(|&text| text.to_owned()).collect()),
        work_note: None,
    })
}

/// ADR 0109: the change texts of the newest `propose_edit` call. No reasoning summary, no
/// refusal, no arguments of another Tool, and no message text beside a function call (issue 2524).
#[test]
fn the_newest_propose_edit_call_gives_the_change_texts() {
    let items = [
        reasoning("I read the request."),
        message("I revise"),
        call("web_search", r#"{"query":"\"candidate_text\":\"Sea\""}"#),
        call(
            "propose_edit",
            r#"{"summary":"Old.","changes":[{"block_id":"b0","candidate_text":"Old."}]}"#,
        ),
        refusal("I refuse."),
        message("the passage."),
        call(
            "propose_edit",
            r#"{"summary":"Shorter.","changes":[{"block_id":"b1","candidate_text":"Rain.","explanation":"Why."},{"block_id":"b2","candidate_text":"Wi"#,
        ),
    ];

    assert_eq!(of_items(&items), preview(None, Some(&["Rain.", "Wi"])));
}

/// A change that started with no character yet keeps its place beside an answer text.
#[test]
fn a_started_empty_change_stays_beside_an_answer_text() {
    let items = [
        call("finish", r#"{"answer":"I revise the passage.","#),
        call(
            "propose_edit",
            r#"{"summary":"Shorter.","changes":[{"block_id":"b1","candidate_text": ""#,
        ),
    ];

    assert_eq!(
        of_items(&items),
        preview(Some("I revise the passage."), Some(&[""]))
    );
}

/// A native item named `propose_edit` that is not a function call gives no change text.
#[test]
fn only_a_function_call_named_propose_edit_gives_change_texts() {
    let items = [
        call(
            "propose_edit",
            r#"{"changes":[{"block_id":"b1","candidate_text":"Rain."}]}"#,
        ),
        native(
            "custom_tool_call",
            "propose_edit",
            r#"{"changes":[{"block_id":"b1","candidate_text":"Other."}]}"#,
        ),
    ];

    assert_eq!(of_items(&items), preview(None, Some(&["Rain."])));
}

/// ADR 0111: the started `answer` of the first `finish` call is the answer text, as only that
/// call can give the final answer of the Run, and the message text beside it gives none (issue
/// 2524). The preview decodes it up to the last complete character, so it shows no JSON syntax
/// and no escape sequence.
#[test]
fn the_started_answer_of_the_first_finish_call_is_the_answer_text() {
    let items = [
        message("I checked the Chapter."),
        call(
            "finish",
            r#"{"answer":"Line one.\n\"Run,\" she said. \u4e2d\u"#,
        ),
        call("finish", r#"{"answer":"Another answer."}"#),
    ];
    let cut_in_escape = [call("finish", r#"{"answer":"Rain\"#)];

    assert_eq!(
        [of_items(&items), of_items(&cut_in_escape),],
        [
            preview(Some("Line one.\n\"Run,\" she said. 中"), None),
            preview(Some("Rain"), None),
        ]
    );
}

/// ADR 0144: the started `note` of the newest function call is the Work Note, also before the
/// other arguments and beside an answer text. A note of white space or null gives no Work Note.
#[test]
fn the_started_note_of_the_newest_call_gives_the_work_note() {
    let note = |items: &[NativeStreamItem]| of_items(items).and_then(|preview| preview.work_note);
    let read = |arguments| call("read_chapter", arguments);

    assert_eq!(
        [
            note(&[read(r#"{"note":"先读第三"#)]),
            note(&[read(r#"{"note":"先读第三章。","chapter":3}"#)]),
            note(&[
                read(r#"{"note":"先读第三章。","chapter":3}"#),
                call("web_search", r#"{"note":"再查灯塔","query":"#),
            ]),
            note(&[
                read(r#"{"note":"先读第三章。","chapter":3}"#),
                call("web_search", r#"{"note":null,"query":"灯塔"}"#),
            ]),
            note(&[read(r#"{"note":" ","chapter":3}"#)]),
            note(&[message("Rain"), read(r#"{"note":"先读"#)]),
        ],
        [
            Some("先读第三".to_owned()),
            Some("先读第三章。".to_owned()),
            Some("再查灯塔".to_owned()),
            None,
            None,
            Some("先读".to_owned()),
        ]
    );
    assert_eq!(
        of_items(&[message("Rain"), read(r#"{"note":"先读"#)]),
        Some(RunPreview {
            work_note: Some("先读".to_owned()),
            ..preview(None, None).expect("a preview")
        })
    );
}

/// When the newest function call is stored, the Run Timeline gives its Work Note, and the Run
/// Preview gives none, also when an earlier call has the same note. The other texts stay.
#[test]
fn a_stored_newest_call_gives_no_work_note() {
    let read = call("read_chapter", r#"{"note":"先读第三章。","chapter":3}"#);
    let search = call("web_search", r#"{"note":"先读第三章。","query":"灯塔"}"#);
    let stored = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>();
    let note = |items: &[NativeStreamItem], ids: &[&str]| {
        RunPreview::of_attempt(items, &stored(ids), false).and_then(|preview| preview.work_note)
    };

    assert_eq!(
        [
            note(&[read.clone(), search.clone()], &["call_read_chapter"]),
            note(
                &[read.clone(), search.clone()],
                &["call_read_chapter", "call_web_search"]
            ),
            note(std::slice::from_ref(&read), &["call_web_search"]),
        ],
        [
            Some("先读第三章。".to_owned()),
            None,
            Some("先读第三章。".to_owned())
        ]
    );
    assert_eq!(
        [
            RunPreview::of_attempt(
                std::slice::from_ref(&read),
                &stored(&["call_read_chapter"]),
                false
            ),
            RunPreview::of_attempt(
                &[call("finish", r#"{"answer":"Rain","#), read],
                &stored(&["call_read_chapter"]),
                false
            ),
        ],
        [None, preview(Some("Rain"), None)]
    );
}

/// A Run Preview needs one text that is not empty.
#[test]
fn items_with_no_text_give_no_preview() {
    let cases = [
        Vec::new(),
        vec![reasoning("I read the request."), refusal("I refuse.")],
        vec![message("")],
        vec![call("web_search", r#"{"query":"Sea"}"#)],
        vec![call(
            "propose_edit",
            r#"{"summary":"Shorter.","changes":[{"block_id":"b1","candidate_text":""#,
        )],
        vec![call("finish", r#"{"answer":"#)],
        vec![call("finish", r#"{"answer":""#)],
    ];

    assert_eq!(
        cases.map(|items| of_items(&items)),
        [None, None, None, None, None, None, None]
    );
}

/// Issue 2524, finding 5: the message text is the answer text only while the response has no
/// function call item. From the first function call item, the answer text is only the `answer`
/// of `finish`.
#[test]
fn a_message_text_is_the_answer_text_only_while_no_function_call_started() {
    let text = || message("雾港在海湾最北端。");
    let cases = [
        vec![text()],
        vec![text(), call("read_chapter", r#"{"chap"#)],
        vec![text(), call("finish", r#"{"answer":"雾"#)],
    ];

    assert_eq!(
        cases.map(|items| of_items(&items)),
        [
            preview(Some("雾港在海湾最北端。"), None),
            None,
            preview(Some("雾"), None)
        ]
    );
}

/// Issue 2524, finding 1: when the Decision of the attempt is stored, the result of the Decision
/// shows its answer and its Proposals, so the Run Preview gives no answer text and no change
/// texts. A Work Note of a call that is not stored stays.
#[test]
fn a_stored_decision_gives_no_answer_text_and_no_change_texts() {
    let edit = call(
        "propose_edit",
        r#"{"note":"先改第一段。","changes":[{"block_id":"b1","candidate_text":"Rain."}]}"#,
    );
    let finish = call("finish", r#"{"answer":"Done."}"#);
    let all = ["call_propose_edit".to_owned(), "call_finish".to_owned()];

    assert_eq!(
        [
            RunPreview::of_attempt(&[message("Rain")], &[], true),
            RunPreview::of_attempt(&[edit.clone(), finish.clone()], &all, true),
            RunPreview::of_attempt(&[finish.clone(), edit.clone()], &all[1..], true),
            RunPreview::of_attempt(&[finish, edit], &all[1..], false),
        ],
        [
            None,
            None,
            Some(RunPreview {
                work_note: Some("先改第一段。".to_owned()),
                ..preview(None, None).expect("a preview")
            }),
            Some(RunPreview {
                work_note: Some("先改第一段。".to_owned()),
                ..preview(Some("Done."), Some(&["Rain."])).expect("a preview")
            }),
        ]
    );
}
