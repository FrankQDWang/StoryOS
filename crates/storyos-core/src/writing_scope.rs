//! The Insertion Point of a request of the author, and the manuscript text that the request can use.

use serde::{Deserialize, Serialize};

use crate::{ChapterListEntry, ManuscriptBlock, TextPoint};

/// The place in one Chapter Revision where the text of a request of the author goes.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InsertionPoint {
    pub chapter_id: String,
    pub base_authoritative_revision_id: String,
    pub place: InsertionPlace,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum InsertionPlace {
    /// The caret that an act of the author gave.
    Caret { point: TextPoint },
    /// The end of the Chapter, also after the author adds text to it.
    ChapterEnd,
}

/// The manuscript text that one piece of work can use. The Selection References of a request are its
/// edit target, and their exact text comes in addition.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WritingScope {
    /// The Writing Boundary: manuscript text follows the point, and only the Permitted Prefix is usable.
    PermittedPrefix { insertion_point: InsertionPoint },
    /// No manuscript text follows the point, so the whole manuscript is usable.
    NoLaterText { insertion_point: InsertionPoint },
    /// A Whole-Book Review that the words of the author started. It has its own context.
    WholeBookReview,
}

/// The text of one Chapter before an Insertion Point.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChapterPrefix<'a> {
    Whole,
    UpTo(&'a InsertionPlace),
    Nothing,
}

impl InsertionPoint {
    /// The part of the Chapter `chapter_id` before this point. `chapters` has each live Chapter in
    /// manuscript order. A Chapter that is not in it has nothing.
    pub fn chapter_prefix(
        &self,
        chapters: &[ChapterListEntry],
        chapter_id: &str,
    ) -> ChapterPrefix<'_> {
        let position = |id: &str| chapters.iter().position(|chapter| chapter.chapter_id == id);
        match (position(chapter_id), position(&self.chapter_id)) {
            (Some(chapter), Some(point)) if chapter < point => ChapterPrefix::Whole,
            (Some(chapter), Some(point)) if chapter == point => ChapterPrefix::UpTo(&self.place),
            _ => ChapterPrefix::Nothing,
        }
    }

    /// The scope of a request at this point. `blocks` has the text of the Chapter of the point, at
    /// the Revision of the point.
    pub fn writing_scope(
        self,
        chapters: &[ChapterListEntry],
        blocks: &[ManuscriptBlock],
    ) -> WritingScope {
        let size = |prefix| -> usize {
            let text = permitted_text(prefix, blocks);
            text.iter().map(|(_, text)| text.len()).sum()
        };
        let later = chapters.iter().any(|chapter| {
            match self.chapter_prefix(chapters, &chapter.chapter_id) {
                ChapterPrefix::Whole => false,
                prefix @ ChapterPrefix::UpTo(_) => size(prefix) < size(ChapterPrefix::Whole),
                ChapterPrefix::Nothing => chapter.length > 0,
            }
        });
        match later {
            true => WritingScope::PermittedPrefix {
                insertion_point: self,
            },
            false => WritingScope::NoLaterText {
                insertion_point: self,
            },
        }
    }

    /// This point in the head of its Chapter, after the edits of the author between `base` and
    /// `head`. A Block that changed moves the point with the one contiguous change of its text, and
    /// text that came in at the point is before it. `None`: `base` does not have the point.
    pub fn follow(
        &self,
        base: &[ManuscriptBlock],
        head_revision_id: &str,
        head: &[ManuscriptBlock],
    ) -> Option<Self> {
        let place = match &self.place {
            InsertionPlace::ChapterEnd => InsertionPlace::ChapterEnd,
            InsertionPlace::Caret { point } => InsertionPlace::Caret {
                point: follow_point(point, base, head)?,
            },
        };
        Some(Self {
            chapter_id: self.chapter_id.clone(),
            base_authoritative_revision_id: head_revision_id.to_owned(),
            place,
        })
    }
}

impl WritingScope {
    /// The Insertion Point of a request. A Whole-Book Review has none.
    pub fn insertion_point(&self) -> Option<&InsertionPoint> {
        match self {
            Self::PermittedPrefix { insertion_point } | Self::NoLaterText { insertion_point } => {
                Some(insertion_point)
            }
            Self::WholeBookReview => None,
        }
    }

    /// The part of the Chapter `chapter_id` that this scope lets the work use.
    pub fn chapter_prefix(
        &self,
        chapters: &[ChapterListEntry],
        chapter_id: &str,
    ) -> ChapterPrefix<'_> {
        match self {
            Self::PermittedPrefix { insertion_point } => {
                insertion_point.chapter_prefix(chapters, chapter_id)
            }
            Self::NoLaterText { .. } | Self::WholeBookReview => ChapterPrefix::Whole,
        }
    }
}

/// The `(block id, text)` pairs of `prefix` in the Chapter text `blocks`. A place that `blocks` does
/// not have gives nothing.
pub fn permitted_text(
    prefix: ChapterPrefix<'_>,
    blocks: &[ManuscriptBlock],
) -> Vec<(String, String)> {
    let whole = |blocks: &[ManuscriptBlock]| -> Vec<_> {
        (blocks.iter())
            .map(|block| (block.manuscript_block_id.clone(), block.text.clone()))
            .collect()
    };
    match prefix {
        ChapterPrefix::Whole | ChapterPrefix::UpTo(InsertionPlace::ChapterEnd) => whole(blocks),
        ChapterPrefix::UpTo(InsertionPlace::Caret { point }) => {
            let Some((index, text)) = before_point(point, blocks) else {
                return Vec::new();
            };
            let mut permitted = whole(&blocks[..index]);
            permitted.push((point.manuscript_block_id.clone(), text.to_owned()));
            permitted
        }
        ChapterPrefix::Nothing => Vec::new(),
    }
}

/// The index of the Block of `point`, and the text of the Block before the point.
fn before_point<'a>(point: &TextPoint, blocks: &'a [ManuscriptBlock]) -> Option<(usize, &'a str)> {
    let index = index_of(blocks, &point.manuscript_block_id)?;
    let text = &blocks[index].text;
    let mut units = 0;
    let offset = usize::try_from(point.offset).ok()?;
    let end = (text.char_indices())
        .map(|(start, letter)| (start, letter.len_utf16()))
        .chain([(text.len(), 0)])
        .find_map(|(start, length)| {
            let at = units;
            units += length;
            (at == offset).then_some(start)
        })?;
    Some((index, &text[..end]))
}

fn index_of(blocks: &[ManuscriptBlock], id: &str) -> Option<usize> {
    (blocks.iter()).position(|block| block.manuscript_block_id == id)
}

/// Compares the text from the Block of the point, or from the nearest Block before it that stays, up
/// to the next Block that stays. So a split, a join, and a removed Block are one change of that text.
fn follow_point(
    point: &TextPoint,
    base: &[ManuscriptBlock],
    head: &[ManuscriptBlock],
) -> Option<TextPoint> {
    let (index, before) = before_point(point, base)?;
    let in_head = |block: &ManuscriptBlock| index_of(head, &block.manuscript_block_id);
    let stays = (base[..=index].iter().enumerate().rev())
        .find_map(|(at, block)| Some((at, in_head(block)?)));
    let (from, head_from) = stays.unwrap_or((0, 0));
    let (to, head_to) = (base.iter().enumerate().skip(index + 1))
        .find_map(|(at, block)| {
            let next = in_head(block)?;
            (stays.is_none() || next > head_from).then_some((at, next))
        })
        .unwrap_or((base.len(), head.len()));
    let joined = |blocks: &[ManuscriptBlock]| -> Vec<char> {
        let texts: Vec<_> = blocks.iter().map(|block| block.text.as_str()).collect();
        texts.join("\n").chars().collect()
    };
    let earlier_blocks: usize = (base[from..index].iter())
        .map(|block| block.text.chars().count() + 1)
        .sum();
    let mut left = moved(
        earlier_blocks + before.chars().count(),
        &joined(&base[from..to]),
        &joined(&head[head_from..head_to]),
    );
    for block in &head[head_from..head_to] {
        let length = block.text.chars().count();
        if left <= length {
            let units: usize = block.text.chars().take(left).map(char::len_utf16).sum();
            return Some(TextPoint {
                manuscript_block_id: block.manuscript_block_id.clone(),
                offset: u32::try_from(units).ok()?,
            });
        }
        left -= length + 1;
    }
    // Each Block before the next one left the Chapter.
    head.get(head_to).map(|next| TextPoint {
        manuscript_block_id: next.manuscript_block_id.clone(),
        offset: 0,
    })
}

/// The place `at` of `earlier` in `now`. A place inside the changed part goes to the start of the
/// change, so no later text comes before it.
fn moved(at: usize, earlier: &[char], now: &[char]) -> usize {
    let start = (earlier.iter().zip(now))
        .take_while(|(before, after)| before == after)
        .count();
    let end = (earlier[start..].iter().rev().zip(now[start..].iter().rev()))
        .take_while(|(before, after)| before == after)
        .count();
    if at < start {
        at
    } else if at >= earlier.len() - end {
        now.len() - (earlier.len() - at)
    } else {
        start
    }
}

#[cfg(test)]
#[path = "writing_scope_tests.rs"]
mod tests;
