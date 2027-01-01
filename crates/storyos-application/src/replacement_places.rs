//! The places of a replacement in the present manuscript, as the card and the drawer show them (issue
//! 2744). The suggestion of the assistant and the search of the author have the same answer.

use std::collections::HashSet;

use storyos_core::{
    PairMatch, PlaceReason, PlaceSide, ReadableBlock, ReadableChapter, RecordedChoice,
    ReplacementCardState, ReplacementPair, ReplacementRule, ReplacementSuggestion, SearchChoice,
    block_text_digest, sentence_of,
};

/// The pairs and the sides that a read uses.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplacementSource {
    /// The suggestion of one `propose_replacement` call.
    Suggestion { tool_call_id: String },
    /// Each match of the text that the author searches changes, apart from the ones that the author keeps.
    Search {
        pair: ReplacementPair,
        choices: Vec<SearchChoice>,
    },
}

/// Why a place is where it is.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ShownReason {
    Assistant(String),
    /// The author changed the paragraph after the call.
    ParagraphChanged,
    /// The author wrote the paragraph after the call.
    ParagraphNew,
    /// The paragraph was after the caret of the author at the call, so the assistant did not read it.
    ParagraphAfterCaret,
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
    let rule = ReplacementRule::new(suggestion, choices.iter().map(|recorded| &recorded.choice));
    let shown_block = |block: &ReadableBlock| {
        if !state.is_open(&block.block_id) {
            return None;
        }
        let utf16 = |byte: usize| block.text[..byte].encode_utf16().count();
        let places: Vec<ShownPlace> = (rule.places(&block.block_id, &block.text).into_iter())
            .map(|found| {
                let PairMatch { pair, start } = found.place;
                let end = start + rule.pairs[pair].text.len();
                let (sentence_start, sentence_end) = sentence_of(&block.text, start, end);
                ShownPlace {
                    pair,
                    start: utf16(start),
                    end: utf16(end),
                    sentence_start: utf16(sentence_start),
                    sentence_end: utf16(sentence_end),
                    side: found.side,
                    reason: found.reason.map(|reason| match reason {
                        PlaceReason::Assistant(text) => ShownReason::Assistant(text),
                        PlaceReason::AfterCaret => ShownReason::ParagraphAfterCaret,
                        PlaceReason::LaterText
                            if manuscript.earlier_block_ids.contains(&block.block_id) =>
                        {
                            ShownReason::ParagraphChanged
                        }
                        PlaceReason::LaterText => ShownReason::ParagraphNew,
                    }),
                    chosen: found.chosen,
                }
            })
            .collect();
        (!places.is_empty()).then(|| ShownBlock {
            manuscript_block_id: block.block_id.clone(),
            text: block.text.clone(),
            text_digest: block_text_digest(&block.text),
            held: manuscript.held_block_ids.contains(&block.block_id),
            places,
        })
    };
    let chapters = (manuscript.chapters.iter())
        .map(|chapter| ShownPlacesChapter {
            chapter_id: chapter.chapter_id.clone(),
            blocks: chapter.blocks.iter().filter_map(shown_block).collect(),
        })
        .filter(|chapter| !chapter.blocks.is_empty())
        .collect();
    ReplacementPlacesPage {
        state,
        pairs: rule.pairs,
        chapters,
    }
}

#[cfg(test)]
#[path = "replacement_places_tests.rs"]
mod tests;
