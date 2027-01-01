//! The exact text ranges that the author adds to one assistant message (ADR 0062).

use serde::{Deserialize, Serialize};

use crate::writing_scope::{Side, follow_point, moved};
use crate::{LimitedBlock, ManuscriptBlock};

/// The most references that one assistant message can hold.
pub const SELECTION_REFERENCE_LIMIT: usize = 8;

/// One block and one UTF-16 code unit offset in its text.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TextPoint {
    pub manuscript_block_id: String,
    pub offset: u32,
}

/// One exact text range of a Chapter Revision or of a pending Proposal candidate.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SelectionReference {
    ChapterText {
        chapter_id: String,
        base_authoritative_revision_id: String,
        start: TextPoint,
        end: TextPoint,
    },
    ProposalCandidateText {
        chapter_id: String,
        proposal_id: String,
        operation_id: String,
        revision_id: String,
        start_offset: u32,
        end_offset: u32,
    },
}

impl SelectionReference {
    pub fn chapter_id(&self) -> &str {
        match self {
            Self::ChapterText { chapter_id, .. }
            | Self::ProposalCandidateText { chapter_id, .. } => chapter_id,
        }
    }

    /// The pending candidate that a candidate reference names.
    pub fn candidate_target(&self) -> Option<super::ProposalCandidateTarget> {
        match self {
            Self::ChapterText { .. } => None,
            Self::ProposalCandidateText {
                proposal_id,
                operation_id,
                revision_id,
                ..
            } => Some(super::ProposalCandidateTarget {
                proposal_id: proposal_id.clone(),
                operation_id: operation_id.clone(),
                revision_id: revision_id.clone(),
            }),
        }
    }
}

/// One reference with the exact text and the blocks that the assembly read from its base.
/// An unavailable reference has no text and no blocks.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AdmittedSelection {
    pub reference: SelectionReference,
    pub selected_text: Option<String>,
    pub manuscript_block_ids: Vec<String>,
    /// All of the candidate text of an available candidate reference. The Operations of one
    /// Proposal share a revision, so this text identifies the candidate of one Operation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate_text: Option<String>,
}

impl AdmittedSelection {
    /// The pending candidate and all of its text, when this reference is an available candidate.
    pub fn candidate(&self) -> Option<(super::ProposalCandidateTarget, &str)> {
        Some((
            self.reference.candidate_target()?,
            self.candidate_text.as_deref()?,
        ))
    }
}

/// The entry of the candidate of `admitted` in the `limited` Blocks of the request that showed it.
fn limited_block<'a>(
    admitted: &AdmittedSelection,
    limited: &'a [LimitedBlock],
) -> Option<&'a LimitedBlock> {
    (limited.iter()).find(|block| {
        block.is_part() && admitted.manuscript_block_ids == [block.manuscript_block_id.as_str()]
    })
}

/// Move the candidate references of a revised Proposal to its new revision. Each Operation of
/// the Proposal shares the revision. The revised candidate gets a new text, so its reference
/// covers all of that text. The ranges of the other Operations stay. A reference that an earlier
/// location of the same growth already moved to the new revision still gets its new range. A reference
/// to a candidate of `limited` covers only the range that the request showed.
pub fn advance_candidate_references<'a>(
    references: impl IntoIterator<Item = &'a mut AdmittedSelection>,
    revised: &super::ProposalCandidateTarget,
    new_revision_id: &str,
    new_text: &str,
    limited: &[LimitedBlock],
) {
    for admitted in references {
        let shown = limited_block(admitted, limited);
        if let SelectionReference::ProposalCandidateText {
            proposal_id,
            operation_id,
            revision_id,
            start_offset,
            end_offset,
            ..
        } = &mut admitted.reference
            && *proposal_id == revised.proposal_id
            && (*revision_id == revised.revision_id || revision_id == new_revision_id)
        {
            *revision_id = new_revision_id.to_owned();
            if *operation_id == revised.operation_id {
                (*start_offset, *end_offset) = range_of(new_text, shown);
                admitted.candidate_text = Some(new_text.to_owned());
            }
        }
    }
}

/// The UTF-16 range of `text` that the request showed: all of it, or the range of `shown`.
fn range_of(text: &str, shown: Option<&LimitedBlock>) -> (u32, u32) {
    match shown {
        Some(shown) => shown.shown_units(text),
        None => (
            0,
            u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX),
        ),
    }
}

/// The current revision of one pending candidate, and all of its text.
pub struct CurrentCandidate<'a> {
    pub target: super::ProposalCandidateTarget,
    pub candidate_text: &'a str,
}

/// Move each candidate reference to the current revision of its candidate in `current`.
/// A reference whose candidate text changed covers all of the current text. The other
/// references keep their ranges. A reference to a candidate of `limited` follows the change as its range does,
/// and it goes out when no text of the range stays.
pub fn follow_current_candidates(
    references: &mut Vec<AdmittedSelection>,
    current: &[CurrentCandidate<'_>],
    limited: &[LimitedBlock],
) {
    references.retain_mut(|admitted| {
        let shown = limited_block(admitted, limited);
        if let SelectionReference::ProposalCandidateText {
            proposal_id,
            operation_id,
            revision_id,
            start_offset,
            end_offset,
            ..
        } = &mut admitted.reference
            && let Some(candidate) = current.iter().find(|candidate| {
                candidate.target.proposal_id == *proposal_id
                    && candidate.target.operation_id == *operation_id
            })
            && candidate.target.revision_id != *revision_id
        {
            revision_id.clone_from(&candidate.target.revision_id);
            let now = candidate.candidate_text;
            match admitted.candidate_text.as_deref() {
                Some(earlier) if earlier == now => {}
                Some(earlier) if shown.is_some() => {
                    let place = |units, side| moved_units(units, side, earlier, now);
                    *start_offset = place(*start_offset, Side::RangeStart);
                    *end_offset = place(*end_offset, Side::RangeEnd);
                    return *start_offset < *end_offset;
                }
                Some(_) | None => (*start_offset, *end_offset) = range_of(now, None),
            }
        }
        true
    });
}

/// The UTF-16 offset in `now` of the edge `units` of a range of `earlier`.
fn moved_units(units: u32, side: Side, earlier: &str, now: &str) -> u32 {
    let wanted = usize::try_from(units).unwrap_or(usize::MAX);
    let at = (earlier.chars())
        .scan(0, |length, char| {
            *length += char.len_utf16();
            (*length <= wanted).then_some(())
        })
        .count();
    let (earlier, now): (Vec<char>, Vec<char>) = (earlier.chars().collect(), now.chars().collect());
    let place = moved(at, side, &earlier, &now);
    let units: usize = now[..place].iter().map(|char| char.len_utf16()).sum();
    u32::try_from(units).unwrap_or(u32::MAX)
}

/// The place of a Chapter text reference in the current head of its Chapter (ADR 0085).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChapterHeadPlace {
    /// The reference with the head as its base and the range of the rule.
    Moved(SelectionReference),
    /// No text of the covered blocks is in the head, so the Run drops the reference.
    Dropped,
}

/// Move a Chapter text reference from its base to the head `head_revision_id` of its Chapter.
/// `base` and `head` are the `(block id, text)` pairs of the two revisions in block
/// order. A start or an end whose block has the same text in the head stays. A changed or removed
/// start moves to offset 0 of the first covered block in the head, and a changed or removed end
/// to the end of the last covered block in the head. `None` leaves the reference as it is: the
/// reference is not a Chapter text reference, its base is the head, or its range has no text at
/// its base.
pub fn follow_chapter_head(
    reference: &SelectionReference,
    base: &[(String, String)],
    head_revision_id: &str,
    head: &[(String, String)],
) -> Option<ChapterHeadPlace> {
    let SelectionReference::ChapterText {
        chapter_id,
        base_authoritative_revision_id,
        start,
        end,
    } = reference
    else {
        return None;
    };
    if base_authoritative_revision_id == head_revision_id {
        return None;
    }
    let (_, covered) = select_chapter_text(base, start, end)?;
    let in_head: Vec<&(String, String)> =
        head.iter().filter(|(id, _)| covered.contains(id)).collect();
    let (Some((first, _)), Some((last, last_text))) = (in_head.first(), in_head.last()) else {
        return Some(ChapterHeadPlace::Dropped);
    };
    fn block_text<'a>(blocks: &'a [(String, String)], point: &TextPoint) -> Option<&'a str> {
        blocks
            .iter()
            .find(|(id, _)| *id == point.manuscript_block_id)
            .map(|(_, text)| text.as_str())
    }
    let unchanged = |point: &TextPoint| {
        block_text(head, point).is_some_and(|current| block_text(base, point) == Some(current))
    };
    let start = if unchanged(start) {
        start.clone()
    } else {
        TextPoint {
            manuscript_block_id: first.clone(),
            offset: 0,
        }
    };
    let end = if unchanged(end) {
        end.clone()
    } else {
        TextPoint {
            manuscript_block_id: last.clone(),
            offset: u32::try_from(last_text.encode_utf16().count()).unwrap_or(u32::MAX),
        }
    };
    // A reference whose text the author removed disappears with no sentence.
    if select_chapter_text(head, &start, &end).is_none() {
        return Some(ChapterHeadPlace::Dropped);
    }
    Some(ChapterHeadPlace::Moved(SelectionReference::ChapterText {
        chapter_id: chapter_id.clone(),
        base_authoritative_revision_id: head_revision_id.to_owned(),
        start,
        end,
    }))
}

/// Move a Chapter text reference of a request at a Writing Boundary to the head `head_revision_id` of its
/// Chapter, as the Insertion Point moves. The range does not grow, so text that the author adds outside it
/// stays out. `None` leaves the reference as `follow_chapter_head` does.
pub fn follow_selected_range(
    reference: &SelectionReference,
    base: &[ManuscriptBlock],
    head_revision_id: &str,
    head: &[ManuscriptBlock],
) -> Option<ChapterHeadPlace> {
    let SelectionReference::ChapterText {
        chapter_id,
        base_authoritative_revision_id,
        start,
        end,
    } = reference
    else {
        return None;
    };
    let pairs = |blocks: &[ManuscriptBlock]| -> Vec<_> {
        (blocks.iter())
            .map(|block| (block.manuscript_block_id.clone(), block.text.clone()))
            .collect()
    };
    if base_authoritative_revision_id == head_revision_id {
        return None;
    }
    select_chapter_text(&pairs(base), start, end)?;
    let range = follow_point(start, Side::RangeStart, base, head)
        .zip(follow_point(end, Side::RangeEnd, base, head))
        .filter(|(start, end)| select_chapter_text(&pairs(head), start, end).is_some());
    Some(match range {
        Some((start, end)) => ChapterHeadPlace::Moved(SelectionReference::ChapterText {
            chapter_id: chapter_id.clone(),
            base_authoritative_revision_id: head_revision_id.to_owned(),
            start,
            end,
        }),
        None => ChapterHeadPlace::Dropped,
    })
}

/// One pending candidate that a Proposal Growth revised or added, at its new Revision.
pub struct GrownCandidate<'a> {
    pub chapter_id: &'a str,
    pub manuscript_block_id: &'a str,
    pub target: super::ProposalCandidateTarget,
    pub candidate_text: &'a str,
}

/// Move the Chapter references of the joined blocks of a Proposal Growth to the candidates of
/// their new Operations (ADR 0071). A grown candidate that a reference already names is the
/// revised candidate. Each joined candidate gets one reference to all of its text, in the place of
/// the first Chapter reference that covers its block. A Chapter reference that covers a joined block
/// stays only when it also covers a block that did not grow. A removal has no candidate, so the
/// Chapter reference of its block stays (ADR 0116). A reference to a joined candidate of `limited` covers only
/// the range that the request showed.
pub fn reference_joined_candidates(
    references: Vec<AdmittedSelection>,
    grown: &[GrownCandidate<'_>],
    limited: &[LimitedBlock],
) -> Vec<AdmittedSelection> {
    let grown: Vec<&GrownCandidate<'_>> = grown
        .iter()
        .filter(|candidate| !candidate.candidate_text.is_empty())
        .collect();
    let joined: Vec<&GrownCandidate<'_>> = grown
        .iter()
        .copied()
        .filter(|candidate| {
            !references.iter().any(|admitted| {
                admitted.reference.candidate_target().is_some_and(|target| {
                    target.proposal_id == candidate.target.proposal_id
                        && target.operation_id == candidate.target.operation_id
                })
            })
        })
        .collect();
    let mut moved = Vec::with_capacity(references.len() + joined.len());
    let mut referenced: Vec<&GrownCandidate<'_>> = Vec::with_capacity(joined.len());
    for admitted in references {
        let SelectionReference::ChapterText { chapter_id, .. } = &admitted.reference else {
            moved.push(admitted);
            continue;
        };
        let covers = |candidate: &GrownCandidate<'_>| {
            candidate.chapter_id == chapter_id
                && admitted
                    .manuscript_block_ids
                    .iter()
                    .any(|block| block == candidate.manuscript_block_id)
        };
        let covers_joined = joined.iter().any(|candidate| covers(candidate));
        let added: Vec<&GrownCandidate<'_>> = joined
            .iter()
            .copied()
            .filter(|candidate| {
                covers(candidate)
                    && !referenced
                        .iter()
                        .any(|known| std::ptr::eq(*known, *candidate))
            })
            .collect();
        referenced.extend(&added);
        let keep = !covers_joined
            || admitted.manuscript_block_ids.iter().any(|block| {
                !grown.iter().any(|candidate| {
                    candidate.chapter_id == chapter_id && candidate.manuscript_block_id == block
                })
            });
        if keep {
            moved.push(admitted);
        }
        moved.extend(added.into_iter().map(|candidate| {
            let shown = (limited.iter())
                .find(|block| block.manuscript_block_id == candidate.manuscript_block_id);
            let (start_offset, end_offset) = range_of(candidate.candidate_text, shown);
            AdmittedSelection {
                reference: SelectionReference::ProposalCandidateText {
                    chapter_id: candidate.chapter_id.to_owned(),
                    proposal_id: candidate.target.proposal_id.clone(),
                    operation_id: candidate.target.operation_id.clone(),
                    revision_id: candidate.target.revision_id.clone(),
                    start_offset,
                    end_offset,
                },
                selected_text: select_candidate_text(
                    candidate.candidate_text,
                    start_offset,
                    end_offset,
                ),
                manuscript_block_ids: vec![candidate.manuscript_block_id.to_owned()],
                candidate_text: Some(candidate.candidate_text.to_owned()),
            }
        }));
    }
    moved
}

/// The references of a Run after a steering input adds its references (ADR 0062). A reference
/// that the Run already has does not go in again, so the order of the first entry stays.
pub fn merge_steering_references(
    run: impl IntoIterator<Item = SelectionReference>,
    added: &[SelectionReference],
) -> Vec<SelectionReference> {
    let mut merged: Vec<_> = run.into_iter().collect();
    for reference in added {
        if !merged.contains(reference) {
            merged.push(reference.clone());
        }
    }
    merged
}

/// A reference with no selected text blocks the assembly, unless it is a reference to a removal
/// Operation (ADR 0116). The admission of a version refuses the same references (ADR 0138).
pub fn selection_references_unavailable(
    references: &[AdmittedSelection],
    removals: &[SelectionReference],
) -> bool {
    references
        .iter()
        .any(|admitted| admitted.selected_text.is_none() && !removals.contains(&admitted.reference))
}

/// Complete a passage collection record with the referenced candidate texts and the admitted
/// references. A reference to a removal Operation has no candidate, so the request skips it
/// (ADR 0116). Another unavailable reference blocks the assembly.
pub fn assemble_selection_references(
    mut record: super::CurrentPassageAssemblyRecord,
    source: &super::CurrentPassageAssembly,
    candidate_texts: &[(String, String)],
    mut references: Vec<AdmittedSelection>,
    removals: &[SelectionReference],
) -> super::CurrentPassageAssemblyRecord {
    references.retain(|admitted| !removals.contains(&admitted.reference));
    crate::assemble_candidate_context::add_working_texts(&mut record, source, candidate_texts);
    if selection_references_unavailable(&references, removals) {
        crate::assemble_candidate_context::block(
            &mut record,
            super::ContextBlockReason::WorkingTargetRevisionUnavailable,
        );
    }
    record.operation_requirement.selection_references = Some(references);
    record
}

/// The exact text of a Chapter range over the `(block id, text)` pairs of its base, in block
/// order, with the blocks it covers. A reversed, empty, or out-of-range selection has none.
pub fn select_chapter_text(
    blocks: &[(String, String)],
    start: &TextPoint,
    end: &TextPoint,
) -> Option<(String, Vec<String>)> {
    let index = |point: &TextPoint| {
        blocks
            .iter()
            .position(|(id, _)| *id == point.manuscript_block_id)
    };
    let (first, last) = (index(start)?, index(end)?);
    if first > last {
        return None;
    }
    let covered = &blocks[first..=last];
    let mut parts = Vec::with_capacity(covered.len());
    for (position, (_, text)) in covered.iter().enumerate() {
        let from = if position == 0 { start.offset } else { 0 };
        let to = if position + 1 == covered.len() {
            end.offset
        } else {
            u32::try_from(text.encode_utf16().count()).ok()?
        };
        parts.push(utf16_range(text, from, to)?);
    }
    let text = parts.join("\n");
    (!text.is_empty()).then(|| (text, covered.iter().map(|(id, _)| id.clone()).collect()))
}

/// The exact non-empty text between two UTF-16 offsets of a candidate text. An empty candidate,
/// for example after the author removed all of its text, has the empty selection (ADR 0085).
pub fn select_candidate_text(text: &str, start: u32, end: u32) -> Option<String> {
    utf16_range(text, start, end).filter(|selected| !selected.is_empty() || text.is_empty())
}

/// A range that splits a surrogate pair or passes the end of the text has no text.
fn utf16_range(text: &str, start: u32, end: u32) -> Option<String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let range = usize::try_from(start).ok()?..usize::try_from(end).ok()?;
    String::from_utf16(units.get(range)?).ok()
}

#[cfg(test)]
#[path = "selection_reference_tests.rs"]
mod tests;
