use super::{
    EarlierReplacement, RecordedChoice, ReplacementCardState, ReplacementDecision,
    assemble_earlier_replacement, counts_with_choices, last_choices, replacement_card_state,
};
use crate::shared_tests::passage_assembly;
use crate::{
    CONTEXT_ITEM_TOKEN_LIMIT, ContextSourceClass, PairMatch, PlaceChoice, PlaceSide,
    ProjectionMode, ReplacementPair, SuggestedPair, assemble_current_passage_context,
};

fn replaced(counts: &[u64], kept: &[&str]) -> ReplacementDecision {
    ReplacementDecision::Replaced {
        counts: counts.to_vec(),
        kept_block_ids: kept.iter().map(|id| (*id).to_owned()).collect(),
    }
}

/// The state is the last decision, and the count of a card with two presses is of the two.
#[test]
fn the_state_of_the_card_comes_from_its_decisions() {
    let state = |counts: &[u64], kept: &[&str]| ReplacementCardState::Replaced {
        counts: counts.to_vec(),
        kept_block_ids: kept.iter().map(|id| (*id).to_owned()).collect(),
    };
    assert_eq!(
        [
            replacement_card_state(&[]),
            replacement_card_state(&[ReplacementDecision::Refused]),
            replacement_card_state(&[replaced(&[268, 42], &["b1", "b2"])]),
            replacement_card_state(&[
                replaced(&[268, 42], &["b1", "b2"]),
                replaced(&[1, 0], &["b2"]),
            ]),
        ],
        [
            ReplacementCardState::Waiting,
            ReplacementCardState::Refused,
            state(&[268, 42], &["b1", "b2"]),
            state(&[269, 42], &["b2"]),
        ]
    );
}

fn choice(block_id: &str, start: usize, change: bool, suggested: PlaceSide) -> RecordedChoice {
    RecordedChoice {
        choice: PlaceChoice {
            block_id: block_id.to_owned(),
            text_digest: "sha256:1".to_owned(),
            place: PairMatch { pair: 1, start },
            change,
        },
        number: u32::from(start > 0) + 1,
        suggested,
    }
}

/// A refused card has the places that it had to change at the refusal.
#[test]
fn the_choices_of_the_author_change_the_counts_of_the_call() {
    let pair = |text: &str, count| SuggestedPair {
        pair: crate::ReplacementPair {
            text: text.to_owned(),
            replacement: String::new(),
        },
        doubt: count == 2,
        count,
    };
    let pairs = [pair("林舟", 5), pair("小舟", 2)];
    let (change, keep) = (PlaceSide::Change, PlaceSide::Keep);
    let counts = |choices: &[RecordedChoice]| counts_with_choices(&pairs, choices);
    // The author put the first place on 不换, and after an edit of the paragraph on 换 again.
    let edited = RecordedChoice {
        choice: PlaceChoice {
            text_digest: "sha256:2".to_owned(),
            ..choice("a", 0, true, PlaceSide::Unsure).choice
        },
        ..choice("a", 0, true, PlaceSide::Unsure)
    };
    assert_eq!(
        [
            counts(&[]),
            counts(&[choice("a", 0, false, change)]),
            counts(&[
                choice("a", 4, true, keep),
                choice("b", 0, true, PlaceSide::Unsure)
            ]),
            counts(&[
                choice("a", 0, true, change),
                choice("a", 4, false, PlaceSide::Unsure)
            ]),
            counts(&[choice("a", 0, false, change), edited]),
        ],
        [[5, 2], [5, 1], [5, 4], [5, 2], [5, 2]].map(Vec::from)
    );
}

/// The author can put a place back, so only the last choice for each place counts. The last choice of
/// all is at the end.
#[test]
fn the_last_choice_for_each_place_counts() {
    let first = choice("b1", 0, /*change*/ false, PlaceSide::Change);
    let back = choice("b1", 0, /*change*/ true, PlaceSide::Change);
    let other = choice("b1", 6, /*change*/ true, PlaceSide::Keep);
    let mut other_text = first.clone();
    other_text.choice.text_digest = "sha256:2".to_owned();
    assert_eq!(
        last_choices(vec![first, other.clone(), other_text.clone(), back.clone()]),
        [other, other_text, back]
    );
}

fn earlier(state: ReplacementCardState, choices: Vec<RecordedChoice>) -> EarlierReplacement {
    let pair = |text: &str, replacement: &str| ReplacementPair {
        text: text.to_owned(),
        replacement: replacement.to_owned(),
    };
    EarlierReplacement {
        tool_call_id: "call-1".to_owned(),
        pairs: vec![pair("林舟", "林晚"), pair("小舟", "小晚")],
        state,
        choices,
    }
}

/// R7: the next request says what the author did, and names each place on the other side. A place that
/// the author put back is not one of them.
#[test]
fn the_next_request_gives_the_decision_and_each_moved_place() {
    let content = |earlier: Option<EarlierReplacement>| {
        let mut record = assemble_current_passage_context(&passage_assembly("Help.", "Passage."));
        let before = record.selected.len();
        assemble_earlier_replacement(&mut record, earlier.as_ref());
        (record.selected[before..].iter())
            .map(|item| {
                (
                    item.source_class,
                    item.source_version.clone(),
                    item.content.clone(),
                )
            })
            .collect::<Vec<_>>()
    };
    let item = |text: &str| {
        let class = ContextSourceClass::ReplacementSuggestion;
        vec![(class, "call-1".to_owned(), text.to_owned())]
    };
    let choices = vec![
        choice("b1", 0, /*change*/ false, PlaceSide::Change),
        choice("b1", 6, /*change*/ true, PlaceSide::Unsure),
        choice("b2", 0, /*change*/ false, PlaceSide::Unsure),
        choice("b3", 0, /*change*/ true, PlaceSide::Change),
        choice("b4", 0, /*change*/ false, PlaceSide::Keep),
    ];
    let pairs = r#""pairs":[["林舟","林晚"],["小舟","小晚"]]"#;
    assert_eq!(
        [
            content(None),
            content(Some(earlier(ReplacementCardState::Refused, vec![]))),
            content(Some(earlier(ReplacementCardState::Waiting, choices))),
            content(Some(earlier(
                ReplacementCardState::Replaced {
                    counts: vec![268, 42],
                    kept_block_ids: vec![],
                },
                vec![]
            ))),
        ],
        [
            vec![],
            item(&format!(r#"{{"decision":"refused",{pairs}}}"#)),
            item(&format!(
                r#"{{"decision":"not_decided",{pairs}}}
{{"author":"keep","block_id":"b1","match":1,"text":"小舟"}}
{{"author":"change","block_id":"b1","match":2,"text":"小舟"}}
{{"author":"keep","block_id":"b2","match":1,"text":"小舟"}}"#
            )),
            item(&format!(
                r#"{{"decision":"replaced",{pairs},"replaced_matches":310}}"#
            )),
        ]
    );
}

/// The author can choose for a place, edit its paragraph, and choose again, also in the earlier text that
/// came back. The model gets one line for the place: the last choice, and none when it is the suggested
/// side.
#[test]
fn a_place_with_choices_for_two_texts_has_its_last_one() {
    let later = |change: bool, suggested| {
        let mut later = choice("b1", 0, change, suggested);
        later.choice.text_digest = "sha256:2".to_owned();
        later
    };
    let keep = || choice("b1", 0, /*change*/ false, PlaceSide::Change);
    let lines = |choices: Vec<RecordedChoice>| {
        let text = earlier(ReplacementCardState::Waiting, last_choices(choices)).text();
        text.lines().skip(1).map(str::to_owned).collect::<Vec<_>>()
    };
    let line = |author: &str| {
        vec![format!(
            r#"{{"author":"{author}","block_id":"b1","match":1,"text":"小舟"}}"#
        )]
    };
    assert_eq!(
        [
            lines(vec![keep(), later(true, PlaceSide::Unsure)]),
            lines(vec![keep(), later(true, PlaceSide::Unsure), keep()]),
            lines(vec![keep(), later(true, PlaceSide::Change)]),
        ],
        [line("change"), line("keep"), vec![]]
    );
}

/// Many moved places: the item keeps complete lines and stays in the limit.
#[test]
fn many_moved_places_stay_in_the_item_limit() {
    let choices = (0..1_000)
        .map(|index| RecordedChoice {
            number: u32::try_from(index).unwrap() + 1,
            ..choice(
                &"b".repeat(36),
                index,
                /*change*/ false,
                PlaceSide::Change,
            )
        })
        .collect();
    let mut record = assemble_current_passage_context(&passage_assembly("Help.", "Passage."));
    assemble_earlier_replacement(
        &mut record,
        Some(&earlier(ReplacementCardState::Waiting, choices)),
    );
    let item = record.selected.last().unwrap();
    assert_eq!(item.projection_mode, ProjectionMode::DeterministicExcerpt);
    assert!(item.token_count <= CONTEXT_ITEM_TOKEN_LIMIT && item.content.ends_with('}'));
}
