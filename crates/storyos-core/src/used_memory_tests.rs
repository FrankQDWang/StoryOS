use super::{sentences, used_sentence};

#[test]
fn a_sentence_ends_at_its_end_marks_and_the_closing_marks_after_them_or_at_a_line_break() {
    let text = "你说什么？！他喊。周伯说：“灯还亮着。”他没有回头。\n第二行没有句号\n\"好！\"她说。《雾港》）";
    assert_eq!(
        sentences(text),
        vec![
            "你说什么？！",
            "他喊。",
            "周伯说：“灯还亮着。”",
            "他没有回头。",
            "第二行没有句号",
            "\"好！\"",
            "她说。",
            "《雾港》）",
        ]
    );
}

/// A sentence of the model names a sentence of the Host that is equal to it, or equal to it with
/// no closing marks at its end. The result is the sentence of the Host.
#[test]
fn a_sentence_of_the_model_names_one_sentence_of_the_host() {
    let text = "你说什么？！他喊。周伯说：“灯还亮着。”他没有回头。\n第二行没有句号";
    assert_eq!(
        [
            " 他喊。 ",
            "周伯说：“灯还亮着。",
            "周伯说：“灯还亮着。”",
            "第二行没有句号",
            "你说什么？！",
            "你说什么？",
            "他喊",
            "他喊。周伯说：“灯还亮着。”",
            "  ",
        ]
        .map(|sentence| used_sentence(text, sentence)),
        [
            Some((2, "他喊。")),
            Some((3, "周伯说：“灯还亮着。”")),
            Some((3, "周伯说：“灯还亮着。”")),
            Some((5, "第二行没有句号")),
            Some((1, "你说什么？！")),
            None,
            None,
            None,
            None,
        ]
    );
}

/// The `finish` call of a Run of the author requires the list, and each row has the two fields and
/// no other. An empty list is valid (ADR 0131). It has no answer (ADR 0174). The `finish` call of a
/// Subrun has only the answer, and a stored call from before ADR 0174 has the two.
#[test]
fn the_finish_call_of_a_run_of_the_author_requires_a_list_of_strict_rows() {
    use crate::{
        AUTHOR_FINISH_TOOL_SPEC, FINISH_TOOL_SPEC, IntakeRefusal, STORED_AUTHOR_FINISH_TOOL_SPEC,
        ToolIntake,
    };
    use serde_json::json;
    let row = || crate::UsedMemoryRow {
        entry: 2,
        sentence: "铃声在第三章。".to_owned(),
    };
    let author = |used| AUTHOR_FINISH_TOOL_SPEC.intake(&json!({ "used_memory": used }));
    let finish = |answer: Option<&str>, used_memory| {
        Ok(ToolIntake::Finish {
            answer: answer.map(str::to_owned),
            used_memory,
        })
    };
    let old =
        json!({"answer": "好。", "used_memory": [{"entry": 2, "sentence": "铃声在第三章。"}]});

    assert_eq!(
        [
            author(json!([])),
            author(json!([{"entry": 2, "sentence": "铃声在第三章。"}])),
            FINISH_TOOL_SPEC.intake(&json!({"answer": "好。"})),
            STORED_AUTHOR_FINISH_TOOL_SPEC.intake(&old),
        ],
        [
            finish(None, Some(vec![])),
            finish(None, Some(vec![row()])),
            finish(Some("好。"), None),
            finish(Some("好。"), Some(vec![row()])),
        ]
    );
    assert_eq!(
        [
            AUTHOR_FINISH_TOOL_SPEC.intake(&json!({})),
            AUTHOR_FINISH_TOOL_SPEC.intake(&old),
            author(json!([{"entry": "2", "sentence": "x"}])),
            author(json!([{"entry": 2}])),
            author(json!([{"entry": 2, "sentence": "x", "page": 1}])),
            author(json!([{"entry": 2, "sentence": "x\u{0}"}])),
            author(json!([[2, "铃声在第三章。"]])),
            FINISH_TOOL_SPEC.intake(&old),
        ],
        std::array::from_fn(|_| Err(IntakeRefusal::Malformed))
    );
}
