//! The text of each paragraph that the model read last, and the Chapters whose text changed after it
//! (ADR 0173). A request with a Chapter in its Working text and a Tool result both show text.

use std::collections::{BTreeMap, BTreeSet};

use crate::{CurrentPassageAssemblyRecord, GotChapterBlocks, HeldTurns, ShownChapter};

/// A live Chapter with its address in the Host Tools (`ChapterTitle`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NumberedHead {
    pub address: i64,
    pub chapter_id: String,
    pub revision_id: String,
}

/// The texts of `shown`, oldest first, that can be the last one of a Block: the last whole read of each
/// Chapter, and each text of this Chapter after it.
pub fn latest_reads(shown: &[ShownChapter]) -> Vec<&ShownChapter> {
    let whole_read_after = |index: usize, chapter_id: &str| {
        (shown[index + 1..].iter())
            .any(|later| later.chapter_id == chapter_id && later.read_blocks.is_none())
    };
    (shown.iter().enumerate())
        .filter(|(index, read)| !whole_read_after(*index, &read.chapter_id))
        .map(|(_, read)| read)
        .collect()
}

fn of_chapter<'a>(reads: &[&'a ShownChapter], chapter_id: &str) -> Vec<&'a ShownChapter> {
    (reads.iter().copied())
        .filter(|read| read.chapter_id == chapter_id)
        .collect()
}

/// The index of the newest of the `reads` of one Chapter that shows the Block `block_id`.
fn last_shown(reads: &[&ShownChapter], block_id: &str) -> Option<usize> {
    reads.iter().rposition(|read| {
        (read.read_blocks.as_ref())
            .is_none_or(|blocks| blocks.iter().any(|block| block == block_id))
    })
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

/// The Blocks of the last Revision of each Chapter of the reads `shown`, each one with the text that the
/// model read last, in the Run or in an earlier Run whose response the Run continues. A result can show some
/// Blocks of a Chapter only. A Block that no read shows whole has its text of that last Revision. `texts` has
/// each Revision of `latest_reads`.
pub fn read_texts(shown: &[ShownChapter], texts: &[GotChapterBlocks]) -> Vec<GotChapterBlocks> {
    let revisions: BTreeMap<&str, &str> = (shown.iter())
        .map(|read| (read.chapter_id.as_str(), read.revision_id.as_str()))
        .collect();
    let mut last: Vec<GotChapterBlocks> = (texts.iter())
        .filter(|chapter| revisions.get(&*chapter.chapter_id) == Some(&&*chapter.revision_id))
        .cloned()
        .collect();
    let latest = latest_reads(shown);
    for chapter in &mut last {
        let reads = of_chapter(&latest, &chapter.chapter_id);
        for (block_id, text) in &mut chapter.blocks {
            let read = last_shown(&reads, block_id)
                .and_then(|index| text_at(texts, &reads[index].revision_id, block_id));
            if let Some(read) = read {
                read.clone_into(text);
            }
        }
    }
    last
}

/// The Chapters and the Revisions whose texts `changed_chapters` compares. It is empty when the latest
/// reads of each Chapter are of its Head, so an unchanged manuscript costs no read.
pub fn compared_revisions<'a>(
    shown: &'a [ShownChapter],
    heads: &'a [NumberedHead],
) -> BTreeSet<(&'a str, &'a str)> {
    let latest = latest_reads(shown);
    let mut compared = BTreeSet::new();
    for head in heads {
        let reads = of_chapter(&latest, &head.chapter_id);
        if (reads.iter()).any(|read| read.revision_id != head.revision_id) {
            let revisions = (reads.iter().map(|read| &read.revision_id)).chain([&head.revision_id]);
            compared.extend(revisions.map(|id| (head.chapter_id.as_str(), id.as_str())));
        }
    }
    compared
}

/// The addresses of the Chapters of `heads` with a shown text that is not the text now. An added
/// paragraph changes the text of a whole read. A deleted paragraph counts until a newer read is of a
/// Revision without it. A place and a form are not the text.
pub fn changed_chapters(
    shown: &[ShownChapter],
    heads: &[NumberedHead],
    texts: &[GotChapterBlocks],
) -> Vec<i64> {
    let latest = latest_reads(shown);
    let changed = |head: &&NumberedHead| {
        let reads = of_chapter(&latest, &head.chapter_id);
        (texts.iter())
            .filter(|chapter| chapter.chapter_id == head.chapter_id)
            .flat_map(|chapter| &chapter.blocks)
            .any(|(block_id, _)| {
                let Some(last) = last_shown(&reads, block_id) else {
                    return false;
                };
                let read = |read: &ShownChapter| text_at(texts, &read.revision_id, block_id);
                let now = text_at(texts, &head.revision_id, block_id);
                let deletion_read =
                    now.is_none() && (reads[last + 1..].iter()).any(|newer| read(newer).is_none());
                !deletion_read && read(reads[last]).unwrap_or_default() != now.unwrap_or_default()
            })
    };
    (heads.iter())
        .filter(changed)
        .map(|head| head.address)
        .collect()
}

/// The changed Chapters that the request of `record` names. A request that continues no response has only
/// the reads of its own Run.
pub fn changed_chapters_of<'a>(
    record: &'a CurrentPassageAssemblyRecord,
    held: HeldTurns<'_>,
) -> &'a [i64] {
    match held {
        HeldTurns::None => &record.operation_requirement.changed_chapters,
        HeldTurns::All | HeldTurns::Through(_) => {
            &record.operation_requirement.continued_changed_chapters
        }
    }
}

/// The sentence that a request sends for the Chapters `addresses` of `changed_chapters_of`.
pub fn changed_chapters_sentence(addresses: &[i64]) -> String {
    let chapters: Vec<String> = (addresses.iter())
        .map(|address| format!("Chapter {address}"))
        .collect();
    format!(
        "The text of {} changed after you read it in this conversation: read the Chapter again before you \
         use that text.",
        chapters.join(", ")
    )
}

#[cfg(test)]
#[path = "read_text_tests.rs"]
mod tests;
