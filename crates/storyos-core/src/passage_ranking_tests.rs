use super::*;
use crate::assemble_context::count_context_item_tokens;
use crate::{
    CONTEXT_ITEM_TOKEN_LIMIT, PASSAGE_CHARACTER_LIMIT, ShownChapter, ToolResultProjection,
};

fn terms(values: &[&str]) -> PassageTerms {
    let values: Vec<String> = values.iter().map(|value| (*value).to_owned()).collect();
    PassageTerms::new(&values).unwrap()
}

fn place(chapter: usize, passage: usize) -> PassagePlace {
    PassagePlace { chapter, passage }
}

/// A Chapter whose passages have the texts `texts`, one Block for each passage.
fn chapter(address: i64, title: &str, texts: &[&str]) -> ChapterPassages {
    ChapterPassages {
        chapter_id: format!("chapter-{title}"),
        address,
        title: title.to_owned(),
        revision_id: format!("revision-{title}"),
        passages: (texts.iter().enumerate())
            .map(|(index, text)| LocatedPassage {
                first_block: index + 1,
                last_block: index + 1,
                blocks: vec![block(&format!("b{}", index + 1), text)],
                part: false,
                text: (*text).to_owned(),
                digest: format!("sha256:{title}-{index}"),
            })
            .collect(),
    }
}

fn block(block_id: &str, text: &str) -> ReadableBlock {
    ReadableBlock {
        block_id: block_id.to_owned(),
        text: text.to_owned(),
    }
}

/// The token count of the `tool_result` item of the result `text` of the call `call-1`.
fn item_tokens(text: &str) -> u64 {
    count_context_item_tokens(&ToolResultProjection::Ok(text).continuation_text("call-1"))
}

#[test]
fn the_terms_have_no_repeated_term_and_stay_in_their_bounds() {
    let list = |values: &[&str]| {
        let values: Vec<String> = values.iter().map(|value| (*value).to_owned()).collect();
        PassageTerms::new(&values)
    };
    let eight: Vec<String> = (0..8).map(|index| format!("词{index}")).collect();
    let nine: Vec<String> = (0..9).map(|index| format!("词{index}")).collect();
    let longest = "潮".repeat(PASSAGE_TERM_MAX_CHARS);
    let above = "潮".repeat(PASSAGE_TERM_MAX_CHARS + 1);

    assert_eq!(
        (
            list(&["林雪", "渡口", "林雪"]).map(|terms| terms.as_slice().to_vec()),
            PassageTerms::new(&eight).is_ok(),
            PassageTerms::new(&nine),
            list(&[""]),
            list(&[&longest]).is_ok(),
            list(&[&above]),
            list(&[]).map(|terms| terms.as_slice().len()),
        ),
        (
            Ok(vec!["林雪".to_owned(), "渡口".to_owned()]),
            true,
            Err(PassageTermsRefusal::TooMany),
            Err(PassageTermsRefusal::Empty),
            true,
            Err(PassageTermsRefusal::TooLong),
            Ok(0),
        )
    );
}

/// The numbers and the Blocks of a passage come from the current cut: a scene separator has a
/// number and is in no passage, and each part of a Block above the passage limit is a part.
#[test]
fn each_passage_has_its_blocks_and_the_numbers_of_its_first_and_last_block() {
    let long = "长".repeat(PASSAGE_CHARACTER_LIMIT + 1);
    let chapters = [ReadableChapter {
        chapter_id: "chapter-1".to_owned(),
        address: 1,
        title: "渡口".to_owned(),
        revision_id: "revision-1".to_owned(),
        blocks: vec![
            block("b1", "潮水退去。"),
            block("b2", "灯塔亮了。"),
            block("b3", "＊＊＊"),
            block("b4", "林雪回到渡口。"),
            block("b5", &long),
        ],
    }];

    let passages = current_passages(&chapters);

    let shape: Vec<(usize, usize, &str)> = (passages[0].passages.iter())
        .map(|passage| {
            (
                passage.first_block,
                passage.last_block,
                passage.text.as_str(),
            )
        })
        .collect();
    let blocks: Vec<(Vec<ReadableBlock>, bool)> = (passages[0].passages.iter())
        .map(|passage| (passage.blocks.clone(), passage.part))
        .collect();
    let (head, tail) = long.split_at(PASSAGE_CHARACTER_LIMIT * "长".len());
    assert_eq!(
        (passages[0].revision_id.as_str(), shape),
        (
            "revision-1",
            vec![
                (1, 2, "潮水退去。\n灯塔亮了。"),
                (4, 4, "林雪回到渡口。"),
                (5, 5, head),
                (5, 5, tail)
            ]
        )
    );
    assert_eq!(
        blocks,
        [
            (
                vec![block("b1", "潮水退去。"), block("b2", "灯塔亮了。")],
                false
            ),
            (vec![block("b4", "林雪回到渡口。")], false),
            (vec![block("b5", head)], true),
            (vec![block("b5", tail)], true),
        ]
    );
    assert_eq!(
        passages[0].passages[1].digest,
        crate::cut_passages(&[PassageBlock {
            block_id: "b4",
            text: "林雪回到渡口。"
        }])[0]
            .digest
    );
}

/// More different terms go first, then more matches, then the Chapter order, then the position
/// in the Chapter. A passage with no term is not in the list, and no term gives no list.
#[test]
fn the_exact_term_list_orders_by_terms_then_matches_then_manuscript_order() {
    let chapters = [
        chapter(
            1,
            "一",
            &["林雪走过渡口。", "风很大。", "林雪，林雪，林雪。"],
        ),
        chapter(2, "二", &["林雪在渡口等船。", "渡口没有人。", "林雪。"]),
    ];

    let list = exact_term_list(&chapters, &terms(&["林雪", "渡口"]));

    assert_eq!(
        list,
        [
            place(0, 0),
            place(1, 0),
            place(0, 2),
            place(1, 1),
            place(1, 2),
        ]
    );
    assert_eq!(
        exact_term_list(&chapters, &terms(&[])),
        Vec::<PassagePlace>::new()
    );
}

#[test]
fn each_list_has_at_most_the_list_limit() {
    let texts = vec!["灯塔"; PASSAGE_LIST_LIMIT + 1];
    let chapters = [chapter(1, "一", &texts)];
    let nearest: Vec<NearestPassage> = (0..=PASSAGE_LIST_LIMIT)
        .map(|index| NearestPassage {
            chapter_id: "chapter-一".to_owned(),
            passage_digest: format!("sha256:一-{index}"),
        })
        .collect();

    assert_eq!(
        (
            exact_term_list(&chapters, &terms(&["灯塔"])).len(),
            vector_list(&chapters, &nearest).len(),
        ),
        (PASSAGE_LIST_LIMIT, PASSAGE_LIST_LIMIT)
    );
}

/// A row of a Chapter that is not live, a row whose digest is not a current passage, and a second
/// row of one passage are not in the vector list. The other rows keep their distance order.
#[test]
fn the_vector_list_keeps_only_the_rows_of_current_passages() {
    let chapters = [chapter(1, "一", &["甲", "乙"]), chapter(2, "二", &["丙"])];
    let row = |chapter: &str, digest: &str| NearestPassage {
        chapter_id: format!("chapter-{chapter}"),
        passage_digest: format!("sha256:{digest}"),
    };

    let list = vector_list(
        &chapters,
        &[
            row("二", "二-0"),
            row("三", "三-0"),
            row("一", "一-9"),
            row("一", "一-1"),
            row("二", "二-0"),
        ],
    );

    assert_eq!(list, [place(1, 0), place(0, 1)]);
}

/// The score is the sum of `1 / (60 + rank)` over the lists that hold the passage. A passage in
/// the two lists goes first. Two passages with equal scores go in manuscript order. The result
/// has at most the result limit.
#[test]
fn the_fusion_sums_the_reciprocal_ranks_and_keeps_manuscript_order_for_equal_scores() {
    let exact = [place(1, 0), place(0, 3), place(0, 1)];
    let vector = [place(0, 2), place(0, 1)];

    let fused = fuse_passage_lists([&exact, &vector]);

    // (0, 1): 1/63 + 1/62. (1, 0) and (0, 2): 1/61 each, in manuscript order. (0, 3): 1/62.
    assert_eq!(fused, [place(0, 1), place(0, 2), place(1, 0), place(0, 3)]);
    let many: Vec<PassagePlace> = (0..20).map(|index| place(0, index)).collect();
    assert_eq!(fuse_passage_lists([&many, &[]]), many);
    assert_eq!(fuse_passage_lists([&[], &[]]), Vec::<PassagePlace>::new());
}

/// Two exactly equal scores go in manuscript order (#1696). The ranks 6 and 39 and the ranks 12
/// and 28 both give 5/198, but their floating-point sums are not equal. The passage that is first
/// in the manuscript is first in the result.
#[test]
fn two_exactly_equal_scores_go_in_manuscript_order() {
    let (first, second) = (place(0, 0), place(0, 1));
    let filler = |chapter: usize| (0..40).map(move |passage| place(chapter, passage));
    let mut exact: Vec<PassagePlace> = filler(1).take(11).collect();
    exact[5] = second;
    exact.push(first);
    let mut vector: Vec<PassagePlace> = filler(2).take(39).collect();
    vector[27] = first;
    vector[38] = second;

    assert_eq!(fuse_passage_lists([&exact, &vector])[..2], [first, second]);
}

/// The line after the header of each result.
const LIMIT: &str = "[A result has at most 8 passages. It is no complete list: it does not prove \
                     that a text is absent, and it gives no count. To find each place of an exact \
                     text, use search_manuscript.]";

/// One header line, the line of the limit, then each passage with the line of its Chapter and its Revision, and each
/// Block of the passage with its number, its Block ID, and its current text. A part of a long
/// Block says that it is a part. No rank and no score is in the text.
#[test]
fn the_result_has_one_header_and_the_chapter_line_and_blocks_of_each_passage() {
    let mut chapters = [
        chapter(1, "一", &["潮水退去。\n灯塔亮了。"]),
        chapter(2, "二", &["林雪。", "长长"]),
    ];
    chapters[0].passages[0].last_block = 2;
    chapters[0].passages[0].blocks = vec![block("b1", "潮水退去。"), block("b2", "灯塔亮了。")];
    chapters[1].passages[1].part = true;
    let ranked = [place(1, 0), place(0, 0), place(1, 1)];

    let result = admit_passage_ranking(&chapters, &ranked, &terms(&["林雪"]), None, "call-1");
    let empty = admit_passage_ranking(&chapters, &[], &terms(&[]), None, "call-1");

    assert_eq!(
        result.text,
        "{\"passages\":3,\"passages_returned\":3,\"terms\":[\"林雪\"]}\n[A result has at most 8 passages. It is no \
         complete list: it does not prove that a text is absent, and it gives no count. To find \
         each place of an exact text, use search_manuscript.]\n\
         {\"chapter\":2,\"chapter_id\":\"chapter-二\",\"revision_id\":\"revision-二\",\
         \"title\":\"二\"}\n[block 1] [block_id: b1]\n林雪。\n\
         {\"chapter\":1,\"chapter_id\":\"chapter-一\",\"revision_id\":\"revision-一\",\
         \"title\":\"一\"}\n[block 1] [block_id: b1]\n潮水退去。\n[block 2] [block_id: b2]\n灯塔亮了。\n\
         {\"chapter\":2,\"chapter_id\":\"chapter-二\",\"revision_id\":\"revision-二\",\
         \"title\":\"二\"}\n[block 2: a part of the Block] [block_id: b2]\n长长"
    );
    assert_eq!(
        empty.text,
        format!("{{\"passages\":0,\"passages_returned\":0,\"terms\":[]}}\n{LIMIT}\n{NO_PASSAGE}")
    );
}

/// ADR 0052: the result keeps whole passages in rank order while its item
/// fits the limit. The first passage that does not fit ends the result with one line. A first
/// passage that does not fit with that line is the only passage, and the bounded projection cuts
/// it.
#[test]
fn the_result_keeps_whole_passages_while_its_item_fits_the_limit() {
    let header = |returned: usize| {
        format!(
            "{{\"passages\":2,\"passages_returned\":{returned},\"terms\":[]}}\n{LIMIT}\n\
             {{\"chapter\":1,\"chapter_id\":\"chapter-一\",\"revision_id\":\"revision-一\",\
             \"title\":\"一\"}}\n[block 1] [block_id: b1]\n"
        )
    };
    let second_line = "\n{\"chapter\":1,\"chapter_id\":\"chapter-一\",\"revision_id\":\"revision-一\",\
         \"title\":\"一\"}\n[block 2] [block_id: b2]\n";
    // Each `<` costs four counted tokens after the escape.
    let filler = |tokens: u64| "<".repeat(usize::try_from(tokens / 4).unwrap());
    let result = |first: &str, second: &str| {
        admit_passage_ranking(
            &[chapter(1, "一", &[first, second])],
            &[place(0, 0), place(0, 1)],
            &terms(&[]),
            None,
            "call-1",
        )
        .text
    };
    let two = item_tokens(&format!("{}{second_line}", header(2)));
    let first = filler(16_000);
    let room = CONTEXT_ITEM_TOKEN_LIMIT - two - 16_000;
    let at_limit = filler(room - room % 4);
    let exact = result(&first, &at_limit);
    let cut = result(&first, &format!("{at_limit}<<<<"));
    let more = "\n[This result does not have the other 1 passages. Read the Blocks near a passage \
                with read_chapter.]";
    let fills = filler(CONTEXT_ITEM_TOKEN_LIMIT - item_tokens(&header(1)));
    let alone = result(&fills, "林");
    let projected =
        ToolResultProjection::Ok(&alone).bounded_text("call-1", CONTEXT_ITEM_TOKEN_LIMIT);

    assert_eq!(
        (
            exact == format!("{}{first}{second_line}{at_limit}", header(2)),
            item_tokens(&exact) <= CONTEXT_ITEM_TOKEN_LIMIT,
            item_tokens(&exact) + 4 > CONTEXT_ITEM_TOKEN_LIMIT,
            cut == format!("{}{first}{more}", header(1)),
            item_tokens(&cut) <= CONTEXT_ITEM_TOKEN_LIMIT,
            alone == format!("{}{fills}{more}", header(1)),
            projected.kept_result_tokens.is_some(),
            count_context_item_tokens(&projected.text) <= CONTEXT_ITEM_TOKEN_LIMIT,
        ),
        (true, true, true, true, true, true, true, true)
    );
}

/// ADR 0117: the result names, once each and in rank order, the Chapters of the passages that it
/// shows, with their revisions and these Blocks. A passage that the item limit cuts off adds no
/// Chapter.
#[test]
fn the_result_names_the_chapter_revision_of_each_passage_that_it_shows() {
    let fills = "<".repeat(usize::try_from(CONTEXT_ITEM_TOKEN_LIMIT).unwrap());
    let chapters = [
        chapter(1, "一", &["潮水退去。", "风很大。"]),
        chapter(2, "二", &["林雪。"]),
        chapter(3, "三", &[&fills]),
    ];
    let shown = |title: &str, blocks: &[&str]| ShownChapter {
        chapter_id: format!("chapter-{title}"),
        revision_id: format!("revision-{title}"),
        open_candidates: None,
        read_blocks: Some(blocks.iter().map(|block| (*block).to_owned()).collect()),
    };
    let result = |ranked: &[PassagePlace]| {
        admit_passage_ranking(&chapters, ranked, &terms(&[]), None, "call-1").shown_chapters
    };

    assert_eq!(
        (
            result(&[place(1, 0), place(0, 1), place(0, 0)]),
            result(&[place(2, 0), place(1, 0)]),
            result(&[]),
        ),
        (
            vec![shown("二", &["b1"]), shown("一", &["b2", "b1"])],
            vec![shown("三", &["b1"])],
            vec![]
        )
    );
    // The first Block is above the passage limit, so each passage of it is a part, and no read of it.
    let long = "潮".repeat(crate::PASSAGE_CHARACTER_LIMIT + 1);
    let cut = current_passages(&[ReadableChapter {
        chapter_id: "chapter-一".to_owned(),
        address: 1,
        title: "一".to_owned(),
        revision_id: "revision-一".to_owned(),
        blocks: vec![block("b1", &long), block("b2", "风很大。")],
    }]);
    let parts: Vec<bool> = (cut[0].passages.iter())
        .map(|passage| passage.part)
        .collect();
    let result = |ranked: &[PassagePlace]| {
        admit_passage_ranking(&cut, ranked, &terms(&[]), None, "call-1").shown_chapters
    };
    assert_eq!(
        (
            parts,
            result(&[place(0, 0)]),
            result(&[place(0, 0), place(0, 2)])
        ),
        (
            vec![true, true, false],
            vec![shown("一", &[])],
            vec![shown("一", &["b2"])]
        )
    );
}
