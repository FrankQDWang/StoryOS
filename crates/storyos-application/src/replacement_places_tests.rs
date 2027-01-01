use std::collections::HashSet;

use storyos_core::{
    JudgedBlock, PairMatch, PlaceChoice, PlaceResult, PlaceSide, ReadableBlock, ReadableChapter,
    RecordedChoice, ReplacementCardState, ReplacementPair, ReplacementSuggestion, SuggestedPair,
    block_text_digest,
};

use super::{PlacesManuscript, ShownReason, replacement_places_page};

const RIVER: &str = "天黑了。𠮷小舟推门进来！雨停了。";
const BOAT: &str = "河里有一条小舟。";

fn chapter(chapter_id: &str, blocks: &[(&str, &str)]) -> ReadableChapter {
    ReadableChapter {
        chapter_id: chapter_id.to_owned(),
        address: 1,
        title: String::new(),
        revision_id: String::new(),
        blocks: (blocks.iter())
            .map(|(block_id, text)| ReadableBlock {
                block_id: (*block_id).to_owned(),
                text: (*text).to_owned(),
            })
            .collect(),
    }
}

fn judged(block_id: &str, text: &str, side: PlaceSide, reason: Option<&str>) -> JudgedBlock {
    JudgedBlock {
        block_id: block_id.to_owned(),
        text_digest: block_text_digest(text),
        results: vec![PlaceResult {
            place: PairMatch {
                pair: 0,
                start: text.find("小舟").unwrap(),
            },
            side,
            reason: reason.map(str::to_owned),
            after_caret: false,
        }],
    }
}

fn suggestion() -> ReplacementSuggestion {
    ReplacementSuggestion {
        summary: String::new(),
        pairs: vec![SuggestedPair {
            pair: ReplacementPair {
                text: "小舟".to_owned(),
                replacement: "小晚".to_owned(),
            },
            doubt: true,
            count: 1,
        }],
        judged: vec![
            judged("b1", RIVER, PlaceSide::Change, None),
            judged("b2", BOAT, PlaceSide::Keep, Some("这里是船")),
        ],
        revision_ids: vec![],
    }
}

fn ids(ids: &[&str]) -> HashSet<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

/// One row for each place: its Block, its side, its reason, whether the author chose it, its words, and
/// its sentence.
fn rows(
    state: ReplacementCardState,
    choices: &[RecordedChoice],
) -> Vec<(String, PlaceSide, Option<ShownReason>, bool, String, String)> {
    let chapters = [
        chapter("c1", &[("b1", RIVER), ("b0", "没有。"), ("b2", BOAT)]),
        chapter("c2", &[]),
        chapter("c3", &[("b3", "小舟走了。"), ("b4", "小舟来了。")]),
    ];
    let page = replacement_places_page(
        &suggestion(),
        state,
        choices,
        &PlacesManuscript {
            chapters: &chapters,
            held_block_ids: &ids(&["b2"]),
            earlier_block_ids: &ids(&["b1", "b2", "b3"]),
        },
    );
    let mut rows = Vec::new();
    for block in page.chapters.into_iter().flat_map(|chapter| chapter.blocks) {
        assert_eq!(block.held, block.manuscript_block_id == "b2");
        let text: Vec<u16> = block.text.encode_utf16().collect();
        let part = |from: usize, to: usize| String::from_utf16(&text[from..to]).unwrap();
        for place in block.places {
            rows.push((
                block.manuscript_block_id.clone(),
                place.side,
                place.reason,
                place.chosen,
                part(place.start, place.end),
                part(place.sentence_start, place.sentence_end),
            ));
        }
    }
    rows
}

/// Each place has its complete sentence, its side, and its reason. The positions count UTF-16 code
/// units, as the editor of the page does.
#[test]
fn each_place_has_its_sentence_its_side_and_its_reason() {
    let row = |block: &str, side, reason, sentence: &str| {
        let (words, sentence) = ("小舟".to_owned(), sentence.to_owned());
        (block.to_owned(), side, reason, false, words, sentence)
    };
    assert_eq!(
        rows(ReplacementCardState::Waiting, &[]),
        [
            row("b1", PlaceSide::Change, None, "𠮷小舟推门进来！"),
            row(
                "b2",
                PlaceSide::Keep,
                Some(ShownReason::Assistant("这里是船".to_owned())),
                BOAT
            ),
            row(
                "b3",
                PlaceSide::Unsure,
                Some(ShownReason::ParagraphChanged),
                "小舟走了。"
            ),
            row(
                "b4",
                PlaceSide::Unsure,
                Some(ShownReason::ParagraphNew),
                "小舟来了。"
            ),
        ]
    );
}

/// After a press only the paragraphs that it left wait, and after a refusal none.
#[test]
fn a_decided_suggestion_shows_only_the_places_that_wait() {
    let replaced = ReplacementCardState::Replaced {
        counts: vec![1],
        kept_block_ids: vec!["b2".to_owned()],
    };
    let choice = RecordedChoice {
        choice: PlaceChoice {
            block_id: "b2".to_owned(),
            text_digest: block_text_digest(BOAT),
            place: PairMatch {
                pair: 0,
                start: BOAT.find("小舟").unwrap(),
            },
            change: true,
        },
        number: 1,
        suggested: PlaceSide::Keep,
    };
    let left = rows(replaced, &[choice]);
    assert_eq!(
        (left.len(), left[0].0.as_str(), left[0].1, left[0].3),
        (1, "b2", PlaceSide::Change, true)
    );
    assert!(rows(ReplacementCardState::Refused, &[]).is_empty());
}
