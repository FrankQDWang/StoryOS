//! The text of each paragraph that a Run read last, and the Chapters whose text changed after it
//! (ADR 0173). A request with a Chapter in its Working text and a Tool result both show text.

use std::collections::{BTreeMap, BTreeSet};

use crate::{GotChapterBlocks, ShownChapter};

/// A live Chapter with its number in the Chapter list.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NumberedHead {
    pub number: usize,
    pub chapter_id: String,
    pub revision_id: String,
}

/// The Revision of the newest of `shown`, oldest first, that shows the Block `block_id`.
fn last_shown<'a>(
    shown: &'a [ShownChapter],
    chapter_id: &str,
    block_id: &str,
) -> Option<&'a String> {
    (shown.iter().rev())
        .find(|shown| {
            shown.chapter_id == chapter_id
                && (shown.read_blocks.as_ref())
                    .is_none_or(|blocks| blocks.iter().any(|block| block == block_id))
        })
        .map(|shown| &shown.revision_id)
}

fn text_at<'a>(
    texts: &'a [GotChapterBlocks],
    revision_id: &str,
    block_id: &str,
) -> Option<&'a str> {
    (texts.iter())
        .find(|chapter| chapter.revision_id == revision_id)?
        .blocks
        .iter()
        .find(|(block, _)| block == block_id)
        .map(|(_, text)| text.as_str())
}

/// The Blocks of the last Revision `revisions` of each Chapter, each one with the text that the Run
/// read last. A result can show some Blocks of a Chapter only. `texts` has each Revision of `shown`.
pub fn read_texts(
    revisions: &BTreeMap<String, String>,
    shown: &[ShownChapter],
    texts: &[GotChapterBlocks],
) -> Vec<GotChapterBlocks> {
    let mut last: Vec<GotChapterBlocks> = (texts.iter())
        .filter(|chapter| revisions.get(&chapter.chapter_id) == Some(&chapter.revision_id))
        .cloned()
        .collect();
    for chapter in &mut last {
        for (block_id, text) in &mut chapter.blocks {
            let read = last_shown(shown, &chapter.chapter_id, block_id)
                .and_then(|revision_id| text_at(texts, revision_id, block_id));
            if let Some(read) = read {
                read.clone_into(text);
            }
        }
    }
    last
}

/// The Chapters and the Revisions whose texts `changed_chapters` compares. It is empty when the Run
/// read the Head of each Chapter, so an unchanged manuscript costs no read.
pub fn compared_revisions<'a>(
    shown: &'a [ShownChapter],
    heads: &'a [NumberedHead],
) -> BTreeSet<(&'a str, &'a str)> {
    let mut compared = BTreeSet::new();
    for head in heads {
        let revisions: BTreeSet<&str> = (shown.iter())
            .filter(|shown| shown.chapter_id == head.chapter_id)
            .map(|shown| shown.revision_id.as_str())
            .collect();
        if revisions
            .iter()
            .any(|revision| *revision != head.revision_id)
        {
            let head_revision = head.revision_id.as_str();
            let all = revisions.into_iter().chain([head_revision]);
            compared.extend(all.map(|revision| (head.chapter_id.as_str(), revision)));
        }
    }
    compared
}

/// The numbers of the Chapters of `heads` with a shown text that is not the text now. An added or a
/// deleted paragraph changes the text of a whole read. A place and a form are not the text.
pub fn changed_chapters(
    shown: &[ShownChapter],
    heads: &[NumberedHead],
    texts: &[GotChapterBlocks],
) -> Vec<usize> {
    let changed = |head: &&NumberedHead| {
        let text = |revision_id: &str, block_id: &str| {
            text_at(texts, revision_id, block_id).unwrap_or_default()
        };
        (texts.iter())
            .filter(|chapter| chapter.chapter_id == head.chapter_id)
            .flat_map(|chapter| &chapter.blocks)
            .any(|(block_id, _)| {
                last_shown(shown, &head.chapter_id, block_id).is_some_and(|revision_id| {
                    text(revision_id, block_id) != text(&head.revision_id, block_id)
                })
            })
    };
    (heads.iter())
        .filter(changed)
        .map(|head| head.number)
        .collect()
}

/// The sentence that a request sends for the Chapters `numbers` of `changed_chapters`.
pub fn changed_chapters_sentence(numbers: &[usize]) -> String {
    let chapters: Vec<String> = (numbers.iter())
        .map(|number| format!("Chapter {number}"))
        .collect();
    format!(
        "The text of {} changed after you read it in this work: read the Chapter again before you \
         use that text.",
        chapters.join(", ")
    )
}

#[cfg(test)]
#[path = "read_text_tests.rs"]
mod tests;
