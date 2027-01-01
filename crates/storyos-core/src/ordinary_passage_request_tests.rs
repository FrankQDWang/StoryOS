use super::*;

/// Each row has the message, and the first and the last paragraph that it names in this Chapter and whether
/// they count from the end.
#[test]
fn a_number_names_a_paragraph_only_at_a_word_for_a_paragraph() {
    let rows = [
        ("润色本章第3段", Some((3, 3, false))),
        ("修改本章第 3 段，给我 2 个版本", Some((3, 3, false))),
        ("修改本章第二段，然后给我 3 个版本", Some((2, 2, false))),
        ("修改本章前两段", Some((1, 2, false))),
        ("修改本章最后 2 段", Some((1, 2, true))),
        ("修改本章第1至3段", Some((1, 3, false))),
        ("修改本章第1段到第3段", Some((1, 3, false))),
        (
            "Rewrite paragraph 2 of this chapter in 3 versions",
            Some((2, 2, false)),
        ),
        (
            "Rewrite paragraph 2 to 3 sentences in this chapter",
            Some((2, 2, false)),
        ),
        (
            "Rewrite paragraphs 2 to 3 of this chapter",
            Some((2, 3, false)),
        ),
        (
            "Rewrite the second paragraph of this chapter",
            Some((2, 2, false)),
        ),
        (
            "Rewrite the first paragraph of this chapter",
            Some((1, 1, false)),
        ),
        (
            "Rewrite the first two paragraphs of this chapter",
            Some((1, 2, false)),
        ),
        (
            "Rewrite the last paragraph of this chapter",
            Some((1, 1, true)),
        ),
        (
            "Rewrite the last 2 paragraphs of this chapter",
            Some((1, 2, true)),
        ),
        ("润色本章开头，给我 3 个版本。", None),
        ("Rewrite this chapter in 3 versions", None),
        ("修改本章第2段，参考第5段的语气", None),
        ("修改本章第0段", None),
        ("修改本章第501段", None),
    ];
    for (message, expected) in rows {
        let parsed = parse_ordinary_passage_request(message).expect("a passage request");
        let found = parsed.ok().map(|named| {
            let [one] = named.as_slice() else {
                panic!("one passage: {message}")
            };
            assert_eq!(one.chapter, HumanChapterReference::Current);
            (one.first, one.last, one.from_end)
        });
        assert_eq!(found, expected, "{message}");
    }
}
