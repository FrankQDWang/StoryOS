use std::collections::BTreeMap;

use storyos_core::{HumanChapterReference, HumanPassageReference, PassageContextTarget};

use crate::listed_chapters::{ListedChapter, WorkingChapters};

/// The paragraphs that a message names by number.
pub(crate) enum MessagePassages {
    /// The message is no passage request.
    None,
    /// The message asks for a passage, and its place is not clear.
    Unclear,
    Named(Vec<PassageContextTarget>),
}

pub(crate) fn of_message(
    working: &WorkingChapters,
    current_chapter_id: &str,
    message: &str,
) -> MessagePassages {
    let Some(request) = storyos_core::parse_ordinary_passage_request(message) else {
        return MessagePassages::None;
    };
    (request.ok())
        .and_then(|references| resolve(working, current_chapter_id, &references))
        .map_or(MessagePassages::Unclear, MessagePassages::Named)
}

/// The Blocks that `references` names, or `None` when one of them does not resolve.
pub(crate) fn resolve(
    working: &WorkingChapters,
    current_chapter_id: &str,
    references: &[HumanPassageReference],
) -> Option<Vec<PassageContextTarget>> {
    // The Chapters in the order of the message, with their Blocks by position.
    let mut named: Vec<(&ListedChapter, BTreeMap<usize, String>)> = Vec::new();
    let mut total = 0;
    for reference in references {
        let count = reference.last - reference.first + 1;
        total += count;
        if total > storyos_core::CONTEXT_ITEM_TOKEN_LIMIT as usize + 1 {
            return None;
        }
        let chapter = match &reference.chapter {
            HumanChapterReference::Title(title) => {
                let mut titled = (working.chapters.iter()).filter(|chapter| {
                    let shown = &chapter.entry.title;
                    shown == title || storyos_core::chapter_name(shown) == title
                });
                titled.next().filter(|_| titled.next().is_none())?
            }
            HumanChapterReference::Ordinal(ordinal) => {
                let address = i64::try_from(*ordinal).ok()?;
                (working.chapters.iter()).find(|chapter| chapter.entry.address == address)?
            }
            HumanChapterReference::Current => working.chapter(current_chapter_id)?,
        };
        let blocks = &chapter.blocks;
        let (first, last) = (reference.first - 1, reference.last - 1);
        if last >= blocks.len() {
            return None;
        }
        let positions = match reference.from_end {
            true => blocks.len() - 1 - last..=blocks.len() - 1 - first,
            false => first..=last,
        };
        let selected =
            positions.map(|position| (position, blocks[position].manuscript_block_id.clone()));
        match (named.iter_mut())
            .find(|(known, _)| known.entry.chapter_id == chapter.entry.chapter_id)
        {
            Some((_, known)) => known.extend(selected),
            None => named.push((chapter, selected.collect())),
        }
    }
    Some(
        (named.into_iter())
            .map(|(chapter, blocks)| PassageContextTarget {
                chapter_id: chapter.entry.chapter_id.clone(),
                base_authoritative_revision_id: chapter.head_revision_id.clone(),
                manuscript_block_ids: blocks.into_values().collect(),
            })
            .collect(),
    )
}
