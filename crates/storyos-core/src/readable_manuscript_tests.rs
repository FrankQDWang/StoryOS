use super::ReadableManuscript;
use crate::{
    BlockRange, InsertionPlace, InsertionPoint, OpenCandidate, PassageTerms, ReadableBlock,
    ReadableChapter, TextPoint, ToolResultText, admit_chapter_read, admit_manuscript_search,
    current_passages, hybrid_search_result,
};

fn chapter(address: i64, blocks: &[&str]) -> ReadableChapter {
    ReadableChapter {
        chapter_id: format!("c{address}"),
        address,
        title: format!("章{address}"),
        revision_id: format!("r{address}"),
        blocks: (1..)
            .zip(blocks)
            .map(|(number, text)| ReadableBlock {
                block_id: format!("{address}-{number}"),
                text: (*text).to_owned(),
            })
            .collect(),
    }
}

/// The caret after `offset` UTF-16 code units of a Block of Chapter 2, or the end of that Chapter.
fn point(caret: Option<(&str, u32)>) -> InsertionPoint {
    InsertionPoint {
        chapter_id: "c2".to_owned(),
        base_authoritative_revision_id: "r2".to_owned(),
        place: match caret {
            Some((block, offset)) => InsertionPlace::Caret {
                point: TextPoint {
                    manuscript_block_id: block.to_owned(),
                    offset,
                },
            },
            None => InsertionPlace::ChapterEnd,
        },
    }
}

fn texts(manuscript: &ReadableManuscript) -> Vec<Vec<&str>> {
    (manuscript.chapters.iter())
        .map(|chapter| (chapter.blocks.iter()).map(|block| &*block.text).collect())
        .collect()
}

/// The text before the point stays. With no text after it, also the later empty Blocks and Chapters
/// stay, as in the Chapter list of a request with no later text.
#[test]
fn the_manuscript_before_a_point_has_no_text_after_it() {
    let full = [
        chapter(-1, &["序"]),
        chapter(2, &["一𠮷二", "三"]),
        chapter(3, &["四"]),
    ];
    let last = [
        chapter(1, &["序"]),
        chapter(2, &["一", ""]),
        chapter(3, &[""]),
    ];
    let cases: [(&[ReadableChapter], _, &[&[&str]], _); 7] = [
        (
            &full,
            Some(("2-1", 3)),
            &[&["序"], &["一𠮷"]],
            Some(("二", 1)),
        ),
        (&full, Some(("2-1", 4)), &[&["序"], &["一𠮷二"]], None),
        (
            &full,
            Some(("2-2", 0)),
            &[&["序"], &["一𠮷二", ""]],
            Some(("三", 2)),
        ),
        (&full, None, &[&["序"], &["一𠮷二", "三"]], None),
        (&full, Some(("gone", 0)), &[&["序"], &[]], None),
        (
            &last,
            Some(("2-1", 1)),
            &[&["序"], &["一", ""], &[""]],
            None,
        ),
        (&last, None, &[&["序"], &["一", ""], &[""]], None),
    ];
    for (chapters, caret, expected, rest) in cases {
        let manuscript = ReadableManuscript::before(&point(caret), chapters.to_vec());
        let hidden = (1..3).find_map(|block| {
            let has_block = (manuscript.chapters[1].blocks.len()) >= block;
            let rest = has_block.then(|| manuscript.hidden_rest(1, block - 1))??;
            Some((rest, block))
        });
        assert_eq!((texts(&manuscript), hidden), (nested(expected), rest));
    }
    let moved = InsertionPoint {
        chapter_id: "removed".to_owned(),
        ..point(None)
    };
    assert_eq!(
        ReadableManuscript::before(&moved, full.to_vec()),
        ReadableManuscript::default()
    );
}

fn nested<'a>(texts: &[&[&'a str]]) -> Vec<Vec<&'a str>> {
    texts.iter().map(|texts| texts.to_vec()).collect()
}

/// Each result shows the same part of the Block of the caret, and that Block is no complete read. The list
/// of complete Blocks is there although the read gives each Block that the call can read, because the
/// Chapter has more.
#[test]
fn a_result_with_a_block_in_part_names_it_as_no_complete_read() {
    let chapters = vec![chapter(2, &["林舟来了。", "林舟走了，林舟又回来。"])];
    let manuscript = ReadableManuscript::before(&point(Some(("2-2", 5))), chapters);
    let suggestion = |text: &str| OpenCandidate {
        chapter_id: "c2".to_owned(),
        manuscript_block_id: "2-2".to_owned(),
        base_authoritative_revision_id: "r2".to_owned(),
        proposal_id: "p".to_owned(),
        operation_id: "o".to_owned(),
        revision_id: "r".to_owned(),
        candidate_text: text.to_owned(),
    };
    let read = |candidates| {
        admit_chapter_read(&manuscript, 2, BlockRange::default(), candidates, "call-1").unwrap()
    };
    let terms = PassageTerms::new(&["林舟".to_owned()]).unwrap();
    let results = [
        read(vec![suggestion("他走了，林舟又回来。")]),
        // The rest of the Block is not in this suggestion, so no part of it is for this place.
        read(vec![suggestion("他走了，再没有回来。")]),
        admit_manuscript_search(&manuscript, "林舟", None, "call-1").unwrap(),
        hybrid_search_result(&current_passages(&manuscript), None, &terms, "call-1"),
    ];

    let blocks =
        |result: &ToolResultText| result.text[result.text.find("[block").unwrap()..].to_owned();
    let first = "[block 1] [block_id: 2-1]\n林舟来了。";
    let part = "only the text before the place of the author";
    assert_eq!(
        results.each_ref().map(blocks),
        [
            format!(
                "{first}\n[block 2: {part}] [block_id: 2-2]\n林舟走了，\n(open suggestion)\n他走了，"
            ),
            format!("{first}\n[block 2: {part}] [block_id: 2-2]\n林舟走了，"),
            format!(
                "[block 1: 1 match] [block_id: 2-1]\n林舟来了。\n\
                 [block 2: 1 match, {part}] [block_id: 2-2]\n林舟走了，"
            ),
            format!("{first}\n[block 2: {part}] [block_id: 2-2]\n林舟走了，"),
        ]
    );
    for result in &results {
        let shown = &result.shown_chapters[0];
        let partial = &result.unshown_blocks.partial[0];
        assert_eq!(
            (&shown.read_blocks, partial.block, partial.chars),
            (&Some(vec!["2-1".to_owned()]), 2, 5)
        );
    }
}

/// The hidden text changes neither the passages nor the ones that a vector row can name. An earlier passage
/// of the Chapter of the caret keeps its vector, and only the last one has none.
#[test]
fn the_cut_before_a_caret_does_not_depend_on_the_text_after_it() {
    let (long, longer) = ("雨。".repeat(390), "风。".repeat(1_000));
    let hidden = ["", "灯", &"灯。".repeat(900)];
    for (block, offset) in [("2-2", 780), ("2-3", 4), ("2-3", 1_700)] {
        let cut = |rest: &str, later: &[&str]| {
            let mut blocks = vec![&*long, &*long, &*longer, "尾"];
            let changed = match block {
                "2-2" => format!("{long}{rest}"),
                _ => format!("{}{rest}", "风。".repeat(offset / 2)),
            };
            blocks[if block == "2-2" { 1 } else { 2 }] = &changed;
            let chapters = vec![
                chapter(1, &["序。"]),
                chapter(2, &blocks),
                chapter(3, later),
            ];
            let caret = point(Some((block, offset as u32)));
            current_passages(&ReadableManuscript::before(&caret, chapters))
        };
        let first = cut(hidden[0], &["灯。"]);
        let with_vector: Vec<_> = (first.iter())
            .map(|chapter| (chapter.passages.len(), chapter.with_vector().count()))
            .collect();
        let count = match offset {
            780 | 4 => 2,
            _ => 5,
        };
        assert_eq!(
            with_vector,
            [(1, 1), (count, count - 1)],
            "{block} {offset}"
        );
        for rest in hidden {
            let text_of = |chapters: &[crate::ChapterPassages]| -> Vec<Vec<(String, bool)>> {
                (chapters.iter())
                    .map(|chapter| {
                        (chapter.passages.iter().enumerate())
                            .map(|(index, passage)| {
                                let vector = chapter.with_vector().any(|(at, _)| at == index);
                                (passage.text.clone(), vector)
                            })
                            .collect()
                    })
                    .collect()
            };
            assert_eq!(text_of(&cut(rest, &[rest])), text_of(&first), "{block}");
        }
    }
}
