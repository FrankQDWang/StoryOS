use serde_json::json;

use super::{
    PlaceChoice, PlaceReason, PlaceSide, ReplacementRule, ReplacementSuggestion, SearchChoice,
    block_text_digest, search_choices, sentence_of,
};
use crate::ReadableChapter;
use crate::propose_replacement::tests::{admitted, certain, chapters, judged};

const FIRST: &str = "小舟说，小舟靠岸了，小舟笑了。";

/// 林舟 has no doubt. The first Block has 小舟 one time on each side.
fn suggestion() -> ReplacementSuggestion {
    let at_call = chapters(&[&[FIRST, "林舟来了，林舟走了。"]]);
    let pairs = json!([
        certain("林舟", "林晚"),
        judged(
            "小舟",
            "小晚",
            [&["1-1:1"], &["1-1:2 说的是船"], &["1-1:3 都说得通"]]
        ),
    ]);
    admitted(pairs, &at_call).unwrap()
}

fn choice(block_id: &str, text: &str, (pair, start): (usize, usize), change: bool) -> PlaceChoice {
    PlaceChoice {
        block_id: block_id.to_owned(),
        text_digest: block_text_digest(text),
        place: crate::PairMatch { pair, start },
        change,
    }
}

/// Each place: its Block, its side, its reason, and whether the author chose the side.
fn sides(present: &[ReadableChapter], choices: &[PlaceChoice]) -> Vec<String> {
    let suggestion = suggestion();
    let rule = ReplacementRule::new(&suggestion, choices);
    (present.iter().flat_map(|chapter| &chapter.blocks))
        .flat_map(|block| {
            let places = rule.places(&block.block_id, &block.text);
            places.into_iter().map(move |at| (block, at))
        })
        .map(|(block, at)| {
            let reason = match &at.reason {
                Some(PlaceReason::Assistant(reason)) => reason,
                Some(PlaceReason::LaterText) => "later",
                Some(PlaceReason::AfterCaret) => "after the caret",
                None => "-",
            };
            let side = match at.side {
                PlaceSide::Change => "change",
                PlaceSide::Keep => "keep",
                PlaceSide::Unsure => "unsure",
            };
            let chosen = if at.chosen { " chosen" } else { "" };
            format!("{} {side} {reason}{chosen}", block.block_id)
        })
        .collect()
}

/// Case 7: a name without doubt changes at each place of the present text. Case 8: 小舟 in a new
/// paragraph, or in a paragraph that changed after the call, is for the author to decide. When the
/// exact text comes back, its results come back.
#[test]
fn a_later_text_changes_only_a_name_without_doubt() {
    let at_call = ["1-1 change -", "1-1 keep 说的是船", "1-1 unsure 都说得通"];
    let second = "林舟来了，林舟走了。";
    let edited = format!("{FIRST}雨停了。");
    assert_eq!(
        [
            sides(&chapters(&[&[FIRST, "林舟。"], &["林舟和小舟。"]]), &[]),
            sides(&chapters(&[&[&edited, second]]), &[]),
            sides(&chapters(&[&[FIRST, second]]), &[]),
        ],
        [
            [
                &at_call[..],
                &["1-2 change -", "2-1 change -", "2-1 unsure later"]
            ]
            .concat(),
            [&["1-1 unsure later"; 3][..], &["1-2 change -"; 2]].concat(),
            [&at_call[..], &["1-2 change -"; 2]].concat(),
        ]
    );
}

/// Case 9: the author moves a place to the other side, and the reason of the assistant stays.
#[test]
fn a_choice_of_the_author_comes_before_the_result() {
    let present = chapters(&[&[FIRST, "林舟来了，林舟走了。"]]);
    let second = "林舟来了，林舟走了。";
    let choices = [
        choice("1-1", FIRST, (1, 0), /*change*/ false),
        choice("1-1", FIRST, (1, 12), /*change*/ true),
        choice("1-1", FIRST, (1, 30), /*change*/ true),
        choice("1-2", second, (0, 0), /*change*/ false),
    ];
    assert_eq!(
        sides(&present, &choices),
        [
            "1-1 keep - chosen",
            "1-1 change 说的是船 chosen",
            "1-1 change 都说得通 chosen",
            "1-2 keep - chosen",
            "1-2 change -",
        ]
    );
}

/// A choice is for one exact text. When the author kept a place of a name without doubt and then
/// edits the paragraph, no place of this name in it changes by itself.
#[test]
fn a_choice_ends_with_the_text_that_the_author_saw() {
    let edited = "林舟来了，林舟又走了。";
    let present = chapters(&[&["没有。", edited], &["林舟。"]]);
    let before = "林舟来了，林舟走了。";
    let kept = choice("1-2", before, (0, 0), /*change*/ false);
    let changed = choice("1-2", before, (0, 0), /*change*/ true);
    let again = choice("1-2", edited, (0, 15), /*change*/ true);
    assert_eq!(
        [
            sides(&present, std::slice::from_ref(&kept)),
            sides(&present, &[changed]),
            sides(&present, &[kept, again]),
        ],
        [
            ["1-2 unsure later", "1-2 unsure later", "2-1 change -"],
            ["1-2 change -", "1-2 change -", "2-1 change -"],
            [
                "1-2 unsure later",
                "1-2 change later chosen",
                "2-1 change -"
            ],
        ]
    );
}

/// The choices of a search: the last one for each place counts, one for a place that the text does not have
/// changes nothing, and one for an earlier text keeps each place of its Block.
#[test]
fn the_choices_of_a_search_name_the_places_of_the_present_text() {
    let pair = crate::ReplacementPair {
        text: "小舟".to_owned(),
        replacement: "小晚".to_owned(),
    };
    let sides = |present: &str, choices: &[(&str, usize, bool)]| {
        let choices: Vec<_> = (choices.iter())
            .map(|&(text, place, change)| SearchChoice {
                block_id: "b1".to_owned(),
                text_digest: block_text_digest(text),
                place,
                change,
            })
            .collect();
        let recorded = search_choices(&pair, &choices, |id| (id == "b1").then_some(present));
        let suggestion = ReplacementSuggestion::of_search(pair.clone());
        let rule = ReplacementRule::new(&suggestion, recorded.iter().map(|one| &one.choice));
        (rule.places("b1", present).into_iter())
            .map(|place| (place.side, place.chosen))
            .collect::<Vec<_>>()
    };
    let (change, keep) = ((PlaceSide::Change, false), (PlaceSide::Keep, true));
    let edited = format!("{FIRST}雨停了。");
    assert_eq!(
        [
            sides(FIRST, &[(FIRST, 1, false)]),
            sides(FIRST, &[(FIRST, 1, false), (FIRST, 1, true)]),
            sides(FIRST, &[(FIRST, 3, false), ("another text", 0, true)]),
            sides(&edited, &[(FIRST, 1, false)]),
            // The choice of one place takes no choice of another place away, also after an edit.
            sides(
                &edited,
                &[(FIRST, 1, false), (FIRST, 2, false), (FIRST, 2, true)]
            ),
            sides(&edited, &[(FIRST, 1, false), (FIRST, 1, true)]),
        ],
        [
            vec![change, keep, change],
            vec![change, (PlaceSide::Change, true), change],
            vec![change; 3],
            vec![(PlaceSide::Unsure, false); 3],
            vec![(PlaceSide::Unsure, false); 3],
            vec![change; 3],
        ]
    );
}

/// The record keeps each field in the store.
#[test]
fn the_record_of_the_call_comes_back_from_the_store() {
    let suggestion = suggestion();
    let stored = serde_json::to_value(&suggestion).unwrap();
    assert_eq!(
        (&stored["pairs"][0], &stored["judged"][0]["results"][1]),
        (
            &json!({"text": "林舟", "replacement": "林晚", "doubt": false, "count": 2}),
            &json!({"pair": 1, "start": 12, "side": "keep", "reason": "说的是船"}),
        )
    );
    assert_eq!(
        serde_json::from_value::<ReplacementSuggestion>(stored).unwrap(),
        suggestion
    );
}

/// A place shows its complete sentence, and words across two sentences show the two.
#[test]
fn a_place_shows_its_complete_sentence() {
    let text = "雨停了。“小舟，回来吃饭。”声音从坡上传下来。";
    let sentence = |words: &str| {
        let start = text.find(words).unwrap();
        let (from, to) = sentence_of(text, start, start + words.len());
        &text[from..to]
    };
    assert_eq!(
        [
            sentence("小舟"),
            sentence("雨停"),
            sentence("坡上"),
            sentence("饭。”声音")
        ],
        [
            "“小舟，回来吃饭。”",
            "雨停了。",
            "声音从坡上传下来。",
            "“小舟，回来吃饭。”声音从坡上传下来。",
        ]
    );
}
