use super::{
    ChapterPrefix, GivenPlace, InsertionPlace, InsertionPoint, WritingPlace, WritingScope,
    permitted_text,
};
use crate::{ChapterListEntry, ManuscriptBlock, ManuscriptBlockKind, TextPoint};

fn block(id: &str, text: &str) -> ManuscriptBlock {
    ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        block_kind: ManuscriptBlockKind::Paragraph,
        text: text.to_owned(),
        first_line: None,
    }
}

/// The id and the text of each Block.
type Text<'a> = &'a [(&'a str, &'a str)];

fn blocks(texts: Text<'_>) -> Vec<ManuscriptBlock> {
    texts.iter().map(|(id, text)| block(id, text)).collect()
}

fn chapter(volume_order: u64, id: &str, address: i64, length: u64) -> ChapterListEntry {
    ChapterListEntry {
        volume_order,
        volume_title: format!("第{volume_order}卷"),
        chapter_id: id.to_owned(),
        address,
        title: id.to_owned(),
        length,
    }
}

fn point(chapter_id: &str, place: InsertionPlace) -> InsertionPoint {
    InsertionPoint {
        chapter_id: chapter_id.to_owned(),
        base_authoritative_revision_id: "base".to_owned(),
        place,
    }
}

fn caret(block_id: &str, offset: u32) -> InsertionPlace {
    InsertionPlace::Caret {
        point: TextPoint {
            manuscript_block_id: block_id.to_owned(),
            offset,
        },
    }
}

/// The permitted text of the Chapter of the point.
fn before(scope: &WritingScope, chapters: &[ChapterListEntry], text: &[ManuscriptBlock]) -> String {
    let id = &scope.insertion_point().unwrap().chapter_id;
    let permitted = permitted_text(scope.chapter_prefix(chapters, id), text);
    let texts: Vec<_> = permitted.into_iter().map(|(_, text)| text).collect();
    texts.join("|")
}

#[test]
fn a_caret_in_a_block_permits_the_sentence_before_it_and_not_the_rest_of_the_sentence() {
    let chapters = [chapter(1, "one", 1, 40)];
    let text = blocks(&[
        ("a", "雨停了。"),
        ("b", "他把钥匙🔑放进内袋。"),
        ("c", "门开了。"),
    ]);
    // The key is one character of two UTF-16 code units.
    let scope = point("one", caret("b", 6)).writing_scope(&chapters, &text);
    assert_eq!(
        scope,
        WritingScope::PermittedPrefix {
            insertion_point: point("one", caret("b", 6))
        }
    );
    assert_eq!(before(&scope, &chapters, &text), "雨停了。|他把钥匙🔑");
    // A place in the middle of a character, or after the end of the Block, permits nothing.
    for offset in [5, 99] {
        let scope = point("one", caret("b", offset)).writing_scope(&chapters, &text);
        assert_eq!(before(&scope, &chapters, &text), "");
    }
}

#[test]
fn the_text_before_a_point_follows_the_manuscript_order_and_not_the_tool_address() {
    // The prologue has the address -1, the epilogue the address -2, and the Chapter 2 no text.
    let prologue = chapter(1, "楔子", -1, 10);
    let first = chapter(1, "第1章", 1, 10);
    let second = chapter(2, "第2章", 2, 0);
    let epilogue = chapter(2, "尾声", -2, 10);
    let order = [
        prologue.clone(),
        first.clone(),
        second.clone(),
        epilogue.clone(),
    ];
    let prefixes = |scope: &WritingScope, order: &[ChapterListEntry]| -> Vec<String> {
        (order.iter())
            .filter(|chapter| {
                scope.chapter_prefix(order, &chapter.chapter_id) == ChapterPrefix::Whole
            })
            .map(|chapter| chapter.chapter_id.clone())
            .collect()
    };
    let end = |id: &str, order: &[ChapterListEntry], text: &[ManuscriptBlock]| {
        point(id, InsertionPlace::ChapterEnd).writing_scope(order, text)
    };
    let text = blocks(&[("a", "十个字")]);
    let empty = blocks(&[("a", "")]);

    // The prologue comes first, the next Volume continues, and an empty Chapter has each one before it.
    assert_eq!(
        prefixes(&end("楔子", &order, &text), &order),
        Vec::<String>::new()
    );
    assert_eq!(prefixes(&end("第1章", &order, &text), &order), ["楔子"]);
    let scope = end("第2章", &order, &empty);
    assert_eq!(prefixes(&scope, &order), ["楔子", "第1章"]);
    assert!(matches!(scope, WritingScope::PermittedPrefix { .. }));
    // No text follows the last Chapter, and an empty last Chapter is no text that follows.
    assert!(matches!(
        end("尾声", &order, &text),
        WritingScope::NoLaterText { .. }
    ));
    let shorter = [prologue.clone(), first.clone(), second.clone()];
    assert!(matches!(
        end("第1章", &shorter, &text),
        WritingScope::NoLaterText { .. }
    ));

    // The prologue and the Chapter 1 change their places, and their addresses stay -1 and 1.
    let moved = [first, prologue, second, epilogue];
    assert_eq!(
        prefixes(&end("第1章", &moved, &text), &moved),
        Vec::<String>::new()
    );
    assert_eq!(prefixes(&end("楔子", &moved, &text), &moved), ["第1章"]);

    // No scope has a Chapter that the manuscript does not have.
    for scope in [
        end("楔子", &moved, &text),
        end("尾声", &moved, &text),
        WritingScope::WholeBookReview,
    ] {
        assert_eq!(
            scope.chapter_prefix(&moved, "other"),
            ChapterPrefix::Nothing,
            "{scope:?}"
        );
    }
}

#[test]
fn a_whole_book_review_reads_each_chapter_and_the_next_request_has_its_own_boundary() {
    let chapters = [chapter(1, "one", 1, 10), chapter(1, "two", 2, 10)];
    let text = blocks(&[("a", "雨停了。")]);
    let request = || point("one", caret("a", 2)).writing_scope(&chapters, &text);
    let earlier = request();
    let review = WritingScope::WholeBookReview;
    assert_eq!(review.insertion_point(), None);
    for chapter in &chapters {
        assert_eq!(
            review.chapter_prefix(&chapters, &chapter.chapter_id),
            ChapterPrefix::Whole
        );
    }
    assert_eq!(request(), earlier);
    assert_eq!(
        request().chapter_prefix(&chapters, "two"),
        ChapterPrefix::Nothing
    );
    for scope in [earlier, review] {
        let stored = serde_json::to_value(&scope).unwrap();
        assert_eq!(
            serde_json::from_value::<WritingScope>(stored).unwrap(),
            scope
        );
    }
}

#[test]
fn the_point_follows_the_edits_of_the_author() {
    let base = blocks(&[("a", "雨停了。"), ("b", "他走进门。"), ("c", "灯亮了。")]);
    let rows: [(&str, Text<'_>, (&str, u32)); 12] = [
        (
            "no change",
            &[("a", "雨停了。"), ("b", "他走进门。"), ("c", "灯亮了。")],
            ("b", 2),
        ),
        (
            "another Block",
            &[("a", "大雨停了。"), ("b", "他走进门。"), ("c", "灯")],
            ("b", 2),
        ),
        (
            "before the point",
            &[
                ("a", "雨停了。"),
                ("b", "后来他走进门。"),
                ("c", "灯亮了。"),
            ],
            ("b", 4),
        ),
        (
            "typed at the point",
            &[
                ("a", "雨停了。"),
                ("b", "他走慢慢地进门。"),
                ("c", "灯亮了。"),
            ],
            ("b", 5),
        ),
        (
            "after the point",
            &[("a", "雨停了。"), ("b", "他走进大门。"), ("c", "灯亮了。")],
            ("b", 2),
        ),
        (
            "text around the point",
            &[("a", "雨停了。"), ("b", "他跑出门。"), ("c", "灯亮了。")],
            ("b", 1),
        ),
        (
            "Enter at the point",
            &[
                ("a", "雨停了。"),
                ("b", "他走"),
                ("n", "进门。"),
                ("c", "灯亮了。"),
            ],
            ("n", 0),
        ),
        (
            "Enter before the point",
            &[
                ("a", "雨停了。"),
                ("b", "他"),
                ("n", "走进门。"),
                ("c", "灯亮了。"),
            ],
            ("n", 1),
        ),
        (
            "a join with the Block before",
            &[("a", "雨停了。他走进门。"), ("c", "灯亮了。")],
            ("a", 6),
        ),
        (
            "the Block of the point left",
            &[("a", "雨停了。"), ("c", "灯亮了。")],
            ("a", 4),
        ),
        ("only a later Block stays", &[("c", "灯亮了。")], ("c", 0)),
        (
            "a moved Block",
            &[("b", "他走进门。"), ("a", "雨停了。"), ("c", "灯亮了。")],
            ("b", 2),
        ),
    ];
    for (name, head, (block_id, offset)) in rows {
        let followed = point("one", caret("b", 2)).follow(&base, "head", &blocks(head));
        assert_eq!(
            followed,
            Some(InsertionPoint {
                base_authoritative_revision_id: "head".to_owned(),
                ..point("one", caret(block_id, offset))
            }),
            "{name}"
        );
    }
    // The end of the Chapter stays the end, and a place that its base does not have has no answer.
    let end = point("one", InsertionPlace::ChapterEnd);
    assert_eq!(end.follow(&base, "base", &base), Some(end.clone()));
    for place in [caret("other", 0), caret("b", 6)] {
        assert_eq!(point("one", place).follow(&base, "base", &base), None);
    }
}

#[test]
fn no_later_block_comes_before_the_point_by_a_move() {
    let [a, b, c, d] = [
        ("a", "雨停了。"),
        ("b", "他走进门。"),
        ("c", "灯亮了。"),
        ("d", "门关了。"),
    ];
    let typed = ("n", "屋里没有人。");
    let rows: [(&str, Text<'_>, (&str, u32)); 5] = [
        ("a later Block to the point", &[a, b, d, c], ("b", 5)),
        ("the Block of the point", &[b, a, c, d], ("b", 5)),
        ("the Block of the point to the end", &[a, c, d, b], ("b", 5)),
        ("a new Block at the point", &[a, b, typed, d, c], ("n", 6)),
        (
            "a new Block after a moved one",
            &[a, b, d, typed, c],
            ("b", 5),
        ),
    ];
    let base = blocks(&[a, b, c, d]);
    for (name, head, (block_id, offset)) in rows {
        let followed = point("one", caret("b", 5)).follow(&base, "base", &blocks(head));
        assert_eq!(
            followed,
            Some(point("one", caret(block_id, offset))),
            "{name}"
        );
    }
}

#[test]
fn a_run_step_has_the_place_of_the_step_before_it() {
    let at = point("one", caret("a", 2));
    let bounded = WritingScope::PermittedPrefix {
        insertion_point: at.clone(),
    };
    let free = WritingScope::NoLaterText {
        insertion_point: at.clone(),
    };
    for (given, place) in [
        (GivenPlace::Request(Some(&at)), WritingPlace::At(at.clone())),
        (
            GivenPlace::Request(None),
            WritingPlace::At(point("now", InsertionPlace::ChapterEnd)),
        ),
        (
            GivenPlace::StepBefore(Some(&bounded)),
            WritingPlace::At(at.clone()),
        ),
        (
            GivenPlace::StepBefore(Some(&free)),
            WritingPlace::At(at.clone()),
        ),
        (
            GivenPlace::StepBefore(Some(&WritingScope::WholeBookReview)),
            WritingPlace::WholeBook,
        ),
        (
            GivenPlace::StepBefore(None),
            WritingPlace::At(point("now", InsertionPlace::ChapterEnd)),
        ),
    ] {
        assert_eq!(given.place(Some(("now", "base"))), Some(place), "{given:?}");
    }
    // The Current Chapter left the manuscript.
    let review = GivenPlace::StepBefore(Some(&WritingScope::WholeBookReview));
    assert_eq!(review.place(None), Some(WritingPlace::WholeBook));
    assert_eq!(GivenPlace::Request(None).place(None), None);
}

#[test]
fn an_answer_enters_only_work_with_a_scope_that_is_not_narrower() {
    let point = || point("one", InsertionPlace::ChapterEnd);
    let boundary = WritingScope::PermittedPrefix {
        insertion_point: point(),
    };
    let no_later_text = WritingScope::NoLaterText {
        insertion_point: point(),
    };
    let review = WritingScope::WholeBookReview;
    let answers = [Some(&boundary), Some(&no_later_text), Some(&review), None];
    for (work, admitted) in [
        (&boundary, [true, false, false, false]),
        (&no_later_text, [true, true, false, false]),
        (&review, [true; 4]),
    ] {
        assert_eq!(
            answers.map(|answer| work.admits_answer(answer)),
            admitted,
            "{work:?}"
        );
    }
}
