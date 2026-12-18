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
