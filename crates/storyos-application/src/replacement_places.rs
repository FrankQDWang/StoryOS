//! The places of a replacement in the present manuscript, as the card and the drawer show them (issue
//! 2744). The suggestion of the assistant and the search of the author have the same answer.

use std::collections::HashSet;

use storyos_core::{
    PlaceReason, PlaceSide, ReadableChapter, RecordedChoice, ReplacementCardState, ReplacementPair,
    ReplacementSuggestion, block_text_digest, replacement_places, sentence_of,
};

/// The pairs and the sides that a read uses.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplacementSource {
    /// The suggestion of one `propose_replacement` call.
    Suggestion { tool_call_id: String },
    /// Each match of the text that the author searches changes.
    Search(ReplacementPair),
}

/// Why a place is where it is.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ShownReason {
    Assistant(String),
    /// The author changed the paragraph after the call.
    ParagraphChanged,
    /// The author wrote the paragraph after the call.
    ParagraphNew,
}

/// One place. Each position counts UTF-16 code units of the text of the Block.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShownPlace {
    pub pair: usize,
    pub start: usize,
    pub end: usize,
    /// The complete sentence that has the place.
    pub sentence_start: usize,
    pub sentence_end: usize,
    pub side: PlaceSide,
    pub reason: Option<ShownReason>,
    /// The author chose the side.
    pub chosen: bool,
}

/// One Block with a place. The index of a place in `places` names it in a choice.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShownBlock {
    pub manuscript_block_id: String,
    pub text: String,
    pub text_digest: String,
    /// The Block has an open suggestion, so a replacement does not change it (ADR 0125).
    pub held: bool,
    pub places: Vec<ShownPlace>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShownPlacesChapter {
    pub chapter_id: String,
    pub blocks: Vec<ShownBlock>,
}

/// The answer of `readReplacementPlaces`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplacementPlacesPage {
    pub state: ReplacementCardState,
    pub pairs: Vec<ReplacementPair>,
    pub chapters: Vec<ShownPlacesChapter>,
}

/// The live manuscript at the time of the read.
pub struct PlacesManuscript<'a> {
    pub chapters: &'a [ReadableChapter],
    /// The Blocks that have an open suggestion.
    pub held_block_ids: &'a HashSet<String>,
    /// The Blocks that the manuscript had at the call.
    pub earlier_block_ids: &'a HashSet<String>,
}

/// The places of `suggestion` that still wait, in manuscript order. After a press, they are only those
/// of the paragraphs that the press left.
pub fn replacement_places_page(
    suggestion: &ReplacementSuggestion,
    state: ReplacementCardState,
    choices: &[RecordedChoice],
    manuscript: &PlacesManuscript<'_>,
) -> ReplacementPlacesPage {
    let pairs = suggestion.texts();
    let choices: Vec<_> = (choices.iter())
        .map(|recorded| recorded.choice.clone())
        .collect();
    let mut chapters: Vec<ShownPlacesChapter> = Vec::new();
    let mut last = None;
    for place in replacement_places(suggestion, &choices, manuscript.chapters) {
        let chapter = &manuscript.chapters[place.chapter];
        let block = &chapter.blocks[place.block];
        let waits = match &state {
            ReplacementCardState::Waiting => true,
            ReplacementCardState::Refused => false,
            ReplacementCardState::Replaced { kept_block_ids, .. } => {
                kept_block_ids.contains(&block.block_id)
            }
        };
        if !waits {
            continue;
        }
        if chapters.last().map(|shown| &shown.chapter_id) != Some(&chapter.chapter_id) {
            chapters.push(ShownPlacesChapter {
                chapter_id: chapter.chapter_id.clone(),
                blocks: Vec::new(),
            });
        }
        let blocks = &mut chapters.last_mut().expect("the Chapter is there").blocks;
        if last != Some((place.chapter, place.block)) {
            last = Some((place.chapter, place.block));
            blocks.push(ShownBlock {
                manuscript_block_id: block.block_id.clone(),
                text: block.text.clone(),
                text_digest: block_text_digest(&block.text),
                held: manuscript.held_block_ids.contains(&block.block_id),
                places: Vec::new(),
            });
        }
        let (start, end) = (
            place.place.start,
            place.place.start + pairs[place.place.pair].text.len(),
        );
        let (sentence_start, sentence_end) = sentence_of(&block.text, start, end);
        let utf16 = |byte: usize| block.text[..byte].encode_utf16().count();
        let shown = ShownPlace {
            pair: place.place.pair,
            start: utf16(start),
            end: utf16(end),
            sentence_start: utf16(sentence_start),
            sentence_end: utf16(sentence_end),
            side: place.side,
            reason: place.reason.map(|reason| match reason {
                PlaceReason::Assistant(text) => ShownReason::Assistant(text),
                PlaceReason::LaterText
                    if manuscript.earlier_block_ids.contains(&block.block_id) =>
                {
                    ShownReason::ParagraphChanged
                }
                PlaceReason::LaterText => ShownReason::ParagraphNew,
            }),
            chosen: place.chosen,
        };
        (blocks.last_mut().expect("the Block is there").places).push(shown);
    }
    ReplacementPlacesPage {
        state,
        pairs,
        chapters,
    }
}

#[cfg(test)]
#[path = "replacement_places_tests.rs"]
mod tests;
