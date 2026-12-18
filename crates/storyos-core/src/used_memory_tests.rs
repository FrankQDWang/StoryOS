use super::{sentence_number, sentences};

#[test]
fn a_sentence_ends_at_an_end_mark_or_a_line_break() {
    let text = "雾港在海湾最北端，一年有两百多天起雾。镇上只有一条公路！冬天封路吗？\n没有句号的一行\n  最后一句。";
    assert_eq!(
        (
            sentences(text),
            sentence_number(text, " 镇上只有一条公路！ "),
            sentence_number(text, "没有句号的一行"),
            sentence_number(text, "最后一句。"),
        ),
        (
            vec![
                "雾港在海湾最北端，一年有两百多天起雾。",
                "镇上只有一条公路！",
                "冬天封路吗？",
                "没有句号的一行",
                "最后一句。",
            ],
            Some(2),
            Some(4),
            Some(5),
        )
    );
}

#[test]
fn a_part_of_a_sentence_or_two_sentences_have_no_place() {
    let text = "她左耳听力不好。别人说话时她总侧过右脸。";
    assert_eq!(
        [
            "她左耳听力不好",
            "她左耳听力不好。别人说话时她总侧过右脸。",
            "左耳听力不好。",
            "",
        ]
        .map(|sentence| sentence_number(text, sentence)),
        [None, None, None, None]
    );
}

#[test]
fn the_closing_quotation_marks_stay_with_their_sentence() {
    let text = "周伯说：“灯还亮着。”他没有回头。“你听见了吗？”\n第二行没有句号\n“好！”她说。";
    assert_eq!(
        (
            sentences(text),
            sentence_number(text, "周伯说：“灯还亮着。”"),
            sentence_number(text, "第二行没有句号"),
        ),
        (
            vec![
                "周伯说：“灯还亮着。”",
                "他没有回头。",
                "“你听见了吗？”",
                "第二行没有句号",
                "“好！”",
                "她说。",
            ],
            Some(1),
            Some(4),
        )
    );
}

/// The `finish` call of a Run of the author requires the list, and each row has the two fields
/// and no other. An empty list is valid. The `finish` call of a Subrun has no list (ADR 0131).
#[test]
fn the_finish_call_of_a_run_of_the_author_requires_a_list_of_strict_rows() {
    use crate::{AUTHOR_FINISH_TOOL_SPEC, FINISH_TOOL_SPEC, IntakeRefusal, ToolIntake};
    use serde_json::json;
    let row = || crate::UsedMemoryRow {
        entry: 2,
        sentence: "铃声在第三章。".to_owned(),
    };
    let author = |arguments| AUTHOR_FINISH_TOOL_SPEC.intake(&arguments);

    assert_eq!(
        (
            author(json!({"answer": "好。", "used_memory": []})),
            author(
                json!({"answer": "好。", "used_memory": [{"entry": 2, "sentence": "铃声在第三章。"}]})
            ),
            author(json!({"answer": "好。"})),
            author(json!({"answer": "好。", "used_memory": [{"entry": "2", "sentence": "x"}]})),
            author(json!({"answer": "好。", "used_memory": [{"entry": 2}]})),
            author(
                json!({"answer": "好。", "used_memory": [{"entry": 2, "sentence": "x", "page": 1}]})
            ),
            author(json!({"answer": "好。", "used_memory": [{"entry": 2, "sentence": "x\u{0}"}]})),
            FINISH_TOOL_SPEC.intake(&json!({"answer": "好。"})),
            FINISH_TOOL_SPEC.intake(&json!({"answer": "好。", "used_memory": []})),
        ),
        (
            Ok(ToolIntake::Finish {
                answer: "好。".to_owned(),
                used_memory: Some(vec![])
            }),
            Ok(ToolIntake::Finish {
                answer: "好。".to_owned(),
                used_memory: Some(vec![row()])
            }),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Ok(ToolIntake::Finish {
                answer: "好。".to_owned(),
                used_memory: None
            }),
            Err(IntakeRefusal::Malformed),
        )
    );
}
