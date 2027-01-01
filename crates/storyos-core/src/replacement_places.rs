//! The places of a replacement in the present text of the manuscript, and what happens to each one
//! (issue 2744). The suggestion of the assistant and the search of the author use the one rule.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::{PairMatch, RecordedChoice, ReplacementPair, pair_matches};

/// What happens to one place.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlaceSide {
    /// The new text takes the place of the old one.
    Change,
    /// The place stays.
    Keep,
    /// The place stays, and the author decides.
    Unsure,
}

/// The result of the assistant for one place of a judged Block.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlaceResult {
    #[serde(flatten)]
    pub place: PairMatch,
    pub side: PlaceSide,
    /// Only a place that stays has a reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The place was after the caret of the author, so the assistant could not read it and gave no result.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub after_caret: bool,
}

/// The results of one Block. They are for this exact text of the Block only.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct JudgedBlock {
    pub block_id: String,
    pub text_digest: String,
    pub results: Vec<PlaceResult>,
}

/// One old text, its new text, and whether the old text can mean something else in some places.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SuggestedPair {
    #[serde(flatten)]
    pub pair: ReplacementPair,
    pub doubt: bool,
    /// The places to change at the time of the call.
    pub count: u64,
}

/// The stored record of one accepted `propose_replacement` call.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ReplacementSuggestion {
    pub summary: String,
    pub pairs: Vec<SuggestedPair>,
    pub judged: Vec<JudgedBlock>,
    /// The head Revision of each live Chapter at the time of the call.
    pub revision_ids: Vec<String>,
}

/// The last choice of the author for one place. It is for this exact text of the Block only.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlaceChoice {
    pub block_id: String,
    pub text_digest: String,
    #[serde(flatten)]
    pub place: PairMatch,
    pub change: bool,
}

/// Why a place is where it is.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PlaceReason {
    /// The reason that the assistant gave.
    Assistant(String),
    /// The text was after the caret of the author, so the assistant could not read it.
    AfterCaret,
    /// The text of the Block came after the result or the choice for it.
    LaterText,
}

/// One place in the present text of a Block.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplacementPlace {
    pub place: PairMatch,
    pub side: PlaceSide,
    pub reason: Option<PlaceReason>,
    /// The author chose the side of this place.
    pub chosen: bool,
}

/// The digest that a result and a choice have of the text of their Block.
pub fn block_text_digest(text: &str) -> String {
    format!("sha256:{}", crate::hex_sha256(text.as_bytes()))
}

/// What a suggestion and the choices of the author do with each place of the present text. The choice of
/// the author comes first. A place of a name with doubt with no result for the present text is for the
/// author to decide, and so is a place of another name when the author kept a place of it in an earlier
/// text of the Block.
pub struct ReplacementRule<'a> {
    suggestion: &'a ReplacementSuggestion,
    pub pairs: Vec<ReplacementPair>,
    judged: HashMap<&'a str, &'a JudgedBlock>,
    chosen: HashMap<&'a str, Vec<&'a PlaceChoice>>,
}

impl<'a> ReplacementRule<'a> {
    pub fn new(
        suggestion: &'a ReplacementSuggestion,
        choices: impl IntoIterator<Item = &'a PlaceChoice>,
    ) -> Self {
        let mut chosen: HashMap<&str, Vec<&PlaceChoice>> = HashMap::new();
        for choice in choices {
            chosen.entry(&choice.block_id).or_default().push(choice);
        }
        Self {
            suggestion,
            pairs: (suggestion.pairs.iter())
                .map(|pair| pair.pair.clone())
                .collect(),
            judged: (suggestion.judged.iter())
                .map(|block| (block.block_id.as_str(), block))
                .collect(),
            chosen,
        }
    }

    /// Each place of the Block `block_id`, whose present text is `text`, from its start.
    pub fn places(&self, block_id: &str, text: &str) -> Vec<ReplacementPlace> {
        let found = pair_matches(text, &self.pairs);
        let judged = self.judged.get(block_id);
        let chosen = self.chosen.get(block_id).map_or(&[][..], Vec::as_slice);
        // A Block with no place, or with no result and no choice, needs no digest.
        let digest = (!found.is_empty() && (judged.is_some() || !chosen.is_empty()))
            .then(|| block_text_digest(text));
        let now = |of: &str| digest.as_deref() == Some(of);
        let place = |place: PairMatch| {
            let result = judged
                .filter(|judged| now(&judged.text_digest))
                .and_then(|judged| judged.results.iter().find(|result| result.place == place));
            let choice =
                (chosen.iter()).find(|choice| choice.place == place && now(&choice.text_digest));
            let kept_before = (chosen.iter()).any(|choice| {
                !choice.change && choice.place.pair == place.pair && !now(&choice.text_digest)
            });
            let (side, reason) = match result {
                Some(result) => (
                    result.side,
                    match result.after_caret {
                        true => Some(PlaceReason::AfterCaret),
                        false => result.reason.clone().map(PlaceReason::Assistant),
                    },
                ),
                None if self.suggestion.pairs[place.pair].doubt || kept_before => {
                    (PlaceSide::Unsure, Some(PlaceReason::LaterText))
                }
                None => (PlaceSide::Change, None),
            };
            ReplacementPlace {
                place,
                side: match choice {
                    Some(PlaceChoice { change: true, .. }) => PlaceSide::Change,
                    Some(PlaceChoice { change: false, .. }) => PlaceSide::Keep,
                    None => side,
                },
                reason,
                chosen: choice.is_some(),
            }
        };
        found.into_iter().map(place).collect()
    }
}

impl ReplacementSuggestion {
    /// The replacement of each match of the text that the author searches: no place has a doubt.
    pub fn of_search(pair: ReplacementPair) -> Self {
        Self {
            summary: String::new(),
            pairs: vec![SuggestedPair {
                pair,
                doubt: false,
                count: 0,
            }],
            judged: Vec::new(),
            revision_ids: Vec::new(),
        }
    }
}

/// A choice of the author for one place of a search. The page keeps it until the search ends, so it comes
/// with each read and with the press.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SearchChoice {
    pub block_id: String,
    pub text_digest: String,
    /// The index of the place among the places of the Block.
    pub place: usize,
    pub change: bool,
}

/// The last choice for each place of the search of `pair`: a Block, its text, and the number of the place.
/// `text_of` gives the present text of a Block. A choice for a place that this text does not have is no
/// choice. One for an earlier text names only its Block, because the rule needs no more.
pub fn search_choices<'a>(
    pair: &ReplacementPair,
    choices: &[SearchChoice],
    text_of: impl Fn(&str) -> Option<&'a str>,
) -> Vec<RecordedChoice> {
    let mut last = HashMap::new();
    for choice in choices {
        last.insert(
            (&choice.block_id, &choice.text_digest, choice.place),
            choice,
        );
    }
    let recorded = |choice: &SearchChoice| {
        let text = text_of(&choice.block_id)?;
        let place = if block_text_digest(text) == choice.text_digest {
            *pair_matches(text, std::slice::from_ref(pair)).get(choice.place)?
        } else {
            PairMatch { pair: 0, start: 0 }
        };
        Some(RecordedChoice {
            choice: PlaceChoice {
                block_id: choice.block_id.clone(),
                text_digest: choice.text_digest.clone(),
                place,
                change: choice.change,
            },
            number: u32::try_from(choice.place + 1).ok()?,
            suggested: PlaceSide::Change,
        })
    };
    last.into_values().filter_map(recorded).collect()
}

/// The complete sentence of `text` that has the bytes from `start` to `end`: its byte range. More
/// than one sentence when the words go across them.
pub fn sentence_of(text: &str, start: usize, end: usize) -> (usize, usize) {
    let parts = crate::used_memory::sentences(text);
    let range = |part: &str| {
        let from = part.as_ptr() as usize - text.as_ptr() as usize;
        (from, from + part.len())
    };
    let from = (parts.iter().map(|part| range(part).0))
        .take_while(|&from| from <= start)
        .last();
    let to = parts.iter().map(|part| range(part).1).find(|&to| to >= end);
    (from.unwrap_or(start), to.unwrap_or(end))
}

#[cfg(test)]
#[path = "replacement_places_tests.rs"]
mod tests;
