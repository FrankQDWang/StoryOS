use serde_json::json;

use super::{
    CallValidationRefusal, CurrentToolAuthority, ExposureSnapshot, RefusedToolCall,
    RequestedToolCall, ToolCallBatch, ToolCallBatchRefusal, ValidatedToolCall,
    validate_tool_call_batch,
};
use crate::shared_tests::exposure_facts;
use crate::{
    AgentDecisionKind, AgentDecisionOutcome, BoundTool, EXA_TOOL_REGISTRATION, ExposureFacts,
    IntakeRefusal, NativeStreamItem, StreamItemRole, StreamItemState, ToolCompatibilityDecision,
    ToolExposure, ToolIntake, ToolRegistrationLifecycle, validate_agent_decision,
};

/// The Snapshot of the research Exposure, as the Worker pins it at the dispatch claim.
fn pinned() -> ExposureSnapshot {
    let exposure = ToolExposure::compute(&ExposureFacts {
        bound: &[BoundTool {
            registration_revision: EXA_TOOL_REGISTRATION.revision.to_owned(),
            lifecycle: ToolRegistrationLifecycle::Active,
            compatibility: Some(ToolCompatibilityDecision::Compatible),
        }],
        ..exposure_facts(crate::AGENT_PLAN_REGISTRATION.revision)
    });
    ExposureSnapshot::decode(Some(&exposure.snapshot())).unwrap()
}

/// The current authority of the pinned research Registration revision.
fn authority(lifecycle: ToolRegistrationLifecycle) -> CurrentToolAuthority {
    CurrentToolAuthority {
        registration_id: "web_research".to_owned(),
        registration_revision: EXA_TOOL_REGISTRATION.revision.to_owned(),
        lifecycle,
    }
}

/// The pinned research revision is active now.
fn current() -> [CurrentToolAuthority; 1] {
    [authority(ToolRegistrationLifecycle::Active)]
}

fn call(item_id: &str, call_id: &str, name: &str, arguments: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        role: StreamItemRole::Tool,
        state: StreamItemState::Complete,
        text: None,
        summary: None,
        call_id: Some(call_id.to_owned()),
        arguments: Some(arguments.to_owned()),
        refusal: None,
        native_type: Some("function_call".to_owned()),
        name: Some(name.to_owned()),
    }
}

fn message(text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: "msg_01".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Complete,
        text: Some(text.to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    }
}

const SEARCH: &str = r#"{"query":"tide tables of 1890","result_count":null}"#;
const FETCH: &str = r#"{"urls":["https://example.org/tides"]}"#;

fn search_call(call_id: &str) -> ValidatedToolCall {
    ValidatedToolCall {
        call_id: call_id.to_owned(),
        name: "web_search".to_owned(),
        registration_id: "web_research".to_owned(),
        registration_revision: EXA_TOOL_REGISTRATION.revision.to_owned(),
        spec_revision: crate::WEB_SEARCH_TOOL_SPEC.revision.to_owned(),
        intake: ToolIntake::WebSearch {
            query: "tide tables of 1890".to_owned(),
            result_count: None,
        },
        work_note: None,
    }
}

#[test]
fn a_complete_exposed_batch_validates_in_item_order_with_its_typed_arguments() {
    let items = [
        message("Looking it up."),
        call("fc_01", "call_01", "web_search", SEARCH),
        call("fc_02", "call_02", "web_fetch", FETCH),
    ];
    let fetch = ValidatedToolCall {
        call_id: "call_02".to_owned(),
        name: "web_fetch".to_owned(),
        registration_id: "web_research".to_owned(),
        registration_revision: EXA_TOOL_REGISTRATION.revision.to_owned(),
        spec_revision: crate::WEB_FETCH_TOOL_SPEC.revision.to_owned(),
        intake: ToolIntake::WebFetch {
            urls: vec!["https://example.org/tides".to_owned()],
        },
        work_note: None,
    };

    assert_eq!(
        (
            validate_tool_call_batch(StreamItemState::Complete, &items, &pinned(), &current()),
            validate_tool_call_batch(
                StreamItemState::Complete,
                &[message("Keep it.")],
                &pinned(),
                &current()
            ),
            validate_tool_call_batch(
                StreamItemState::Incomplete,
                &[message("Keep")],
                &pinned(),
                &current()
            ),
            search_call("call_01").arguments(),
            fetch.arguments(),
            search_call("call_01").argument_digest(),
        ),
        (
            ToolCallBatch::Valid(vec![
                RequestedToolCall::Validated(search_call("call_01")),
                RequestedToolCall::Validated(fetch),
            ]),
            ToolCallBatch::none(),
            ToolCallBatch::none(),
            json!({"query": "tide tables of 1890", "result_count": null}),
            json!({"urls": ["https://example.org/tides"]}),
            "sha256:012398a6d5fe487115a70022409a7dd2e27bfbcfdbb9930129b6d2ea5f84d9b2".to_owned(),
        )
    );
}

#[test]
fn a_member_that_cannot_have_an_output_rejects_the_whole_batch() {
    let valid = call("fc_01", "call_01", "web_search", SEARCH);
    let refusal_in = |state, items: &[NativeStreamItem]| match validate_tool_call_batch(
        state,
        items,
        &pinned(),
        &current(),
    ) {
        ToolCallBatch::Invalid(refusal) => refusal,
        ToolCallBatch::Valid(calls) => panic!("valid batch of {} members", calls.len()),
    };
    let refusal = |items: &[NativeStreamItem]| refusal_in(StreamItemState::Complete, items);
    let hosted = NativeStreamItem {
        native_type: Some("web_search_call".to_owned()),
        ..call("ws_01", "call_09", "web_search", SEARCH)
    };
    let provisional = NativeStreamItem {
        state: StreamItemState::Provisional,
        ..call("fc_03", "call_03", "web_search", r#"{"query":"tide"#)
    };
    let no_call_id = NativeStreamItem {
        call_id: None,
        ..call("fc_04", "call_04", "web_search", SEARCH)
    };
    let no_name = NativeStreamItem {
        name: None,
        ..call("fc_10", "call_10", "web_search", SEARCH)
    };
    let long_call_id = "c".repeat(257);
    let cut_message = NativeStreamItem {
        state: StreamItemState::Incomplete,
        ..message("Looking")
    };

    assert_eq!(
        [
            refusal(&[valid.clone(), call("fc_02", "call_01", "web_fetch", FETCH)]),
            refusal(&[valid.clone(), hosted]),
            refusal(&[provisional]),
            refusal(&[no_call_id]),
            refusal(&[call("fc_05", "", "web_search", SEARCH)]),
            refusal(&[call("fc_06", &long_call_id, "web_search", SEARCH)]),
            refusal(&[call("fc_07", "call\u{0}07", "web_search", SEARCH)]),
            refusal(&[call("fc_08", "call\n08", "web_search", SEARCH)]),
            refusal(&[call("fc_09", "call\u{9f}09", "web_search", SEARCH)]),
            refusal(&[no_name]),
            refusal(&[call("fc_11", "call_11", &"n".repeat(129), SEARCH)]),
            refusal_in(StreamItemState::Incomplete, std::slice::from_ref(&valid)),
            refusal_in(
                StreamItemState::Cancelled,
                &[message("Looking"), valid.clone()]
            ),
            refusal(&[cut_message, valid]),
        ],
        [
            ToolCallBatchRefusal::DuplicateCallId {
                call_id: "call_01".to_owned()
            },
            ToolCallBatchRefusal::UnexpectedItem {
                item_id: "ws_01".to_owned()
            },
            ToolCallBatchRefusal::Incomplete {
                item_id: "fc_03".to_owned()
            },
            ToolCallBatchRefusal::Incomplete {
                item_id: "fc_04".to_owned()
            },
            ToolCallBatchRefusal::InvalidCallId {
                item_id: "fc_05".to_owned()
            },
            ToolCallBatchRefusal::InvalidCallId {
                item_id: "fc_06".to_owned()
            },
            ToolCallBatchRefusal::InvalidCallId {
                item_id: "fc_07".to_owned()
            },
            ToolCallBatchRefusal::InvalidCallId {
                item_id: "fc_08".to_owned()
            },
            ToolCallBatchRefusal::InvalidCallId {
                item_id: "fc_09".to_owned()
            },
            ToolCallBatchRefusal::InvalidName {
                item_id: "fc_10".to_owned()
            },
            ToolCallBatchRefusal::InvalidName {
                item_id: "fc_11".to_owned()
            },
            ToolCallBatchRefusal::ResponseIncomplete,
            ToolCallBatchRefusal::ResponseIncomplete,
            ToolCallBatchRefusal::ResponseIncomplete,
        ]
    );
}

#[test]
fn a_member_that_fails_its_own_validation_is_refused_and_the_others_continue() {
    let long_query = format!(r#"{{"query":"{}"}}"#, "x".repeat(513));
    let six_urls =
        json!({"urls": (0..6).map(|n| format!("https://example.org/{n}")).collect::<Vec<_>>()});
    let (malformed, intake) = (
        CallValidationRefusal::Malformed,
        CallValidationRefusal::Intake,
    );
    let cases = [
        ("edit", "{}", CallValidationRefusal::Unexposed),
        ("web_search", r#"{"query":"#, malformed),
        ("web_search", "[]", malformed),
        ("web_search", "{\"query\":\"tide\u{0}\"}", malformed),
        ("web_search", &long_query, intake(IntakeRefusal::Query)),
        (
            "web_fetch",
            &six_urls.to_string(),
            intake(IntakeRefusal::UrlCount),
        ),
        (
            "web_fetch",
            r#"{"urls":["ftp://example.org/a"]}"#,
            intake(IntakeRefusal::Url),
        ),
    ];
    for (name, arguments, refusal) in cases {
        let items = [
            call("fc_01", "call_01", name, arguments),
            call("fc_02", "call_02", "web_search", SEARCH),
        ];
        let refused = RefusedToolCall {
            call_id: "call_01".to_owned(),
            name: name.to_owned(),
            tool: pinned().tools.into_iter().find(|tool| tool.name == name),
            arguments_text: arguments.to_owned(),
            refusal,
        };

        assert_eq!(
            validate_tool_call_batch(StreamItemState::Complete, &items, &pinned(), &current()),
            ToolCallBatch::Valid(vec![
                RequestedToolCall::Refused(refused.clone()),
                RequestedToolCall::Validated(search_call("call_02")),
            ]),
            "{name} {arguments}"
        );
        assert!(!refused.arguments().to_string().contains("\\u0000"));
    }
}

/// The refusal of a complete, exposed, intake-valid batch under the `current` authority.
fn current_refusal(current: &[CurrentToolAuthority]) -> (ToolCallBatchRefusal, &'static str) {
    let items = [
        call("fc_01", "call_01", "web_search", SEARCH),
        call("fc_02", "call_02", "web_fetch", FETCH),
    ];
    match validate_tool_call_batch(StreamItemState::Complete, &items, &pinned(), current) {
        ToolCallBatch::Invalid(refusal) => {
            let label = refusal.label();
            (refusal, label)
        }
        ToolCallBatch::Valid(calls) => panic!("valid batch of {} members", calls.len()),
    }
}

#[test]
fn a_pinned_revision_that_is_not_active_now_rejects_the_batch() {
    let other_revision = CurrentToolAuthority {
        registration_revision: "018f0000-0000-7001-8000-0000000e0f09".to_owned(),
        ..authority(ToolRegistrationLifecycle::Active)
    };
    let unavailable = (
        ToolCallBatchRefusal::RegistrationUnavailable {
            call_id: "call_01".to_owned(),
        },
        "tool_registration_unavailable",
    );

    assert_eq!(
        [
            current_refusal(&[authority(ToolRegistrationLifecycle::Quarantined)]),
            current_refusal(&[authority(ToolRegistrationLifecycle::Retired)]),
            current_refusal(&[]),
            current_refusal(&[other_revision]),
        ],
        [
            unavailable.clone(),
            unavailable.clone(),
            unavailable.clone(),
            unavailable
        ]
    );
}

#[test]
fn a_valid_batch_is_the_decision_and_an_invalid_batch_makes_none() {
    let valid = ToolCallBatch::Valid(vec![RequestedToolCall::Validated(search_call("call_01"))]);
    let invalid = ToolCallBatch::Invalid(ToolCallBatchRefusal::InvalidName {
        item_id: "fc_01".to_owned(),
    });

    assert_eq!(
        [
            validate_agent_decision(valid),
            validate_agent_decision(invalid),
            validate_agent_decision(ToolCallBatch::none()),
        ],
        [
            AgentDecisionOutcome::Decision {
                kind: AgentDecisionKind::ToolRequest {
                    calls: vec![RequestedToolCall::Validated(search_call("call_01"))],
                },
                advances_continuation: false,
            },
            AgentDecisionOutcome::NoDecision,
            AgentDecisionOutcome::NoDecision,
        ]
    );
}

#[test]
fn the_snapshot_record_decodes_to_the_pinned_exposure() {
    let damaged = json!({"digest": "sha256:00", "tools": [{"name": "web_search"}]});

    assert_eq!(
        (
            pinned().tools.len(),
            ExposureSnapshot::decode(None),
            ExposureSnapshot::decode(Some(&serde_json::Value::Null)),
            ExposureSnapshot::decode(Some(&damaged)),
        ),
        (
            // Two research Tools and ten Host Tools (ADR 0095, ADR 0094, ADR 0103,
            // ADR 0170).
            12,
            Some(ExposureSnapshot::empty()),
            Some(ExposureSnapshot::empty()),
            None
        )
    );
}

/// ADR 0144, the value of `note` by the kind of call: only a Tool that declared
/// the Work Note takes `note`, and the validated arguments and their digest have no note. A Tool
/// with no declaration, as `finish` and each Tool of a Subrun, refuses `note` as an unknown field.
#[test]
fn the_note_of_a_call_follows_the_declaration_in_the_step_snapshot() {
    let snapshot = |run_kind| {
        let exposure = ToolExposure::compute(&ExposureFacts {
            run_kind,
            ..exposure_facts(crate::AGENT_PLAN_REGISTRATION.revision)
        });
        ExposureSnapshot::decode(Some(&exposure.snapshot())).unwrap()
    };
    let host = crate::HOST_TOOL_REGISTRATION;
    let current = [CurrentToolAuthority {
        registration_id: host.id.to_owned(),
        registration_revision: host.revision.to_owned(),
        lifecycle: ToolRegistrationLifecycle::Active,
    }];
    // The Work Note and the arguments of a validated call, or the label of the refusal.
    let result = |run_kind, name: &str, arguments: &str| {
        let items = [call("fc_01", "call_01", name, arguments)];
        let ToolCallBatch::Valid(calls) = validate_tool_call_batch(
            StreamItemState::Complete,
            &items,
            &snapshot(run_kind),
            &current,
        ) else {
            panic!("{name} {arguments}: the batch is not valid");
        };
        match calls.into_iter().next().unwrap() {
            RequestedToolCall::Validated(call) => Ok((call.work_note.clone(), call.arguments())),
            RequestedToolCall::Refused(call) => Err(call.refusal.label()),
        }
    };
    // The arguments text with each value of `note`: absent, null, a text, only white space, the word
    // null as a text, not a string, and a text with U+0000.
    let notes = [
        "",
        r#""note":null,"#,
        r#""note":"先读第一章。","#,
        r#""note":" ","#,
        r#""note":" null ","#,
        r#""note":3,"#,
    ];
    let with = |note: &str, rest: &str| format!("{{{note}{rest}}}");
    let read = r#""chapter":1,"first_block":null,"last_block":null"#;
    let finish = r#""answer":"Done.","used_memory":[]"#;
    let author = crate::AgentRunKind::Author;
    let subrun = crate::AgentRunKind::Subrun;
    let read_arguments = json!({"chapter": 1, "first_block": null, "last_block": null});
    let valid = |note: Option<&str>| Ok((note.map(str::to_owned), read_arguments.clone()));

    assert_eq!(
        notes.map(|note| result(author, "read_chapter", &with(note, read))),
        [
            valid(None),
            valid(None),
            valid(Some("先读第一章。")),
            valid(None),
            valid(None),
            Err("intake_malformed"),
        ]
    );
    assert_eq!(
        result(author, "read_chapter", &with(r#""note":"a\u0000b","#, read)),
        Err("unstorable_text")
    );
    for (kind, name, rest) in [(author, "finish", finish), (subrun, "read_chapter", read)] {
        assert!(
            result(kind, name, &with("", rest)).is_ok(),
            "{kind:?} {name}"
        );
        for note in &notes[1..] {
            assert_eq!(
                result(kind, name, &with(note, rest)),
                Err("intake_malformed"),
                "{kind:?} {name} {note}"
            );
        }
    }
    // A call that fails its own validation is refused with its own refusal and keeps no note.
    assert_eq!(
        result(
            author,
            "search_manuscript",
            &with(notes[2], r#""query":"""#)
        ),
        Err("intake_query")
    );
    // A response has at most one note, at its first call, also when that call has none or is refused.
    let notes_of = |arguments: [&str; 3]| {
        let items: Vec<_> = (arguments.iter().zip(["1", "2", "3"]))
            .map(|(arguments, id)| call(id, id, "read_chapter", arguments))
            .collect();
        let ToolCallBatch::Valid(calls) = validate_tool_call_batch(
            StreamItemState::Complete,
            &items,
            &snapshot(author),
            &current,
        ) else {
            panic!("the batch is not valid");
        };
        (calls.into_iter())
            .map(|call| match call {
                RequestedToolCall::Validated(call) => call.work_note,
                RequestedToolCall::Refused(_) => Some("refused".to_owned()),
            })
            .collect::<Vec<_>>()
    };
    let (noted, silent) = (with(notes[2], read), with(notes[1], read));
    let note = Some("先读第一章。".to_owned());
    assert_eq!(
        [
            notes_of([&noted, &noted, &silent]),
            notes_of([&silent, &noted, &noted]),
            notes_of(["{", &noted, &noted]),
        ],
        [
            [note, None, None],
            [None, None, None],
            [Some("refused".to_owned()), None, None],
        ]
    );
    // A Subrun and each background Run pin no Tool that takes the note.
    for run_kind in [
        subrun,
        crate::AgentRunKind::MemoryCapture,
        crate::AgentRunKind::MemoryConsolidation,
        crate::AgentRunKind::IntentPass,
    ] {
        assert!(
            snapshot(run_kind)
                .tools
                .iter()
                .all(|tool| !tool.takes_work_note),
            "{run_kind:?}"
        );
    }
}
