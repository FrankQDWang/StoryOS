use super::*;

/// Each row has the message, and the first and the last paragraph that it names in this Chapter and whether
/// they count from the end.
#[test]
fn a_number_names_a_paragraph_only_in_an_ordinal_form() {
    let one = |position| Some((position, position, false));
    let range = |first, last| Some((first, last, false));
    let from_end = |count| Some((1, count, true));
    let rows = [
        ("改写本章第3段", one(3)),
        ("改写本章第三段", one(3)),
        ("改写本章第 3 段，给我 2 个版本", one(3)),
        ("改写本章第3段，写成 2 段", one(3)),
        ("改写本章第二段，然后 3 段都要短", one(2)),
        ("改写本章第2到4段", range(2, 4)),
        ("改写本章第2至4段", range(2, 4)),
        ("改写本章第2-4段", range(2, 4)),
        ("改写本章第2段到第4段", range(2, 4)),
        ("改写本章第2到第4段", range(2, 4)),
        ("改写本章倒数第2段", Some((2, 2, true))),
        ("改写本章倒数第 2 段", Some((2, 2, true))),
        ("改写本章前3段", range(1, 3)),
        ("改写本章后2段", from_end(2)),
        ("改写本章最后一段", from_end(1)),
        ("Rewrite paragraph 3 of this chapter", one(3)),
        ("Rewrite the third paragraph of this chapter", one(3)),
        ("Rewrite paragraph 2 of this chapter in 3 versions", one(2)),
        ("Rewrite paragraphs 2 to 4 of this chapter", range(2, 4)),
        ("Rewrite paragraphs 2-4 of this chapter", range(2, 4)),
        ("Rewrite paragraph 2-4 of this chapter", range(2, 4)),
        ("Rewrite the first paragraph of this chapter", one(1)),
        (
            "Rewrite the first 3 paragraphs of this chapter",
            range(1, 3),
        ),
        ("Rewrite the last 2 paragraphs of this chapter", from_end(2)),
        ("Rewrite the last paragraph of this chapter", from_end(1)),
        ("Rewrite paragraph 2 to 3 sentences in this chapter", one(2)),
        ("Rewrite paragraph 2 to 4 of this chapter", one(2)),
        ("改写本章开头，写成 3 段", None),
        ("改写本章开头，写成3段", None),
        ("改写本章开头，分成三段", None),
        ("改写本章 3 段", None),
        ("改写本章开头，然后 3 段都要短", None),
        ("Rewrite this chapter in 3 paragraphs", None),
        ("Rewrite this chapter in 3 paragraphs, 2 versions", None),
        ("Rewrite this chapter as three paragraphs", None),
        ("改写本章开头，给我 3 个版本。", None),
        ("Rewrite this chapter in 3 versions", None),
        ("改写本章第2段，参考第5段的语气", None),
        ("Rewrite paragraph 2 to paragraph 4 of this chapter", None),
        ("改写本章第0段", None),
        ("改写本章第501段", None),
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
