use super::{DecisionShows, RunPreview};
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
    RunPreview::of_attempt(items, &[], &[], DecisionShows::Nothing)
}

fn preview(answer_text: Option<&str>, change_texts: Option<&[&str]>) -> Option<RunPreview> {
    Some(RunPreview {
        answer_text: answer_text.map(str::to_owned),
        change_texts: change_texts.map(|texts| texts.iter().map(|&text| text.to_owned()).collect()),
        work_notes: None,
    })
}

/// ADR 0109: the change texts of each `propose_edit` call, in call order. No reasoning summary, no
/// refusal, no arguments of another Tool, and no message text beside a function call (issue 2524).
#[test]
fn each_propose_edit_call_gives_its_change_texts_in_call_order() {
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
            r#"{"summary":"Shorter.","changes":[{"block_id":"b1","candidate_text":"Rain.\n\nSea.","explanation":"Why."},{"block_id":"b2","candidate_text":"\nWi"#,
        ),
    ];

    assert_eq!(
        of_items(&items),
        preview(None, Some(&["Old.", "Rain.\nSea.", "Wi"]))
    );
}

/// Issues 2527 and 2530: a `propose_edit` call that StoryOS resolved (it refused the call, or the
/// call settled and the results give its Proposal) gives no change text, and the text of each other
/// call stays at its place.
#[test]
fn a_resolved_propose_edit_call_gives_no_change_texts() {
    let first = call(
        "propose_edit",
        r#"{"summary":"Old.","changes":[{"block_id":"b0","candidate_text":"Old."}]}"#,
    );
    let second = NativeStreamItem {
        call_id: Some("call_second".to_owned()),
        ..call(
            "propose_edit",
            r#"{"summary":"New.","changes":[{"block_id":"b1","candidate_text":"New."}]}"#,
        )
    };
    let resolved = |items: &[NativeStreamItem], resolved: &[&str]| {
        let resolved: Vec<String> = resolved.iter().map(|&id| id.to_owned()).collect();
        RunPreview::of_attempt(items, &[], &resolved, DecisionShows::Nothing)
    };

    assert_eq!(
        [
            resolved(&[first.clone(), second.clone()], &[]),
            resolved(&[first.clone(), second.clone()], &["call_second"]),
            resolved(&[first.clone(), second.clone()], &["call_propose_edit"]),
            resolved(
                &[first.clone(), second],
                &["call_second", "call_propose_edit"]
            ),
            resolved(&[first], &["call_other"]),
        ],
        [
            preview(None, Some(&["Old.", "New."])),
            preview(None, Some(&["Old."])),
            preview(None, Some(&["New."])),
            None,
            preview(None, Some(&["Old."]))
        ]
    );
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

/// ADR 0144 and issue 2524 (finding 10): the started `note` of each function call is a Work Note,
/// in the order of the calls, also before the other arguments and beside an answer text. A note of
/// white space or null gives no Work Note.
#[test]
fn the_started_note_of_each_call_gives_a_work_note_in_call_order() {
    let note = |items: &[NativeStreamItem]| of_items(items).and_then(|preview| preview.work_notes);
    let notes = |texts: &[&str]| Some(texts.iter().map(|&text| text.to_owned()).collect());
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
            notes(&["先读第三"]),
            notes(&["先读第三章。"]),
            notes(&["先读第三章。", "再查灯塔"]),
            notes(&["先读第三章。"]),
            None,
            notes(&["先读"]),
        ]
    );
    assert_eq!(
        of_items(&[message("Rain"), read(r#"{"note":"先读"#)]),
        Some(RunPreview {
            work_notes: Some(vec!["先读".to_owned()]),
            ..preview(None, None).expect("a preview")
        })
    );
}

/// The Run Timeline gives the Work Note of a stored call, so the Run Preview gives none of it, also
/// when a call that is not stored has the same note. The other texts stay.
#[test]
fn a_stored_call_gives_no_work_note() {
    let read = call("read_chapter", r#"{"note":"先读第三章。","chapter":3}"#);
    let search = call("web_search", r#"{"note":"先读第三章。","query":"灯塔"}"#);
    let stored = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>();
    let note = |items: &[NativeStreamItem], ids: &[&str]| {
        RunPreview::of_attempt(items, &stored(ids), &[], DecisionShows::Nothing)
            .and_then(|preview| preview.work_notes)
            .map(|notes| notes.join("|"))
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
                &[],
                DecisionShows::Nothing
            ),
            RunPreview::of_attempt(
                &[call("finish", r#"{"answer":"Rain","#), read],
                &stored(&["call_read_chapter"]),
                &[],
                DecisionShows::Nothing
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

/// Issue 2524: the answer of the attempt is in the Run Preview until the Decision of the same Run
/// read is the `advisory` of the attempt. A `tool_request`, also of a `finish` call before the Run
/// settles, and a Decision of an earlier attempt do not give it. A Work Note of a call that is not
/// stored stays.
#[test]
fn a_text_that_the_decision_of_the_read_gives_is_not_in_the_run_preview() {
    let edit = call(
        "propose_edit",
        r#"{"note":"先改第一段。","changes":[{"block_id":"b1","candidate_text":"Rain."}]}"#,
    );
    let finish = call("finish", r#"{"answer":"Done."}"#);
    let both = [edit, finish];
    let stored = ["call_propose_edit".to_owned(), "call_finish".to_owned()];
    let of = |items: &[NativeStreamItem], shown| RunPreview::of_attempt(items, &stored, &[], shown);

    assert_eq!(
        [
            of(&[message("Rain")], DecisionShows::Answer),
            of(&[message("Rain")], DecisionShows::Nothing),
            of(&both, DecisionShows::Nothing),
            of(&both, DecisionShows::Answer),
            RunPreview::of_attempt(&both, &stored[1..], &[], DecisionShows::Answer),
        ],
        [
            None,
            preview(Some("Rain"), None),
            preview(Some("Done."), Some(&["Rain."])),
            preview(None, Some(&["Rain."])),
            Some(RunPreview {
                work_notes: Some(vec!["先改第一段。".to_owned()]),
                ..preview(None, Some(&["Rain."])).expect("a preview")
            }),
        ]
    );
}

/// Issue 2524, finding 10: two calls of one response give two notes in call order while neither is
/// stored, and the note of the first stays when the second starts. A stored call gives none.
#[test]
fn two_calls_of_one_response_give_two_notes_and_a_stored_call_gives_none() {
    let first = call("read_chapter", r#"{"note":"先读第三章。","chapter":3}"#);
    let second = |arguments| NativeStreamItem {
        call_id: Some("call_second".to_owned()),
        ..call("web_search", arguments)
    };
    let notes = |items: &[NativeStreamItem], stored: &[&str]| {
        let stored: Vec<String> = stored.iter().map(|id| (*id).to_owned()).collect();
        RunPreview::of_attempt(items, &stored, &[], DecisionShows::Nothing)
            .and_then(|preview| preview.work_notes)
    };

    assert_eq!(
        [
            notes(std::slice::from_ref(&first), &[]),
            notes(&[first.clone(), second(r#"{"note":"再查"#)], &[]),
            notes(
                &[first.clone(), second(r#"{"note":"再查灯塔。"}"#)],
                &["call_read_chapter"]
            ),
            notes(
                &[first, second(r#"{"note":"再查灯塔。"}"#)],
                &["call_read_chapter", "call_second"]
            ),
        ],
        [
            Some(vec!["先读第三章。".to_owned()]),
            Some(vec!["先读第三章。".to_owned(), "再查".to_owned()]),
            Some(vec!["再查灯塔。".to_owned()]),
            None,
        ]
    );
}
