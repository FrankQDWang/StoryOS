//! The Blocks that a `propose_edit` call can change (ADR 0117): the target blocks of the request,
//! and each Block of the last Chapter Revision that the Run got of each Chapter, with the text that
//! the model read last, also in an earlier Run whose response the Run continues (ADR 0173). A Block with an open suggestion that the Run read is one of them: its
//! change makes a new version of it.

use std::collections::{BTreeMap, BTreeSet};

use crate::{
    ContextSourceClass, CurrentPassageAssemblyRecord, DeclaredLocation, DeclaredTargetKind,
    LimitedBlock, OpenCandidate, ProseChangeCandidate, ShownChapter, WritingScope,
};

/// A fact of one stored step of a Run that gave the model the text of Chapters.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GotChapters {
    /// The Working text of the request of the decision position `decision_position`, and each open
    /// suggestion that the request gives. A Selection Reference can name one of another Chapter.
    Request {
        decision_position: u64,
        chapters: Vec<ShownChapter>,
        open_candidates: Vec<OpenCandidate>,
        limited_blocks: Vec<LimitedBlock>,
    },
    /// The result of the settled call `call_position` of the response of `decision_position`.
    ToolResult {
        decision_position: u64,
        call_position: i32,
        chapters: Vec<ShownChapter>,
    },
}

/// The Blocks of one Chapter Revision that the Run got, in Block order: the identity and the text of each one.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GotChapterBlocks {
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: Vec<(String, String)>,
}

/// Each Chapter whose revision the Working text of the request record gives, with that revision.
/// A Chapter of the record is in the Working text when its revision is the version of a selected
/// Working Target source. At a Writing Boundary, the request shows only its target Blocks of the Chapter of
/// the Insertion Point and of each later one. Each later Chapter of the record has a limited Block
/// (`BoundaryRequest::text`), so a Chapter with none is an earlier one, and its text is whole.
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
    let boundary = match &requirement.writing_scope {
        Some(WritingScope::PermittedPrefix { insertion_point }) => Some(insertion_point),
        Some(WritingScope::NoLaterText { .. } | WritingScope::WholeBookReview) | None => None,
    };
    let limited_to = |chapter_id: &str, block_ids: &[String]| {
        let limited = boundary.is_some_and(|point| {
            let mut blocks = requirement.limited_blocks.iter();
            point.chapter_id == chapter_id || blocks.any(|block| block.chapter_id == chapter_id)
        });
        limited.then(|| block_ids.to_vec())
    };
    let chapters: Vec<ShownChapter> = match &requirement.passage_targets {
        Some(targets) => (targets.iter())
            .map(|target| ShownChapter {
                chapter_id: target.chapter_id.clone(),
                revision_id: target.base_authoritative_revision_id.clone(),
                open_candidates: candidates_of(&target.chapter_id),
                read_blocks: limited_to(&target.chapter_id, &target.manuscript_block_ids),
            })
            .collect(),
        None => (requirement.chapter_id.clone())
            .zip(requirement.chapter_revision_id.clone())
            .map(|(chapter_id, revision_id)| ShownChapter {
                open_candidates: candidates_of(&chapter_id),
                read_blocks: limited_to(
                    &chapter_id,
                    (requirement.proposal_target_block_ids.as_deref()).unwrap_or_default(),
                ),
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

/// The last text that the Run got: the revision of each Chapter, and the open suggestion of each
/// Block.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct LastGot {
    pub revisions: BTreeMap<String, String>,
    /// Each Chapter text of the facts, oldest first.
    pub shown: Vec<ShownChapter>,
    pub open_candidates: Vec<OpenCandidate>,
    /// The Blocks whose last text the Run got as one range, or only because the author named them.
    pub limited_blocks: Vec<LimitedBlock>,
    /// The Chapters that the last request with their text showed in part.
    pub limited_chapters: BTreeSet<String>,
}

/// The last text that the Run got. The request of a decision position comes before the results of
/// the calls of its response, and those results come in call order. For each Block, the newest fact
/// that tells its open suggestion counts, a request and a read alike.
pub fn last_got(mut facts: Vec<GotChapters>) -> LastGot {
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
    let mut last = LastGot::default();
    let open = &mut last.open_candidates;
    for fact in facts {
        let (chapters, named, limited) = match fact {
            GotChapters::Request {
                chapters,
                open_candidates,
                limited_blocks,
                ..
            } => {
                for shown in &chapters {
                    match shown.read_blocks {
                        Some(_) => last.limited_chapters.insert(shown.chapter_id.clone()),
                        None => last.limited_chapters.remove(&shown.chapter_id),
                    };
                }
                (chapters, open_candidates, limited_blocks)
            }
            GotChapters::ToolResult { chapters, .. } => (chapters, Vec::new(), Vec::new()),
        };
        for shown in chapters {
            last.limited_blocks.retain(|earlier| {
                earlier.chapter_id != shown.chapter_id
                    || (shown.read_blocks.as_ref())
                        .is_some_and(|blocks| !blocks.contains(&earlier.manuscript_block_id))
            });
            if let Some(candidates) = shown.open_candidates.clone() {
                open.retain(|earlier| {
                    earlier.chapter_id != shown.chapter_id
                        || (shown.read_blocks.as_ref())
                            .is_some_and(|blocks| !blocks.contains(&earlier.manuscript_block_id))
                });
                open.extend(candidates);
            }
            (last.revisions).insert(shown.chapter_id.clone(), shown.revision_id.clone());
            last.shown.push(shown);
        }
        for candidate in named {
            open.retain(|earlier| earlier.manuscript_block_id != candidate.manuscript_block_id);
            open.push(candidate);
        }
        for block in limited {
            (last.limited_blocks)
                .retain(|earlier| earlier.manuscript_block_id != block.manuscript_block_id);
            last.limited_blocks.push(block);
        }
    }
    last
}

/// The open set of the request targets `request`, the Chapters `got`, and the facts `last` that the Run
/// got last. The Chapters come in
/// the order of their first request target, and then the other Chapters of `got`. A Chapter of
/// `got` gives each Block of its revision in Block order: a Block with an open suggestion, a
/// joinable block of the request (ADR 0071), or a Chapter block with that revision as its base.
/// Each other Chapter keeps its request targets in order. A Chapter that the last request showed in part
/// gives only the Blocks that a text of the Run shows.
pub fn open_set(
    request: &[DeclaredLocation],
    got: &[GotChapterBlocks],
    last: &LastGot,
) -> Vec<DeclaredLocation> {
    let reads = crate::latest_reads(&last.shown);
    let is_target = |location: &DeclaredLocation| {
        !last.limited_chapters.contains(&location.chapter_id)
            || reads.iter().any(|read| {
                read.chapter_id == location.chapter_id
                    && (read.read_blocks.as_ref())
                        .is_none_or(|blocks| blocks.contains(&location.block_id))
            })
    };
    let limited = |block_id: &str| {
        (last.limited_blocks.iter())
            .find(|limited| limited.is_part() && limited.manuscript_block_id == block_id)
            .cloned()
    };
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
                Some(chapter) => chapter_group(chapter, request, &last.open_candidates),
                None => (request.iter())
                    .filter(|target| target.chapter_id == chapter_id)
                    .cloned()
                    .collect(),
            },
        )
        .filter(is_target)
        .map(|location| DeclaredLocation {
            limited: limited(&location.block_id),
            ..location
        })
        .collect()
}

fn chapter_group(
    chapter: &GotChapterBlocks,
    request: &[DeclaredLocation],
    candidates: &[OpenCandidate],
) -> Vec<DeclaredLocation> {
    let location = |(block_id, text): &(String, String)| {
        let candidate =
            (candidates.iter()).find(|candidate| candidate.manuscript_block_id == *block_id);
        let joinable = request.iter().find(|target| {
            target.chapter_id == chapter.chapter_id
                && target.block_id == *block_id
                && matches!(target.kind, DeclaredTargetKind::JoinableBlock { .. })
        });
        match (candidate, joinable) {
            (Some(candidate), _) => DeclaredLocation {
                chapter_id: chapter.chapter_id.clone(),
                block_id: block_id.clone(),
                base_revision_id: candidate.base_authoritative_revision_id.clone(),
                kind: DeclaredTargetKind::PendingCandidate,
                block_text: None,
                limited: None,
            },
            (None, Some(joinable)) => DeclaredLocation {
                block_text: Some(text.clone()),
                ..joinable.clone()
            },
            (None, None) => DeclaredLocation {
                chapter_id: chapter.chapter_id.clone(),
                block_id: block_id.clone(),
                base_revision_id: chapter.revision_id.clone(),
                kind: DeclaredTargetKind::ChapterBlock,
                block_text: Some(text.clone()),
                limited: None,
            },
        }
    };
    chapter.blocks.iter().map(location).collect()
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
