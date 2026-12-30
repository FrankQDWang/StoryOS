//! The Blocks that a `propose_edit` call can change (ADR 0117): the target blocks of the request,
//! and each Block of the last Chapter Revision that the Run got of each Chapter. A Block with an
//! open suggestion that the Run read is one of them: its change makes a new version of it.

use std::collections::BTreeMap;

use crate::{
    ContextSourceClass, CurrentPassageAssemblyRecord, DeclaredLocation, DeclaredTargetKind,
    OpenCandidate, ProseChangeCandidate, ShownChapter,
};

/// A fact of one stored step of a Run that gave the model the text of Chapters.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GotChapters {
    /// The Working text of the request of the decision position `decision_position`.
    Request {
        decision_position: u64,
        chapters: Vec<ShownChapter>,
    },
    /// The result of the settled call `call_position` of the response of `decision_position`.
    ToolResult {
        decision_position: u64,
        call_position: i32,
        chapters: Vec<ShownChapter>,
    },
}

/// The Blocks of one Chapter Revision that the Run got, in Block order.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GotChapterBlocks {
    pub chapter_id: String,
    pub revision_id: String,
    pub block_ids: Vec<String>,
    pub open_candidates: Vec<OpenCandidate>,
}

/// Each Chapter whose revision the Working text of the request record gives, with that revision.
/// A Chapter of the record is in the Working text when its revision is the version of a selected
/// Working Target source.
pub fn request_chapters(record: &CurrentPassageAssemblyRecord) -> Vec<ShownChapter> {
    let selected = |revision_id: &str| {
        record.selected.iter().any(|source| {
            source.source_class == ContextSourceClass::WorkingTarget
                && source.source_version == revision_id
        })
    };
    let requirement = &record.operation_requirement;
    let candidates_of = |chapter_id: &str| {
        let open = requirement.open_candidates.as_ref()?.iter();
        let own = open.filter(|candidate| candidate.chapter_id == chapter_id);
        Some(own.cloned().collect())
    };
    let chapters: Vec<ShownChapter> = match &requirement.passage_targets {
        Some(targets) => (targets.iter())
            .map(|target| ShownChapter {
                chapter_id: target.chapter_id.clone(),
                revision_id: target.base_authoritative_revision_id.clone(),
                open_candidates: candidates_of(&target.chapter_id),
                read_blocks: None,
            })
            .collect(),
        None => (requirement.chapter_id.clone())
            .zip(requirement.chapter_revision_id.clone())
            .map(|(chapter_id, revision_id)| ShownChapter {
                open_candidates: candidates_of(&chapter_id),
                read_blocks: None,
                chapter_id,
                revision_id,
            })
            .into_iter()
            .collect(),
    };
    (chapters.into_iter())
        .filter(|chapter| selected(&chapter.revision_id))
        .collect()
}

/// The last text of one Chapter that the Run got: its revision, and its open suggestions.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct GotChapter {
    pub revision_id: String,
    pub open_candidates: Vec<OpenCandidate>,
}

/// The last text of each Chapter that the Run got. The request of a decision position comes
/// before the results of the calls of its response, and those results come in call order. A fact
/// that does not tell the open suggestions of a Block keeps the one of the fact before it.
pub fn last_got_chapters(mut facts: Vec<GotChapters>) -> BTreeMap<String, GotChapter> {
    facts.sort_by_key(|fact| match fact {
        GotChapters::Request {
            decision_position, ..
        } => (*decision_position, 0, 0),
        GotChapters::ToolResult {
            decision_position,
            call_position,
            ..
        } => (*decision_position, 1, *call_position),
    });
    let mut last: BTreeMap<String, GotChapter> = BTreeMap::new();
    for fact in facts {
        let (GotChapters::Request { chapters, .. } | GotChapters::ToolResult { chapters, .. }) =
            fact;
        for shown in chapters {
            let got = last.entry(shown.chapter_id).or_default();
            got.revision_id = shown.revision_id;
            if let Some(candidates) = shown.open_candidates {
                got.open_candidates.retain(|earlier| {
                    (shown.read_blocks.as_ref())
                        .is_some_and(|blocks| !blocks.contains(&earlier.manuscript_block_id))
                });
                got.open_candidates.extend(candidates);
            }
        }
    }
    last
}

/// The open set of the request targets `request` and the Chapters `got`. The Chapters come in
/// the order of their first request target, and then the other Chapters of `got`. A Chapter of
/// `got` gives each Block of its revision in Block order: a Block with an open suggestion, a
/// joinable block of the request (ADR 0071), or a Chapter block with that revision as its base.
/// Each other Chapter keeps its request targets in order.
pub fn open_set(request: &[DeclaredLocation], got: &[GotChapterBlocks]) -> Vec<DeclaredLocation> {
    let mut chapters: Vec<&str> = Vec::new();
    for chapter_id in (request.iter().map(|target| target.chapter_id.as_str()))
        .chain(got.iter().map(|chapter| chapter.chapter_id.as_str()))
    {
        if !chapters.contains(&chapter_id) {
            chapters.push(chapter_id);
        }
    }
    (chapters.into_iter())
        .flat_map(
            |chapter_id| match got.iter().find(|chapter| chapter.chapter_id == chapter_id) {
                Some(chapter) => chapter_group(chapter, request),
                None => (request.iter())
                    .filter(|target| target.chapter_id == chapter_id)
                    .cloned()
                    .collect(),
            },
        )
        .collect()
}

fn chapter_group(
    chapter: &GotChapterBlocks,
    request: &[DeclaredLocation],
) -> Vec<DeclaredLocation> {
    let location = |block_id: &String| {
        let candidate = (chapter.open_candidates.iter())
            .find(|candidate| candidate.manuscript_block_id == *block_id);
        // A referenced suggestion of a Chapter that a search showed is only in the request.
        let kept = request.iter().find(|target| {
            target.chapter_id == chapter.chapter_id
                && target.block_id == *block_id
                && target.kind != DeclaredTargetKind::ChapterBlock
        });
        match (candidate, kept) {
            (Some(candidate), _) => DeclaredLocation {
                chapter_id: chapter.chapter_id.clone(),
                block_id: block_id.clone(),
                base_revision_id: candidate.base_authoritative_revision_id.clone(),
                kind: DeclaredTargetKind::PendingCandidate,
            },
            (None, Some(kept)) => kept.clone(),
            (None, None) => DeclaredLocation {
                chapter_id: chapter.chapter_id.clone(),
                block_id: block_id.clone(),
                base_revision_id: chapter.revision_id.clone(),
                kind: DeclaredTargetKind::ChapterBlock,
            },
        }
    };
    chapter.block_ids.iter().map(location).collect()
}

/// The changes `candidates` in the order of the open set `open`: the Chapters in the order of
/// their first Block, and the Blocks of each Chapter in Block order. The first change of each
/// Chapter places its Proposal, and each later change depends on the change before it.
pub fn in_open_set_order<'a>(
    candidates: &'a [ProseChangeCandidate],
    open: &[DeclaredLocation],
) -> Vec<&'a ProseChangeCandidate> {
    let chapter = |chapter_id: &str| {
        open.iter()
            .position(|target| target.chapter_id == chapter_id)
    };
    let block = |candidate: &ProseChangeCandidate| {
        open.iter().position(|target| {
            target.chapter_id == candidate.chapter_id
                && target.block_id == candidate.manuscript_block_id
        })
    };
    let mut ordered: Vec<&ProseChangeCandidate> = candidates.iter().collect();
    ordered.sort_by_key(|candidate| (chapter(&candidate.chapter_id), block(candidate)));
    ordered
}

#[cfg(test)]
#[path = "open_set_tests.rs"]
mod tests;
