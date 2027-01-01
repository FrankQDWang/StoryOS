use std::collections::HashSet;

use super::{
    REPLACEMENT_TEXT_MAX_UTF16, ReplaceAllMatches, ReplaceAllMatchesNoEffect,
    ReplaceAllMatchesOutcome, ReplaceAllMatchesRefusal, ReplaceAllMatchesResult,
    ReplacementChapter, replace_all_matches, replacement_texts_are_valid,
};
use crate::{
    DecidedSuggestion, FirstLine, JudgedBlock, ManuscriptBlock, ManuscriptBlockKind, PairMatch,
    PlaceChoice, PlaceResult, PlaceSide, RecordedChoice, ReplacementCardState, ReplacementPair,
    ReplacementSuggestion, SuggestedPair, TransitionOutcome, block_text_digest,
};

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
    let search = ReplacementSuggestion::of_search(ReplacementPair {
        text: text.to_owned(),
        replacement: replacement.to_owned(),
    });
    press(
        &search,
        &ReplacementCardState::Waiting,
        &[],
        chapters,
        suggested,
    )
}

/// One press of `suggestion` in the newest version of its turn.
fn press(
    suggestion: &ReplacementSuggestion,
    state: &ReplacementCardState,
    choices: &[RecordedChoice],
    chapters: &[&[ManuscriptBlock]],
    suggested: &[&str],
) -> ReplaceAllMatchesResult {
    replace_all_matches(ReplaceAllMatches {
        suggestion,
        decided: DecidedSuggestion {
            state,
            newest_version: true,
        },
        choices,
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
    (applied.pair_counts.iter().sum(), chapters)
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
    let pairs = [crate::ReplacementPair {
        text: "林".to_owned(),
        replacement: new.clone(),
    }];
    let blocks = [suggested, small];
    let length = |changed: &[usize]| {
        let changes: Vec<_> = (changed.iter())
            .map(|&index| (index, crate::pair_matches(&blocks[index].text, &pairs)))
            .collect();
        super::planned_length(&blocks, &pairs, &changes)
    };
    assert_eq!(length(&[1]), long.len() + new.len());
    assert_eq!(length(&[0, 1]), 200_001 * new.len());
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

const DOUBT: &str = "小舟说，小舟靠岸了，小舟笑了。";

/// 林舟 has no doubt. 小舟 has one place on each side in the Block `a`.
fn two_names() -> ReplacementSuggestion {
    let pair = |text: &str, replacement: &str, doubt| SuggestedPair {
        pair: ReplacementPair {
            text: text.to_owned(),
            replacement: replacement.to_owned(),
        },
        doubt,
        count: 0,
    };
    let sides = [PlaceSide::Change, PlaceSide::Keep, PlaceSide::Unsure];
    let starts = DOUBT.match_indices("小舟").map(|(start, _)| start);
    ReplacementSuggestion {
        summary: String::new(),
        pairs: vec![pair("林舟", "林晚", false), pair("小舟", "小晚", true)],
        judged: vec![JudgedBlock {
            block_id: "a".to_owned(),
            text_digest: block_text_digest(DOUBT),
            results: (starts.zip(sides))
                .map(|(start, side)| PlaceResult {
                    place: PairMatch { pair: 1, start },
                    side,
                    reason: None,
                    after_caret: false,
                })
                .collect(),
        }],
        revision_ids: Vec::new(),
    }
}

fn counts_and_texts(result: ReplaceAllMatchesResult) -> (Vec<u64>, Vec<String>) {
    let TransitionOutcome::Applied(applied) = result.outcome else {
        panic!("the press did not apply: {result:?}");
    };
    let blocks = (applied.chapters.into_iter()).flat_map(|chapter| chapter.text.blocks);
    (
        applied.pair_counts,
        blocks.map(|block| block.text).collect(),
    )
}

/// Case 2: a press changes the places of each name that change, and it counts each name. A place that
/// stays and a place with no side keep their text. Case 9: the choices of the author come first.
#[test]
fn a_press_of_a_suggestion_changes_only_the_places_that_change() {
    let manuscript: [&[ManuscriptBlock]; 1] =
        [&[paragraph("a", DOUBT), paragraph("b", "林舟和小舟，林舟。")]];
    let suggestion = two_names();
    let press = |choices: &[RecordedChoice]| {
        let waiting = ReplacementCardState::Waiting;
        counts_and_texts(press(&suggestion, &waiting, choices, &manuscript, &[]))
    };
    let choice = |place: usize, change| RecordedChoice {
        choice: PlaceChoice {
            block_id: "a".to_owned(),
            text_digest: block_text_digest(DOUBT),
            place: suggestion.judged[0].results[place].place,
            change,
        },
        number: u32::try_from(place).unwrap() + 1,
        suggested: suggestion.judged[0].results[place].side,
    };
    let names = "林晚和小舟，林晚。".to_owned();
    assert_eq!(
        [press(&[]), press(&[choice(0, false), choice(1, true)])],
        [
            (
                vec![2, 1],
                vec!["小晚说，小舟靠岸了，小舟笑了。".to_owned(), names.clone()]
            ),
            (
                vec![2, 1],
                vec!["小舟说，小晚靠岸了，小舟笑了。".to_owned(), names]
            ),
        ]
    );
}

/// Case 11: a paragraph with an open suggestion stays, and the next press changes only the paragraphs
/// that the last press left, also when an old name is in a new paragraph.
#[test]
fn the_next_press_changes_only_the_paragraphs_that_stayed() {
    let manuscript: [&[ManuscriptBlock]; 1] =
        [&[paragraph("b", "林舟。"), paragraph("c", "林舟来了。")]];
    let suggestion = two_names();
    let first = press(
        &suggestion,
        &ReplacementCardState::Waiting,
        &[],
        &manuscript,
        &["c"],
    );
    assert_eq!(first.kept_block_ids, ["c"]);
    assert_eq!(counts_and_texts(first).1, ["林晚。", "林舟来了。"]);
    let left = ReplacementCardState::Replaced {
        counts: vec![1, 0],
        kept_block_ids: vec!["c".to_owned()],
    };
    assert_eq!(
        counts_and_texts(press(&suggestion, &left, &[], &manuscript, &[])).1,
        ["林舟。", "林晚来了。"]
    );
}

/// Case 15: a refused suggestion, a complete one, and one of an earlier version of the turn change no
/// text.
#[test]
fn a_closed_suggestion_refuses_the_press() {
    let suggestion = two_names();
    let press = |state: ReplacementCardState, newest_version| {
        replace_all_matches(ReplaceAllMatches {
            suggestion: &suggestion,
            decided: DecidedSuggestion {
                state: &state,
                newest_version,
            },
            choices: &[],
            chapters: vec![ReplacementChapter {
                chapter_id: "chapter".to_owned(),
                revision_id: "revision".to_owned(),
                blocks: vec![paragraph("b", "林舟")],
            }],
            suggested_block_ids: HashSet::new(),
        })
        .outcome
    };
    let complete = ReplacementCardState::Replaced {
        counts: vec![1, 0],
        kept_block_ids: Vec::new(),
    };
    let closed = TransitionOutcome::Refused(ReplaceAllMatchesRefusal::SuggestionClosed);
    assert_eq!(
        [
            press(ReplacementCardState::Waiting, false),
            press(ReplacementCardState::Refused, true),
            press(complete, true),
        ],
        [closed.clone(), closed.clone(), closed]
    );
}
