//! Pure Core classification for the two decisions of the author about a replacement suggestion that
//! change no text: the refusal of the suggestion, and the side of one place (ADR 0170).

use std::convert::Infallible;

use crate::transition_outcome::reason_codes;
use crate::{
    PlaceChoice, PlaceSide, ReadableBlock, ReadableChapter, RecordedChoice, ReplacementCardState,
    ReplacementSuggestion, TransitionOutcome, block_text_digest, match_number, replacement_places,
};

/// The suggestion does not wait for this decision: the author decided it, or its Run is not the
/// newest version of its turn (ADR 0139).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplacementDecisionRefusal {
    SuggestionClosed,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChooseReplacementPlaceNoEffect {
    SideUnchanged,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChooseReplacementPlaceConflict {
    TextChanged,
}

reason_codes!(ReplacementDecisionRefusal { SuggestionClosed => "suggestion_closed" });
reason_codes!(ChooseReplacementPlaceNoEffect { SideUnchanged => "side_unchanged" });
reason_codes!(ChooseReplacementPlaceConflict { TextChanged => "text_changed" });

/// The state of a suggestion at a decision.
#[derive(Clone, Copy, Debug)]
pub struct DecidedSuggestion<'a> {
    pub state: &'a ReplacementCardState,
    /// The Run of the suggestion is the newest version of its turn.
    pub newest_version: bool,
}

/// A refusal of a suggestion that waits.
pub fn refuse_replacement(
    suggestion: DecidedSuggestion<'_>,
) -> TransitionOutcome<(), Infallible, Infallible, ReplacementDecisionRefusal> {
    if suggestion.newest_version && *suggestion.state == ReplacementCardState::Waiting {
        TransitionOutcome::Applied(())
    } else {
        TransitionOutcome::Refused(ReplacementDecisionRefusal::SuggestionClosed)
    }
}

/// The side of one place of the present text.
#[derive(Clone, Debug)]
pub struct ChooseReplacementPlace<'a> {
    pub decided: DecidedSuggestion<'a>,
    pub suggestion: &'a ReplacementSuggestion,
    pub choices: &'a [RecordedChoice],
    pub block_id: &'a str,
    /// The text of the live Block, or `None` when the manuscript does not have the Block now.
    pub text: Option<&'a str>,
    /// The digest of the text that the author sees.
    pub text_digest: &'a str,
    /// The index of the place among the places of the Block.
    pub place: usize,
    pub change: bool,
}

pub type ChooseReplacementPlaceResult = TransitionOutcome<
    RecordedChoice,
    ChooseReplacementPlaceNoEffect,
    ChooseReplacementPlaceConflict,
    ReplacementDecisionRefusal,
>;

pub fn choose_replacement_place(
    command: &ChooseReplacementPlace<'_>,
) -> ChooseReplacementPlaceResult {
    let open = match command.decided.state {
        ReplacementCardState::Waiting => true,
        ReplacementCardState::Refused => false,
        ReplacementCardState::Replaced { kept_block_ids, .. } => {
            kept_block_ids.iter().any(|id| id == command.block_id)
        }
    };
    if !open || !command.decided.newest_version {
        return TransitionOutcome::Refused(ReplacementDecisionRefusal::SuggestionClosed);
    }
    let conflict = TransitionOutcome::Conflicted(ChooseReplacementPlaceConflict::TextChanged);
    let Some(text) = command.text else {
        return conflict;
    };
    if block_text_digest(text) != command.text_digest {
        return conflict;
    }
    let block = [ReadableChapter {
        chapter_id: String::new(),
        title: String::new(),
        revision_id: String::new(),
        blocks: vec![ReadableBlock {
            block_id: command.block_id.to_owned(),
            text: text.to_owned(),
        }],
    }];
    let choices: Vec<PlaceChoice> = (command.choices.iter())
        .map(|recorded| recorded.choice.clone())
        .collect();
    let places = replacement_places(command.suggestion, &choices, &block);
    let suggested = replacement_places(command.suggestion, &[], &block);
    let (Some(now), Some(suggested)) = (places.get(command.place), suggested.get(command.place))
    else {
        return conflict;
    };
    let side = if command.change {
        PlaceSide::Change
    } else {
        PlaceSide::Keep
    };
    if now.side == side {
        return TransitionOutcome::NoEffect(ChooseReplacementPlaceNoEffect::SideUnchanged);
    }
    let words = &command.suggestion.pairs[now.place.pair].pair.text;
    TransitionOutcome::Applied(RecordedChoice {
        choice: PlaceChoice {
            block_id: command.block_id.to_owned(),
            text_digest: command.text_digest.to_owned(),
            place: now.place,
            change: command.change,
        },
        number: match_number(text, words, now.place.start),
        suggested: suggested.side,
    })
}

#[cfg(test)]
#[path = "decide_replacement_tests.rs"]
mod tests;
