use super::{AttemptDecision, RunPreview};
use crate::{
    FUNCTION_CALL_NATIVE_TYPE, NativeStreamItem, RunStepLimit, StreamItemRole, StreamItemState,
};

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

/// The Run Preview of the items of an attempt before the last RunStep, with no stored call and no
/// stored Decision.
fn of_items(items: &[NativeStreamItem]) -> Option<RunPreview> {
    RunPreview::of_attempt(items, RunStepLimit::Open, &[], &[], AttemptDecision::Absent)
}

fn preview(answer_text: Option<&str>, change_texts: Option<&[&str]>) -> Option<RunPreview> {
    Some(RunPreview {
        answer_text: answer_text.map(str::to_owned),
        change_texts: change_texts.map(|texts| texts.iter().map(|&text| text.to_owned()).collect()),
        work_notes: None,
    })
}

/// `preview` with the Work Note `note`.
fn with_note(note: &str, preview: Option<RunPreview>) -> Option<RunPreview> {
    Some(RunPreview {
        work_notes: Some(vec![note.to_owned()]),
        ..preview.expect("a preview")
    })
}

/// ADR 0109: the change texts of each `propose_edit` call, in call order. No reasoning summary, no
/// refusal, and no arguments of another Tool. The message text is the Work Note (ADR 0172).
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
        with_note(
            "I revise\n\nthe passage.",
            preview(None, Some(&["Old.", "Rain.\nSea.", "Wi"]))
        )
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
        RunPreview::of_attempt(
            items,
            RunStepLimit::Open,
            &[],
            &resolved,
            AttemptDecision::Absent,
        )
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

/// ADR 0172: the message text of a response is its Work Note from its first letter, and it stays the
/// same text when a call starts and when a second call starts. With `finish` as the first call, only
/// the answer shows. A response with no text has no note.
#[test]
fn the_message_text_is_the_work_note_until_a_finish_call_starts() {
    let read = |arguments| call("read_chapter", arguments);
    let text = || message("我先读第三章。");
    let note = |items: &[NativeStreamItem]| of_items(items);

    assert_eq!(
        [
            note(&[message("我先")]),
            note(&[text()]),
            note(&[text(), read(r#"{"chap"#)]),
            note(&[text(), read(r#"{"chapter":3}"#), call("web_search", "")]),
            note(&[
                text(),
                read(r#"{"chapter":3}"#),
                call("finish", r#"{"answer":"雾"#)
            ]),
            note(&[text(), call("finish", "")]),
            note(&[text(), call("finish", r#"{"answer":"雾"#)]),
            note(&[
                text(),
                call("finish", r#"{"answer":"雾"#),
                read(r#"{"chapter":3}"#)
            ]),
            note(&[read(r#"{"chapter":3}"#)]),
            note(&[message(" \n"), read(r#"{"chapter":3}"#)]),
        ],
        [
            with_note("我先", preview(None, None)),
            with_note("我先读第三章。", preview(None, None)),
            with_note("我先读第三章。", preview(None, None)),
            with_note("我先读第三章。", preview(None, None)),
            with_note("我先读第三章。", preview(Some("雾"), None)),
            None,
            preview(Some("雾"), None),
            preview(Some("雾"), None),
            None,
            None,
        ]
    );
}

/// ADR 0172: the request of the last RunStep permits no call, so its message text is the answer from
/// its first letter, also when the model starts a call.
#[test]
fn the_message_text_of_the_last_run_step_is_the_answer() {
    let last = |items: &[NativeStreamItem]| {
        RunPreview::of_attempt(items, RunStepLimit::Last, &[], &[], AttemptDecision::Absent)
    };

    assert_eq!(
        [
            last(&[message("雾")]),
            last(&[message("雾港在北端。"), call("read_chapter", "")]),
            last(&[call("finish", r#"{"answer":"雾"#)]),
        ],
        [
            preview(Some("雾"), None),
            preview(Some("雾港在北端。"), None),
            None
        ]
    );
}

/// The Run Timeline gives the Work Note of a stored response, so the Run Preview does not. The other
/// texts stay.
#[test]
fn a_stored_call_gives_no_work_note() {
    let text = message("我先读第三章。");
    let read = call("read_chapter", r#"{"chapter":3}"#);
    let edit = call(
        "propose_edit",
        r#"{"changes":[{"block_id":"b1","candidate_text":"Rain."}]}"#,
    );
    let of = |items: &[NativeStreamItem], stored: &[&str]| {
        let stored: Vec<String> = stored.iter().map(|&id| id.to_owned()).collect();
        RunPreview::of_attempt(
            items,
            RunStepLimit::Open,
            &stored,
            &[],
            AttemptDecision::Absent,
        )
    };

    assert_eq!(
        [
            of(&[text.clone(), read.clone()], &["call_read_chapter"]),
            of(&[text.clone(), read], &["call_other"]),
            of(&[text, edit], &["call_propose_edit"]),
        ],
        [
            None,
            with_note("我先读第三章。", preview(None, None)),
            preview(None, Some(&["Rain."])),
        ]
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

/// Issue 2524: the answer of the attempt is in the Run Preview until the Decision of the same Run
/// read is the `advisory` of the attempt. A `tool_request`, also of a `finish` call before the Run
/// settles, and a Decision of an earlier attempt do not give it. Issue 2752, row 7: with a stored
/// Decision and no function call, the text is the answer and no Work Note, also when the read gives
/// the Decision of an earlier Proposal.
#[test]
fn a_text_that_the_decision_of_the_read_gives_is_not_in_the_run_preview() {
    let edit = call(
        "propose_edit",
        r#"{"changes":[{"block_id":"b1","candidate_text":"Rain."}]}"#,
    );
    let both = [edit, call("finish", r#"{"answer":"Done."}"#)];
    let stored = ["call_propose_edit".to_owned(), "call_finish".to_owned()];
    let of = |items: &[NativeStreamItem], decision| {
        RunPreview::of_attempt(items, RunStepLimit::Open, &stored, &[], decision)
    };
    let read = [message("Rain"), call("read_chapter", "")];

    assert_eq!(
        [
            of(&[message("Rain")], AttemptDecision::Absent),
            of(&[message("Rain")], AttemptDecision::NotShown),
            of(&[message("Rain")], AttemptDecision::Shown),
            of(&read, AttemptDecision::NotShown),
            of(&both, AttemptDecision::NotShown),
            of(&both, AttemptDecision::Shown),
        ],
        [
            with_note("Rain", preview(None, None)),
            preview(Some("Rain"), None),
            None,
            with_note("Rain", preview(None, None)),
            preview(Some("Done."), Some(&["Rain."])),
            preview(None, Some(&["Rain."])),
        ]
    );
}
