use super::{
    ChooseReplacementPlace, ChooseReplacementPlaceConflict, ChooseReplacementPlaceNoEffect,
    ChooseReplacementPlaceResult, DecidedSuggestion, ReplacementDecisionRefusal,
    choose_replacement_place, refuse_replacement,
};
use crate::{
    JudgedBlock, PairMatch, PlaceChoice, PlaceResult, PlaceSide, RecordedChoice,
    ReplacementCardState, ReplacementPair, ReplacementSuggestion, SuggestedPair, TransitionOutcome,
    block_text_digest,
};

const TEXT: &str = "小舟推门,河里有一条小舟。";

/// `小舟` with doubt: the first place of `TEXT` changes, and the second one stays.
fn suggestion() -> ReplacementSuggestion {
    let result = |start, side| PlaceResult {
        place: PairMatch { pair: 0, start },
        side,
        reason: None,
        after_caret: false,
    };
    ReplacementSuggestion {
        summary: "都改好了。".to_owned(),
        pairs: vec![SuggestedPair {
            pair: ReplacementPair {
                text: "小舟".to_owned(),
                replacement: "小晚".to_owned(),
            },
            doubt: true,
            count: 2,
        }],
        judged: vec![JudgedBlock {
            block_id: "b1".to_owned(),
            text_digest: block_text_digest(TEXT),
            results: vec![
                result(0, PlaceSide::Change),
                result(TEXT.rfind("小舟").unwrap(), PlaceSide::Keep),
            ],
        }],
        revision_ids: vec![],
    }
}

fn replaced(kept: &[&str]) -> ReplacementCardState {
    ReplacementCardState::Replaced {
        counts: vec![1],
        kept_block_ids: kept.iter().map(|id| (*id).to_owned()).collect(),
    }
}

/// Only a suggestion that waits in the newest version of its turn takes a refusal.
#[test]
fn a_refusal_needs_a_suggestion_that_waits() {
    let refuse = |state, newest_version| {
        refuse_replacement(DecidedSuggestion {
            state: &state,
            newest_version,
        })
    };
    let closed = TransitionOutcome::Refused(ReplacementDecisionRefusal::SuggestionClosed);
    assert_eq!(
        [
            refuse(ReplacementCardState::Waiting, true),
            refuse(ReplacementCardState::Waiting, false),
            refuse(ReplacementCardState::Refused, true),
            refuse(replaced(&["b1"]), true),
        ],
        [
            TransitionOutcome::Applied(()),
            closed.clone(),
            closed.clone(),
            closed
        ]
    );
}

fn choose(
    state: &ReplacementCardState,
    choices: &[RecordedChoice],
    text: Option<&str>,
    place: usize,
    change: bool,
) -> ChooseReplacementPlaceResult {
    choose_replacement_place(&ChooseReplacementPlace {
        decided: DecidedSuggestion {
            state,
            newest_version: true,
        },
        suggestion: &suggestion(),
        choices,
        block_id: "b1",
        text,
        text_digest: &block_text_digest(TEXT),
        place,
        change,
    })
}

fn recorded(start: usize, number: u32, change: bool, suggested: PlaceSide) -> RecordedChoice {
    RecordedChoice {
        choice: PlaceChoice {
            block_id: "b1".to_owned(),
            text_digest: block_text_digest(TEXT),
            place: PairMatch { pair: 0, start },
            change,
        },
        number,
        suggested,
    }
}

/// A choice names the place as the model does, and has the side before each choice of the author. The
/// author can put the place back.
#[test]
fn a_choice_moves_one_place_to_the_other_side() {
    let second = TEXT.rfind("小舟").unwrap();
    let moved = recorded(second, 2, /*change*/ true, PlaceSide::Keep);
    let state = ReplacementCardState::Waiting;
    assert_eq!(
        [
            choose(&state, &[], Some(TEXT), 1, true),
            choose(&state, std::slice::from_ref(&moved), Some(TEXT), 1, false),
            choose(&state, std::slice::from_ref(&moved), Some(TEXT), 1, true),
        ],
        [
            TransitionOutcome::Applied(moved.clone()),
            TransitionOutcome::Applied(recorded(second, 2, false, PlaceSide::Keep)),
            TransitionOutcome::NoEffect(ChooseReplacementPlaceNoEffect::SideUnchanged),
        ]
    );
}

/// The place must be in the text that the author sees, and its paragraph must still wait.
#[test]
fn a_choice_needs_the_text_that_the_author_sees() {
    let changed = TransitionOutcome::Conflicted(ChooseReplacementPlaceConflict::TextChanged);
    let closed = TransitionOutcome::Refused(ReplacementDecisionRefusal::SuggestionClosed);
    let waiting = ReplacementCardState::Waiting;
    assert_eq!(
        [
            choose(&waiting, &[], Some("小舟推门。"), 0, false),
            choose(&waiting, &[], None, 0, false),
            choose(&waiting, &[], Some(TEXT), 2, false),
            choose(&ReplacementCardState::Refused, &[], Some(TEXT), 0, false),
            choose(&replaced(&["b2"]), &[], Some(TEXT), 0, false),
        ],
        [
            changed.clone(),
            changed.clone(),
            changed,
            closed.clone(),
            closed
        ]
    );
    assert_eq!(
        choose(&replaced(&["b1"]), &[], Some(TEXT), 0, false),
        TransitionOutcome::Applied(recorded(0, 1, false, PlaceSide::Change))
    );
}
