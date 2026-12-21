use serde_json::json;

use super::*;
use crate::{READ_CHAPTER_TOOL_SPEC, ToolIntake, WEB_SEARCH_TOOL_SPEC};

#[test]
fn the_intake_takes_a_call_with_a_note_with_no_note_and_with_a_null_note_the_same() {
    for arguments in [
        json!({"note": "先读第三章。", "chapter": 3, "first_block": null, "last_block": null}),
        json!({"note": null, "chapter": 3, "first_block": null, "last_block": null}),
        json!({"chapter": 3, "first_block": null, "last_block": null}),
    ] {
        assert_eq!(
            READ_CHAPTER_TOOL_SPEC.intake(&arguments),
            READ_CHAPTER_TOOL_SPEC.intake(&json!({
                "chapter": 3, "first_block": null, "last_block": null
            })),
            "{arguments}"
        );
    }
}

#[test]
fn a_note_that_is_not_a_string_or_that_the_store_cannot_keep_does_not_fit() {
    let call = |note| json!({"note": note, "query": "灯塔", "result_count": null});
    assert_eq!(
        WEB_SEARCH_TOOL_SPEC.intake(&call(json!(3))),
        Err(IntakeRefusal::Malformed)
    );
    assert_eq!(
        WEB_SEARCH_TOOL_SPEC.intake(&call(json!("a\0b"))),
        Err(IntakeRefusal::UnstorableText)
    );
    // The research server gets only the query: the intake has no note.
    assert_eq!(
        WEB_SEARCH_TOOL_SPEC.intake(&call(json!("查一下灯塔的历史。"))),
        Ok(ToolIntake::WebSearch {
            query: "灯塔".to_owned(),
            result_count: None,
        })
    );
}

#[test]
fn the_work_note_is_a_note_with_a_character_that_is_not_white_space() {
    assert_eq!(
        work_note(&json!({"note": "先读第三章。"})),
        Some("先读第三章。")
    );
    for arguments in [
        json!({"note": " \n"}),
        json!({"note": null}),
        json!({"chapter": 3}),
    ] {
        assert_eq!(work_note(&arguments), None, "{arguments}");
    }
}
