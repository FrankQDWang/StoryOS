//! The manuscript text that one call of a manuscript Host Tool can use. Each Tool searches, counts, cuts and
//! ranks only this text, so the text after the Writing Boundary has no effect on a result.

use crate::{
    CurrentPassageAssemblyRecord, InsertionPlace, InsertionPoint, ReadableChapter, ToolResultText,
    WritingScope, assemble_context::ContextPurpose, count_stored_texts,
    writing_scope::before_point,
};

/// The note in the line of a Block of which a result has only the text before the Insertion Point.
pub(crate) const TEXT_BEFORE_THE_PLACE: &str = "only the text before the place of the author";

/// The stable label of a call that no manuscript text can answer, because the work has no place.
pub const NO_WRITING_PLACE: &str = "no_writing_place";

/// The result of that call.
pub fn no_writing_place_result() -> ToolResultText {
    crate::host_tool_result(
        "The Host refused this call because the Chapter where the author works is not in the \
         manuscript now, so no manuscript text is available, and this is not an empty result.",
    )
}

/// What a call of one RunStep can read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReadPlace<'a> {
    WholeManuscript,
    /// The text before this point, in the head of its Chapter.
    Before(&'a InsertionPoint),
    /// The work has no place in the manuscript, so it can read nothing.
    Nowhere,
}

impl<'a> ReadPlace<'a> {
    /// The place of the RunStep of `record`. A background Run reads the whole manuscript. The point of a
    /// scope with no later text also counts, because the author can write after it in the RunStep.
    pub fn of(record: &'a CurrentPassageAssemblyRecord) -> Self {
        let requirement = &record.operation_requirement;
        match (requirement.purpose, &requirement.writing_scope) {
            (
                ContextPurpose::MemoryCapture
                | ContextPurpose::MemoryConsolidation
                | ContextPurpose::IntentPass,
                _,
            )
            | (_, Some(WritingScope::WholeBookReview)) => Self::WholeManuscript,
            (_, Some(scope)) => scope.insertion_point().map_or(Self::Nowhere, Self::Before),
            (_, None) => Self::Nowhere,
        }
    }
}

/// The live Chapters that a call can read, in manuscript order.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ReadableManuscript {
    pub(crate) chapters: Vec<ReadableChapter>,
    /// With text after a caret, the last Chapter ends at it. This is the text of its last Block after
    /// the caret.
    hidden_rest: Option<String>,
}

impl ReadableManuscript {
    pub fn whole(chapters: Vec<ReadableChapter>) -> Self {
        Self {
            chapters,
            hidden_rest: None,
        }
    }

    /// The text of `chapters` before `point`, which is in the head of its Chapter. With no text after the
    /// point it is the whole manuscript. `chapters` has each live Chapter in manuscript order.
    pub fn before(point: &InsertionPoint, mut chapters: Vec<ReadableChapter>) -> Self {
        let Some(index) =
            (chapters.iter()).position(|chapter| chapter.chapter_id == point.chapter_id)
        else {
            return Self::default();
        };
        let blocks = &chapters[index].blocks;
        let (kept, rest) = match &point.place {
            InsertionPlace::ChapterEnd => (blocks.len(), None),
            InsertionPlace::Caret { point } => {
                let texts = (blocks.iter()).map(|block| (&*block.block_id, &*block.text));
                match before_point(point, texts) {
                    Some((last, text)) => (last + 1, Some(blocks[last].text[text.len()..].into())),
                    None => (0, Some(String::new())),
                }
            }
        };
        let in_chapter = rest.as_ref().is_some_and(|rest| !rest.is_empty())
            || blocks[kept..].iter().any(|block| !block.text.is_empty());
        let later = (chapters[index + 1..].iter()).any(|chapter| {
            let texts = chapter.blocks.iter().map(|block| block.text.as_str());
            count_stored_texts(texts).character_count > 0
        });
        if !in_chapter && !later {
            return Self::whole(chapters);
        }
        chapters.truncate(index + 1);
        let blocks = &mut chapters[index].blocks;
        blocks.truncate(kept);
        if let (Some(block), Some(rest)) = (blocks.last_mut(), &rest) {
            block.text.truncate(block.text.len() - rest.len());
        }
        Self {
            chapters,
            hidden_rest: rest,
        }
    }

    /// Whether the Chapter `index` has only its text before a caret.
    pub(crate) fn ends_at_caret(&self, index: usize) -> bool {
        self.hidden_rest.is_some() && index + 1 == self.chapters.len()
    }

    /// The hidden text of the Block `block` of the Chapter `index`, when the Block is here in part.
    pub(crate) fn hidden_rest(&self, index: usize, block: usize) -> Option<&str> {
        let last = block + 1 == self.chapters[index].blocks.len();
        (self.hidden_rest.as_deref())
            .filter(|rest| !rest.is_empty() && last && self.ends_at_caret(index))
    }
}

#[cfg(test)]
#[path = "readable_manuscript_tests.rs"]
mod tests;
