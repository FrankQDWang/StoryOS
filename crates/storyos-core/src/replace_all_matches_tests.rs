use std::collections::HashSet;

use super::{
    REPLACEMENT_TEXT_MAX_UTF16, ReplaceAllMatches, ReplaceAllMatchesNoEffect,
    ReplaceAllMatchesOutcome, ReplaceAllMatchesRefusal, ReplaceAllMatchesResult,
    ReplacementChapter, replace_all_matches, replacement_texts_are_valid,
};
use crate::{FirstLine, ManuscriptBlock, ManuscriptBlockKind, TransitionOutcome};

fn paragraph(id: &str, text: &str) -> ManuscriptBlock {
    ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        block_kind: ManuscriptBlockKind::Paragraph,
        text: text.to_owned(),
        first_line: None,
    }
}

fn replace(
    text: &str,
    replacement: &str,
    chapters: &[&[ManuscriptBlock]],
    suggested: &[&str],
) -> ReplaceAllMatchesResult {
    replace_all_matches(ReplaceAllMatches {
        text: text.to_owned(),
        replacement: replacement.to_owned(),
        chapters: (chapters.iter().enumerate())
            .map(|(index, blocks)| ReplacementChapter {
                chapter_id: format!("chapter-{index}"),
                revision_id: format!("revision-{index}"),
                blocks: blocks.to_vec(),
            })
            .collect(),
        suggested_block_ids: suggested
            .iter()
            .map(|id| (*id).to_owned())
            .collect::<HashSet<_>>(),
    })
}

/// The count, and the texts of each changed Chapter.
fn applied(outcome: ReplaceAllMatchesOutcome) -> (u64, Vec<(String, Vec<String>)>) {
    let TransitionOutcome::Applied(applied) = outcome else {
        panic!("the replacement did not apply: {outcome:?}");
    };
    let chapters = (applied.chapters.into_iter())
        .map(|chapter| {
            let texts = chapter.text.blocks.into_iter().map(|block| block.text);
            (chapter.chapter_id, texts.collect())
        })
        .collect();
    (applied.replaced_count, chapters)
}

fn chapter(index: usize, texts: &[&str]) -> (String, Vec<String>) {
    let texts = texts.iter().map(|text| (*text).to_owned()).collect();
    (format!("chapter-{index}"), texts)
}

#[test]
fn a_replacement_changes_each_match_of_each_chapter_one_time() {
    let manuscript: [&[ManuscriptBlock]; 3] = [
        &[paragraph("a", "林舟看林舟"), paragraph("b", "雨")],
        &[paragraph("c", "没有这个人")],
        &[paragraph("d", "他叫林舟"), paragraph("e", "林舟")],
    ];
    assert_eq!(
        applied(replace("林舟", "林舟远", &manuscript, &[]).outcome),
        (
            4,
            vec![
                chapter(0, &["林舟远看林舟远", "雨"]),
                chapter(2, &["他叫林舟远", "林舟远"]),
            ]
        )
    );
    // The search finds no match that overlaps an earlier one.
    let overlapping: [&[ManuscriptBlock]; 1] = [&[paragraph("a", "AAA")]];
    assert_eq!(
        applied(replace("AA", "B", &overlapping, &[]).outcome),
        (1, vec![chapter(0, &["BA"])])
    );
}

#[test]
fn a_replaced_block_keeps_its_identity_its_kind_and_its_first_line() {
    let heading = ManuscriptBlock {
        block_kind: ManuscriptBlockKind::Heading,
        ..paragraph("heading", "林舟")
    };
    let flush = ManuscriptBlock {
        first_line: Some(FirstLine::Flush),
        ..paragraph("flush", "林舟")
    };
    let empty = paragraph("empty", "");
    let blocks = [heading.clone(), flush.clone(), empty.clone()];
    let TransitionOutcome::Applied(applied) = replace("林舟", "", &[&blocks], &[]).outcome else {
        panic!("the replacement did not apply");
    };
    let emptied = |block: ManuscriptBlock| ManuscriptBlock {
        text: String::new(),
        ..block
    };
    assert_eq!(
        applied.chapters[0].text.blocks,
        [emptied(heading), emptied(flush), empty]
    );
}

#[test]
fn a_block_with_an_open_suggestion_keeps_its_text() {
    let manuscript: [&[ManuscriptBlock]; 2] = [
        &[paragraph("a", "林舟"), paragraph("b", "林舟")],
        &[paragraph("c", "林舟"), paragraph("d", "雨")],
    ];
    let part = replace("林舟", "江远", &manuscript, &["b", "c", "d"]);
    // The Block `d` has a suggestion and no match.
    assert_eq!(part.kept_block_ids, ["b", "c"]);
    assert_eq!(
        applied(part.outcome),
        (1, vec![chapter(0, &["江远", "林舟"])])
    );
    assert_eq!(
        replace("林舟", "江远", &manuscript, &["a", "b", "c"]),
        ReplaceAllMatchesResult {
            outcome: TransitionOutcome::NoEffect(ReplaceAllMatchesNoEffect::NoMatchReplaced),
            kept_block_ids: vec!["a".to_owned(), "b".to_owned(), "c".to_owned()],
            too_large_chapter_id: None,
        }
    );
}

#[test]
fn an_equal_text_and_a_text_with_no_match_have_no_effect() {
    let manuscript: [&[ManuscriptBlock]; 1] = [&[paragraph("a", "林舟")]];
    let no_effect = TransitionOutcome::NoEffect(ReplaceAllMatchesNoEffect::NoMatchReplaced);
    assert_eq!(
        [("林舟", "林舟"), ("江远", "林舟")].map(|(text, new)| replace(
            text,
            new,
            &manuscript,
            &[]
        )
        .outcome),
        [no_effect.clone(), no_effect]
    );
}

#[test]
fn one_chapter_that_the_store_does_not_hold_refuses_the_complete_replacement() {
    let long = "林".repeat(200_000);
    let manuscript: [&[ManuscriptBlock]; 2] = [&[paragraph("a", "林")], &[paragraph("b", &long)]];
    let result = replace("林", &"远".repeat(1000), &manuscript, &[]);
    assert_eq!(
        (result.outcome, result.too_large_chapter_id),
        (
            TransitionOutcome::Refused(ReplaceAllMatchesRefusal::ChapterTooLarge),
            Some("chapter-1".to_owned())
        )
    );
}

/// The length of the new texts is known before one of them is made. A paragraph that stays has no part in it.
#[test]
fn the_length_of_the_new_texts_is_known_before_the_texts() {
    let long = "林".repeat(200_000);
    let suggested = paragraph("suggested", &long);
    let small = paragraph("small", "林");
    let new = "远".repeat(1000);
    let count = |blocks: &[ManuscriptBlock], kept: &[&str]| {
        let kept = kept.iter().map(|id| (*id).to_owned()).collect();
        super::planned_length(blocks, "林", &new, &kept)
    };
    let blocks = [suggested, small];
    assert_eq!(count(&blocks, &["suggested"]), long.len() + new.len());
    assert_eq!(count(&blocks, &[]), 200_001 * new.len());
    let kept = replace("林", &new, &[&blocks], &["suggested"]);
    assert_eq!(applied(kept.outcome).0, 1);
}

#[test]
fn the_two_texts_are_one_line_of_the_search_limit() {
    let longest = "a".repeat(REPLACEMENT_TEXT_MAX_UTF16);
    let too_long = format!("{longest}a");
    let cases = [
        ("林舟", ""),
        (&longest, &longest),
        ("", "林舟"),
        (&too_long, ""),
        ("林舟", &too_long),
        ("林舟", "江\n远"),
        ("林舟", "江\0远"),
        ("林\0舟", "江远"),
    ];
    assert_eq!(
        cases.map(|(text, new)| replacement_texts_are_valid(text, new)),
        [true, true, false, false, false, false, false, false]
    );
}
