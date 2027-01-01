//! The manuscript text that a request shows at its Writing Boundary: the Permitted Prefix, and the
//! text after the Insertion Point that the author names in the request.

use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::{
    AdmittedSelection, ChapterListEntry, ChapterPrefix, ManuscriptBlock, OpenCandidate,
    SelectionReference, WritingScope, permitted_text, utf16_offset_to_byte,
};

/// A Block of which a request shows one range, or which it shows only because the author names it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LimitedBlock {
    pub chapter_id: String,
    pub manuscript_block_id: String,
    /// The text before the shown range. It is a part of the open suggestion of the Block, when the
    /// Block has one.
    pub hidden_before: String,
    /// The text after the shown range.
    pub hidden_after: String,
}

/// How much of a Block a request shows.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BlockExtent {
    Whole,
    /// The whole Block, which is after the Writing Boundary. The request shows it because the author names
    /// it.
    Named,
    Part,
}

impl LimitedBlock {
    pub fn extent(&self) -> BlockExtent {
        match self.is_part() {
            true => BlockExtent::Part,
            false => BlockExtent::Named,
        }
    }

    pub fn is_part(&self) -> bool {
        !(self.hidden_before.is_empty() && self.hidden_after.is_empty())
    }

    /// The shown range of `text`. `None`: `text` does not have the hidden text around a range.
    pub fn shown<'a>(&self, text: &'a str) -> Option<&'a str> {
        (text.strip_prefix(&*self.hidden_before)?).strip_suffix(&*self.hidden_after)
    }

    /// The text of the Block when `candidate` replaces the shown range.
    pub fn with_hidden(&self, candidate: &str) -> String {
        [&self.hidden_before, candidate, &self.hidden_after].concat()
    }

    /// The UTF-16 offsets of the shown range in `text`, a text from `with_hidden`.
    pub(crate) fn shown_units(&self, text: &str) -> (u32, u32) {
        let units = |text: &str| u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX);
        let end = units(text).saturating_sub(units(&self.hidden_after));
        (units(&self.hidden_before), end)
    }
}

/// What the author names in a request: each Block of a paragraph number, and each Selection Reference.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct NamedText<'a> {
    pub block_ids: &'a [String],
    pub references: &'a [AdmittedSelection],
}

/// The text of one Chapter in a request at a Writing Boundary.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct ShownText {
    /// The Working text.
    pub body: String,
    /// The Blocks that a call can change, in Block order.
    pub block_ids: Vec<String>,
    pub limited: Vec<LimitedBlock>,
}

impl WritingScope {
    /// The text of the Chapter `chapter_id` with the Blocks `blocks`. `chapters` has each live Chapter in
    /// manuscript order, and `open` the open suggestions of the Chapter.
    ///
    /// A Block has one shown range. It is the Permitted Prefix of the Block with each selected range that
    /// touches it, or else the last selected range. An open suggestion shows the same range: it goes
    /// out when its text does not have the hidden text of the Block around that range. A Chapter
    /// before the one of the Insertion Point gives its whole text and only the Blocks that the author names.
    pub(crate) fn shown_text(
        &self,
        chapters: &[ChapterListEntry],
        (chapter_id, blocks): (&str, &[ManuscriptBlock]),
        named: NamedText<'_>,
        open: &[OpenCandidate],
    ) -> ShownText {
        let prefix = self.chapter_prefix(chapters, chapter_id);
        let permitted = permitted_text(prefix, blocks);
        let mut shown = ShownText::default();
        let mut named_texts = Vec::new();
        for (index, block) in blocks.iter().enumerate() {
            let block_id = &block.manuscript_block_id;
            let whole = 0..block.text.len();
            let before = (permitted.get(index)).map(|(_, text)| 0..text.len());
            let in_prefix = before.as_ref() == Some(&whole);
            let selected: Vec<_> = (named.references.iter())
                .filter_map(|admitted| chapter_range(admitted, chapter_id, blocks, index))
                .collect();
            let by_number = named.block_ids.contains(block_id);
            let is_named = by_number || !selected.is_empty();
            let range = match in_prefix || by_number {
                true => Some(whole.clone()),
                false => selected.into_iter().fold(before, with_selected),
            };
            if let Some(range) = &range {
                named_texts.push(&block.text[range.clone()]);
            }
            let suggestion = (open.iter()).find(|open| open.manuscript_block_id == *block_id);
            let (text, range) = match suggestion {
                None => (&block.text, range),
                Some(suggestion) => {
                    let text = &suggestion.candidate_text;
                    let same = range.and_then(|range| same_range(&block.text, range, text));
                    let selected = (named.references.iter())
                        .filter_map(|admitted| suggestion_range(admitted, suggestion));
                    (text, selected.fold(same, with_selected))
                }
            };
            let Some(range) = range else { continue };
            if prefix != ChapterPrefix::Whole || is_named {
                shown.block_ids.push(block_id.clone());
            }
            if !in_prefix || range != (0..text.len()) {
                shown.limited.push(LimitedBlock {
                    chapter_id: chapter_id.to_owned(),
                    manuscript_block_id: block_id.clone(),
                    hidden_before: text[..range.start].to_owned(),
                    hidden_after: text[range.end..].to_owned(),
                });
            }
        }
        shown.body = match prefix {
            ChapterPrefix::Nothing => named_texts.join("\n"),
            ChapterPrefix::Whole | ChapterPrefix::UpTo(_) => {
                let texts: Vec<_> = permitted.iter().map(|(_, text)| text.as_str()).collect();
                texts.join("\n")
            }
        };
        shown
    }
}

/// The one range of a Block after the author also selects `selected`.
fn with_selected(range: Option<Range<usize>>, selected: Range<usize>) -> Option<Range<usize>> {
    Some(match range {
        Some(range) if range.start <= selected.end && selected.start <= range.end => {
            range.start.min(selected.start)..range.end.max(selected.end)
        }
        Some(_) | None => selected,
    })
}

/// The range of the Block `index` of the Chapter that the Selection Reference `admitted` covers.
fn chapter_range(
    admitted: &AdmittedSelection,
    chapter_id: &str,
    blocks: &[ManuscriptBlock],
    index: usize,
) -> Option<Range<usize>> {
    admitted.selected_text.as_ref()?;
    let SelectionReference::ChapterText {
        chapter_id: selected_chapter,
        start,
        end,
        ..
    } = &admitted.reference
    else {
        return None;
    };
    if selected_chapter != chapter_id {
        return None;
    }
    let place = |id: &str| (blocks.iter()).position(|block| block.manuscript_block_id == id);
    let first = place(&start.manuscript_block_id)?;
    let last = place(&end.manuscript_block_id)?;
    if !(first..=last).contains(&index) {
        return None;
    }
    let text = &blocks[index].text;
    let from = match index == first {
        true => utf16_offset_to_byte(text, start.offset)?,
        false => 0,
    };
    let to = match index == last {
        true => utf16_offset_to_byte(text, end.offset)?,
        false => text.len(),
    };
    (from < to || text.is_empty()).then_some(from..to)
}

/// The range of the open suggestion `suggestion` that the Selection Reference `admitted` covers.
fn suggestion_range(
    admitted: &AdmittedSelection,
    suggestion: &OpenCandidate,
) -> Option<Range<usize>> {
    let (target, _) = admitted.candidate()?;
    let SelectionReference::ProposalCandidateText {
        start_offset,
        end_offset,
        ..
    } = &admitted.reference
    else {
        return None;
    };
    if (&target.proposal_id, &target.operation_id)
        != (&suggestion.proposal_id, &suggestion.operation_id)
    {
        return None;
    }
    let text = &suggestion.candidate_text;
    let range =
        utf16_offset_to_byte(text, *start_offset)?..utf16_offset_to_byte(text, *end_offset)?;
    (!range.is_empty() || text.is_empty()).then_some(range)
}

/// The range of `suggestion` between the texts that `range` leaves out of the Block text `text`.
fn same_range(text: &str, range: Range<usize>, suggestion: &str) -> Option<Range<usize>> {
    let (before, after) = (&text[..range.start], &text[range.end..]);
    let shown = suggestion.strip_prefix(before)?.strip_suffix(after)?;
    Some(before.len()..before.len() + shown.len())
}

#[cfg(test)]
#[path = "limited_block_tests.rs"]
pub(crate) mod tests;
