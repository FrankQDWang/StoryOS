//! The Insertion Point of a request of the author, and the manuscript text that the request can use.

use serde::{Deserialize, Serialize};

use crate::{
    ChapterListEntry, ManuscriptBlock, TextPoint, count_stored_texts, utf16_offset_to_byte,
};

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

/// The facts that give the place of the work of a RunStep.
#[derive(Clone, Copy, Debug)]
pub enum GivenPlace<'a> {
    /// The Insertion Point of the request. A request with no caret of the author has none.
    Request(Option<&'a InsertionPoint>),
    /// The Writing Scope of the RunStep before it.
    StepBefore(Option<&'a WritingScope>),
}

/// The place of the work of a RunStep.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WritingPlace {
    At(InsertionPoint),
    /// The work is a Whole-Book Review, which has no Insertion Point.
    WholeBook,
}

impl GivenPlace<'_> {
    /// The place of the RunStep. With no point it is the end of the Current Chapter, which `current`
    /// gives with its id and its head Revision. A Whole-Book Review stays one. `None`: the work has
    /// no point, and the manuscript has no Current Chapter.
    pub fn place(&self, current: Option<(&str, &str)>) -> Option<WritingPlace> {
        let point = match self {
            Self::StepBefore(Some(WritingScope::WholeBookReview)) => {
                return Some(WritingPlace::WholeBook);
            }
            Self::StepBefore(scope) => scope.and_then(WritingScope::insertion_point),
            Self::Request(point) => *point,
        };
        let end = || {
            current.map(|(chapter_id, head_revision_id)| InsertionPoint {
                chapter_id: chapter_id.to_owned(),
                base_authoritative_revision_id: head_revision_id.to_owned(),
                place: InsertionPlace::ChapterEnd,
            })
        };
        point.cloned().or_else(end).map(WritingPlace::At)
    }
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
        match (
            position(chapters, chapter_id),
            position(chapters, &self.chapter_id),
        ) {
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
        let in_chapter = match &self.place {
            InsertionPlace::ChapterEnd => false,
            InsertionPlace::Caret { point } => {
                let (index, before) = before_point(point, texts_of(blocks)).unwrap_or((0, ""));
                let text: usize = (blocks[index..].iter()).map(|block| block.text.len()).sum();
                text > before.len()
            }
        };
        let after = position(chapters, &self.chapter_id).map_or(0, |index| index + 1);
        let later = in_chapter || chapters[after..].iter().any(|chapter| chapter.length > 0);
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
                point: follow_point(point, Side::Point, Align::Start, base, head)?,
            },
        };
        Some(Self {
            chapter_id: self.chapter_id.clone(),
            base_authoritative_revision_id: head_revision_id.to_owned(),
            place,
        })
    }
}

/// From the narrowest to the widest scope. Work with no later text at its start can read text that the author
/// adds after the point.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Width {
    Prefix,
    UpToNow,
    Manuscript,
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

    /// Whether the answer of delegated work in the scope `answer` can go into work in this scope: the scope of
    /// the answer is not wider. The work and its delegated work have one Insertion Point. An answer with no
    /// scope can have text of the whole manuscript.
    pub fn admits_answer(&self, answer: Option<&Self>) -> bool {
        answer.map_or(Width::Manuscript, Self::width) <= self.width()
    }

    fn width(&self) -> Width {
        match self {
            Self::PermittedPrefix { .. } => Width::Prefix,
            Self::NoLaterText { .. } => Width::UpToNow,
            Self::WholeBookReview => Width::Manuscript,
        }
    }

    /// The part of the Chapter `chapter_id` that this scope lets the work use. `chapters` has each
    /// live Chapter in manuscript order, and a Chapter that is not in it has nothing.
    pub fn chapter_prefix(
        &self,
        chapters: &[ChapterListEntry],
        chapter_id: &str,
    ) -> ChapterPrefix<'_> {
        match self {
            Self::PermittedPrefix { insertion_point } => {
                insertion_point.chapter_prefix(chapters, chapter_id)
            }
            Self::NoLaterText { .. } | Self::WholeBookReview => {
                match position(chapters, chapter_id) {
                    Some(_) => ChapterPrefix::Whole,
                    None => ChapterPrefix::Nothing,
                }
            }
        }
    }

    /// The Chapters of `chapters` for the Chapter list of a request with this scope. A Chapter after the
    /// Insertion Point goes out with its title, and the length of the Chapter of the point counts only
    /// the text before it. `text` has the Blocks of that Chapter.
    pub fn listed_chapters(
        &self,
        chapters: Vec<ChapterListEntry>,
        text: &[ManuscriptBlock],
    ) -> Vec<ChapterListEntry> {
        (chapters.iter())
            .filter_map(|chapter| {
                let prefix = self.chapter_prefix(&chapters, &chapter.chapter_id);
                let length = match prefix {
                    ChapterPrefix::Nothing => return None,
                    ChapterPrefix::Whole | ChapterPrefix::UpTo(InsertionPlace::ChapterEnd) => {
                        chapter.length
                    }
                    ChapterPrefix::UpTo(InsertionPlace::Caret { .. }) => {
                        let before = permitted_text(prefix, text);
                        count_stored_texts(before.iter().map(|(_, text)| text.as_str()))
                            .character_count
                    }
                };
                Some(ChapterListEntry {
                    length,
                    ..chapter.clone()
                })
            })
            .collect()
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
            let Some((index, text)) = before_point(point, texts_of(blocks)) else {
                return Vec::new();
            };
            let mut permitted = whole(&blocks[..index]);
            permitted.push((point.manuscript_block_id.clone(), text.to_owned()));
            permitted
        }
        ChapterPrefix::Nothing => Vec::new(),
    }
}

/// The index of the Block of `point`, and the text of the Block before the point. `blocks` has the identity
/// and the text of each Block.
pub(crate) fn before_point<'a>(
    point: &TextPoint,
    blocks: impl Iterator<Item = (&'a str, &'a str)>,
) -> Option<(usize, &'a str)> {
    let (index, (_, text)) =
        (blocks.enumerate()).find(|(_, (id, _))| *id == point.manuscript_block_id)?;
    Some((index, &text[..utf16_offset_to_byte(text, point.offset)?]))
}

fn texts_of(blocks: &[ManuscriptBlock]) -> impl Iterator<Item = (&str, &str)> {
    (blocks.iter()).map(|block| (block.manuscript_block_id.as_str(), block.text.as_str()))
}

fn position(chapters: &[ChapterListEntry], id: &str) -> Option<usize> {
    (chapters.iter()).position(|chapter| chapter.chapter_id == id)
}

fn index_of(blocks: &[ManuscriptBlock], id: &str) -> Option<usize> {
    (blocks.iter()).position(|block| block.manuscript_block_id == id)
}

/// Compares the text from the Block of the point, or from the nearest Block before it that stays, up
/// to the next Block that both texts have. So a split, a join, and a removed Block are one change of
/// that text, and a Block that moved to the point is not a part of it.
pub(crate) fn follow_point(
    point: &TextPoint,
    side: Side,
    align: Align,
    base: &[ManuscriptBlock],
    head: &[ManuscriptBlock],
) -> Option<TextPoint> {
    let (index, before) = before_point(point, texts_of(base))?;
    let in_head = |block: &ManuscriptBlock| index_of(head, &block.manuscript_block_id);
    let stays = (base[..=index].iter().enumerate().rev())
        .find_map(|(at, block)| Some((at, in_head(block)?)));
    let (from, head_from) = stays.unwrap_or((0, 0));
    let to = (index + 1..base.len())
        .find(|at| in_head(&base[*at]).is_some())
        .unwrap_or(base.len());
    let head_to = (head_from + usize::from(stays.is_some())..head.len())
        .find(|at| index_of(base, &head[*at].manuscript_block_id).is_some())
        .unwrap_or(head.len());
    let joined = |blocks: &[ManuscriptBlock]| -> Vec<char> {
        let texts: Vec<_> = blocks.iter().map(|block| block.text.as_str()).collect();
        texts.join("\n").chars().collect()
    };
    let earlier_blocks: usize = (base[from..index].iter())
        .map(|block| block.text.chars().count() + 1)
        .sum();
    let mut left = moved(
        earlier_blocks + before.chars().count(),
        side,
        align,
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

/// What a place is the edge of. Text that comes in at an Insertion Point is before the point, and text that
/// comes in at an edge of a selected range is outside the range.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Side {
    Point,
    RangeStart,
    RangeEnd,
}

/// Which equal characters of two texts match first. With equal characters at a change, the two ways put the
/// change at two places.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Align {
    Start,
    End,
}

/// The place `at` of `earlier` in `now`. A place inside the changed part goes to the start of the
/// change, so no later text comes before it. The start of a range goes to the end of the change, so the
/// range does not grow.
pub(crate) fn moved(at: usize, side: Side, align: Align, earlier: &[char], now: &[char]) -> usize {
    let same_start = |earlier: &[char], now: &[char]| {
        (earlier.iter().zip(now))
            .take_while(|(before, after)| before == after)
            .count()
    };
    let same_end = |earlier: &[char], now: &[char]| {
        (earlier.iter().rev().zip(now.iter().rev()))
            .take_while(|(before, after)| before == after)
            .count()
    };
    let (start, end) = match align {
        Align::Start => {
            let start = same_start(earlier, now);
            (start, same_end(&earlier[start..], &now[start..]))
        }
        Align::End => {
            let end = same_end(earlier, now);
            let (earlier, now) = (&earlier[..earlier.len() - end], &now[..now.len() - end]);
            (same_start(earlier, now), end)
        }
    };
    let (change_end, now_end) = (earlier.len() - end, now.len() - end);
    match side {
        Side::RangeStart if at == start && start < change_end => at,
        Side::RangeEnd if at == start => at,
        _ if at < start => at,
        _ if at >= change_end => now_end + (at - change_end),
        Side::RangeStart => now_end,
        Side::Point | Side::RangeEnd => start,
    }
}

#[cfg(test)]
#[path = "writing_scope_tests.rs"]
mod tests;
