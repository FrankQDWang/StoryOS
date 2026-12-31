//! Pure Core classification for the replacement of each exact match in the manuscript.

use std::collections::HashSet;

use crate::transition_outcome::reason_codes;
use crate::{
    CHAPTER_STORED_MAX_BYTES, DecidedSuggestion, ManuscriptBlock, PairMatch, PlaceSide,
    RecordedChoice, ReplacementPair, ReplacementRule, ReplacementSuggestion, StoredChapter,
    TransitionOutcome, stored_chapter, with_places_replaced,
};

/// The largest length of the search text and of the new text, in UTF-16 code units. The search field
/// of the page has this limit.
pub const REPLACEMENT_TEXT_MAX_UTF16: usize = 1024;

/// One live Chapter at its current Head.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplacementChapter {
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: Vec<ManuscriptBlock>,
}

/// The replacement of the text that the author searches, or of a suggestion of the assistant.
#[derive(Debug)]
pub struct ReplaceAllMatches<'a> {
    pub suggestion: &'a ReplacementSuggestion,
    pub decided: DecidedSuggestion<'a>,
    pub choices: &'a [RecordedChoice],
    /// The live Chapters in manuscript order.
    pub chapters: Vec<ReplacementChapter>,
    /// The Blocks that have an open suggestion. A replacement does not change them (ADR 0125).
    pub suggested_block_ids: HashSet<String>,
}

/// One Chapter with its new text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplacedChapter {
    pub chapter_id: String,
    pub prior_revision_id: String,
    pub text: StoredChapter,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplaceAllMatchesApplied {
    /// The changed matches of each pair.
    pub pair_counts: Vec<u64>,
    /// Each Chapter that has a new text, in manuscript order.
    pub chapters: Vec<ReplacedChapter>,
}

pub type ReplaceAllMatchesOutcome = TransitionOutcome<
    ReplaceAllMatchesApplied,
    ReplaceAllMatchesNoEffect,
    std::convert::Infallible,
    ReplaceAllMatchesRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplaceAllMatchesResult {
    pub outcome: ReplaceAllMatchesOutcome,
    /// Each Block that has a match and an open suggestion, in manuscript order.
    pub kept_block_ids: Vec<String>,
    /// The first Chapter that the store does not hold with its new text.
    pub too_large_chapter_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplaceAllMatchesNoEffect {
    NoMatchReplaced,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplaceAllMatchesRefusal {
    /// The author decided the suggestion of the assistant, or its turn has a newer version.
    SuggestionClosed,
    ChapterTooLarge,
}

reason_codes!(ReplaceAllMatchesNoEffect {
    NoMatchReplaced => "no_match_replaced",
});

reason_codes!(ReplaceAllMatchesRefusal {
    SuggestionClosed => "suggestion_closed",
    ChapterTooLarge => "chapter_too_large",
});

/// Whether a request can have the search text `text` and the new text `replacement`. The new text can
/// be empty. The two are one line, as the fields of the page.
pub fn replacement_texts_are_valid(text: &str, replacement: &str) -> bool {
    !text.is_empty()
        && [text, replacement].iter().all(|text| {
            !text.contains(['\0', '\n', '\r'])
                && text.encode_utf16().count() <= REPLACEMENT_TEXT_MAX_UTF16
        })
}

/// Puts the new text in the place of each match that changes, in one pass over each Block, also when the
/// new text has the old one. Each Block keeps its identity, its kind, and its first line. One Chapter
/// that the store does not hold refuses the complete command.
pub fn replace_all_matches(command: ReplaceAllMatches<'_>) -> ReplaceAllMatchesResult {
    if !command.decided.can_replace() {
        return ReplaceAllMatchesResult {
            outcome: TransitionOutcome::Refused(ReplaceAllMatchesRefusal::SuggestionClosed),
            kept_block_ids: Vec::new(),
            too_large_chapter_id: None,
        };
    }
    let choices = (command.choices.iter()).map(|recorded| &recorded.choice);
    let rule = ReplacementRule::new(command.suggestion, choices);
    let mut kept_block_ids = Vec::new();
    let mut pair_counts = vec![0; rule.pairs.len()];
    let mut chapters = Vec::new();
    let mut too_large_chapter_id = None;
    for mut chapter in command.chapters {
        let mut changes = Vec::new();
        for (index, block) in chapter.blocks.iter().enumerate() {
            let id = &block.manuscript_block_id;
            if !command.decided.state.is_open(id) {
                continue;
            }
            let places: Vec<PairMatch> = (rule.places(id, &block.text).into_iter())
                .filter(|found| found.side == PlaceSide::Change)
                .map(|found| found.place)
                .filter(|place| rule.pairs[place.pair].text != rule.pairs[place.pair].replacement)
                .collect();
            if places.is_empty() {
                continue;
            }
            if command.suggested_block_ids.contains(id) {
                kept_block_ids.push(id.clone());
            } else {
                changes.push((index, places));
            }
        }
        if changes.is_empty() {
            continue;
        }
        // The stored form is not shorter than its texts.
        if planned_length(&chapter.blocks, &rule.pairs, &changes) > CHAPTER_STORED_MAX_BYTES {
            too_large_chapter_id.get_or_insert(chapter.chapter_id);
            continue;
        }
        for (index, places) in &changes {
            for place in places {
                pair_counts[place.pair] += 1;
            }
            let text = &mut chapter.blocks[*index].text;
            *text = with_places_replaced(text, &rule.pairs, places);
        }
        match stored_chapter(chapter.blocks) {
            Some(text) => chapters.push(ReplacedChapter {
                chapter_id: chapter.chapter_id,
                prior_revision_id: chapter.revision_id,
                text,
            }),
            None => _ = too_large_chapter_id.get_or_insert(chapter.chapter_id),
        }
    }
    let outcome = if too_large_chapter_id.is_some() {
        TransitionOutcome::Refused(ReplaceAllMatchesRefusal::ChapterTooLarge)
    } else if chapters.is_empty() {
        TransitionOutcome::NoEffect(ReplaceAllMatchesNoEffect::NoMatchReplaced)
    } else {
        TransitionOutcome::Applied(ReplaceAllMatchesApplied {
            pair_counts,
            chapters,
        })
    };
    ReplaceAllMatchesResult {
        outcome,
        kept_block_ids,
        too_large_chapter_id,
    }
}

/// The bytes of the texts of `blocks` after `changes`, the places of each Block that changes, with no new
/// text made.
fn planned_length(
    blocks: &[ManuscriptBlock],
    pairs: &[ReplacementPair],
    changes: &[(usize, Vec<PairMatch>)],
) -> usize {
    let places = || (changes.iter().flat_map(|(_, places)| places)).map(|place| &pairs[place.pair]);
    let before: usize = blocks.iter().map(|block| block.text.len()).sum();
    let added: usize = places().map(|pair| pair.replacement.len()).sum();
    let removed: usize = places().map(|pair| pair.text.len()).sum();
    before + added - removed
}

#[cfg(test)]
#[path = "replace_all_matches_tests.rs"]
mod tests;
