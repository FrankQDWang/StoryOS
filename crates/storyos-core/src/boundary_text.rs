//! The Chapters that a request at a Writing Boundary shows, and the Blocks that it can change in each of them.

use std::collections::HashSet;

use crate::limited_block::NamedText;
use crate::{
    AdmittedSelection, BlockExtent, ChapterListEntry, LimitedBlock, ManuscriptBlock, OpenCandidate,
    PassageContextTarget, SelectionReference, WritingScope,
};

/// The head of one live Chapter.
#[derive(Clone, Copy, Debug)]
pub struct ChapterHead<'a> {
    pub chapter_id: &'a str,
    pub revision_id: &'a str,
    pub blocks: &'a [ManuscriptBlock],
}

/// The stored facts of a request at a Writing Boundary.
#[derive(Clone, Copy, Debug)]
pub struct BoundaryRequest<'a> {
    pub scope: &'a WritingScope,
    /// Each live Chapter in manuscript order.
    pub chapters: &'a [ChapterListEntry],
    pub heads: &'a [ChapterHead<'a>],
    pub current_chapter_id: &'a str,
    /// The paragraphs that the message names by number.
    pub named: &'a [PassageContextTarget],
    pub references: &'a [AdmittedSelection],
    pub open: &'a [OpenCandidate],
    /// The Blocks that no call can change now.
    pub held: &'a HashSet<String>,
}

/// One Chapter of the Working text. A named passage whose base is not the head has no text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BoundaryChapter {
    pub target: PassageContextTarget,
    pub body: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct BoundaryText {
    pub chapters: Vec<BoundaryChapter>,
    pub limited: Vec<LimitedBlock>,
}

impl BoundaryRequest<'_> {
    /// The Current Chapter, and each other Chapter of which the author names text. A Chapter after the point
    /// that shows no Block is not in the result, so each one that is in it has an entry in `limited`.
    pub fn text(&self) -> BoundaryText {
        let mut result = BoundaryText::default();
        let mut chapter_ids = vec![self.current_chapter_id];
        let named = self.named.iter().map(|target| target.chapter_id.as_str());
        let selected = (self.references.iter()).map(|one| one.reference.chapter_id());
        for chapter_id in named.chain(selected) {
            if !chapter_ids.contains(&chapter_id) {
                chapter_ids.push(chapter_id);
            }
        }
        for chapter_id in chapter_ids {
            let named = (self.named.iter()).find(|target| target.chapter_id == chapter_id);
            let head = (self.heads.iter()).find(|head| head.chapter_id == chapter_id);
            if let Some(target) = named
                && !head.is_some_and(|head| head.has(target))
            {
                result.chapters.push(BoundaryChapter {
                    target: target.clone(),
                    body: None,
                });
                continue;
            }
            let Some(head) = head else { continue };
            let shown = self.scope.shown_text(
                self.chapters,
                (chapter_id, head.blocks),
                NamedText {
                    block_ids: named.map_or(&[], |target| &target.manuscript_block_ids),
                    references: self.references,
                },
                self.open,
            );
            let names_text = named.is_some()
                || (self.references.iter()).any(|one| {
                    one.selected_text.is_some()
                        && matches!(one.reference, SelectionReference::ChapterText { .. })
                        && one.reference.chapter_id() == chapter_id
                });
            let is_current = chapter_id == self.current_chapter_id;
            if is_current || (names_text && !shown.block_ids.is_empty()) {
                let open = |block_id: &String| !self.held.contains(block_id);
                result.chapters.push(BoundaryChapter {
                    target: PassageContextTarget {
                        chapter_id: chapter_id.to_owned(),
                        base_authoritative_revision_id: head.revision_id.to_owned(),
                        manuscript_block_ids: (shown.block_ids.into_iter()).filter(open).collect(),
                    },
                    body: Some(shown.body),
                });
            }
            result.limited.extend(shown.limited);
        }
        result
    }
}

impl ChapterHead<'_> {
    fn has(&self, target: &PassageContextTarget) -> bool {
        self.revision_id == target.base_authoritative_revision_id
            && (target.manuscript_block_ids.iter()).all(|id| self.block(id).is_some())
    }

    fn block(&self, block_id: &str) -> Option<&ManuscriptBlock> {
        (self.blocks.iter()).find(|block| block.manuscript_block_id == block_id)
    }
}

/// The paragraphs of `targets`, the passage targets of the RunStep before, that the author named and that are in
/// the head of their Chapter. In the Current Chapter the other targets are the Permitted Prefix of that
/// RunStep, and its `limited` Blocks tell the named ones.
pub fn kept_passages(
    targets: &[PassageContextTarget],
    current_chapter_id: &str,
    limited: &[LimitedBlock],
    heads: &[ChapterHead<'_>],
) -> Vec<PassageContextTarget> {
    let named = |target: &PassageContextTarget, block_id: &str| {
        target.chapter_id != current_chapter_id
            || (limited.iter()).any(|block| {
                block.manuscript_block_id == block_id && block.extent() == BlockExtent::Named
            })
    };
    (targets.iter())
        .filter_map(|target| {
            let head = (heads.iter()).find(|head| head.chapter_id == target.chapter_id)?;
            let kept: Vec<String> = (head.blocks.iter())
                .map(|block| &block.manuscript_block_id)
                .filter(|id| target.manuscript_block_ids.contains(id) && named(target, id))
                .cloned()
                .collect();
            (!kept.is_empty()).then(|| PassageContextTarget {
                chapter_id: target.chapter_id.clone(),
                base_authoritative_revision_id: head.revision_id.to_owned(),
                manuscript_block_ids: kept,
            })
        })
        .collect()
}

#[cfg(test)]
#[path = "boundary_text_tests.rs"]
mod tests;
