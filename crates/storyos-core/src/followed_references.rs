//! How the Selection References of a Run follow its Proposals and the heads of its Chapters.

use crate::writing_scope::{Align, Side, follow_point, moved};
use crate::{
    AdmittedSelection, LimitedBlock, ManuscriptBlock, SelectionReference, TextPoint, WritingScope,
    select_candidate_text, select_chapter_text,
};

/// The entry of the candidate of `admitted` in the `limited` Blocks of the request that showed it.
fn limited_block<'a>(
    admitted: &AdmittedSelection,
    limited: &'a [LimitedBlock],
) -> Option<&'a LimitedBlock> {
    (limited.iter()).find(|block| {
        block.is_part() && admitted.manuscript_block_ids == [block.manuscript_block_id.as_str()]
    })
}

/// The references `admitted` as the request shows them: a candidate of `limited` has only its shown range.
pub fn shown_references(
    admitted: &[AdmittedSelection],
    limited: &[LimitedBlock],
) -> Vec<AdmittedSelection> {
    let mut shown = admitted.to_vec();
    for reference in &mut shown {
        if let Some(block) = limited_block(reference, limited)
            && let Some(text) = &mut reference.candidate_text
        {
            *text = block.shown(text).unwrap_or_default().to_owned();
        }
    }
    shown
}

/// Move the candidate references of a revised Proposal to its new revision. Each Operation of
/// the Proposal shares the revision. The revised candidate gets a new text, so its reference
/// covers all of that text. The ranges of the other Operations stay. A reference that an earlier
/// location of the same growth already moved to the new revision still gets its new range. A reference
/// to a candidate of `limited` covers only the range that the request showed, and it goes out when no text of
/// the range stays.
pub fn advance_candidate_references(
    references: &mut Vec<AdmittedSelection>,
    revised: &super::ProposalCandidateTarget,
    new_revision_id: &str,
    new_text: &str,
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
            && *proposal_id == revised.proposal_id
            && (*revision_id == revised.revision_id || revision_id == new_revision_id)
        {
            *revision_id = new_revision_id.to_owned();
            if *operation_id == revised.operation_id {
                (*start_offset, *end_offset) = range_of(new_text, shown);
                admitted.candidate_text = Some(new_text.to_owned());
                return select_candidate_text(new_text, *start_offset, *end_offset).is_some();
            }
        }
        true
    });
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
                    let range = |align| {
                        let place = |units, side| moved_units(units, side, align, earlier, now);
                        (
                            place(*start_offset, Side::RangeStart),
                            place(*end_offset, Side::RangeEnd),
                        )
                    };
                    (*start_offset, *end_offset) =
                        shorter([Align::Start, Align::End].map(range), |(start, end)| {
                            end.saturating_sub(*start) as usize
                        });
                    return *start_offset < *end_offset;
                }
                Some(_) | None => (*start_offset, *end_offset) = range_of(now, None),
            }
        }
        true
    });
}

/// The shorter of two places of one range, but not an empty one when the other has text. With equal characters
/// at a change, the longer one can have text that came in outside the range.
fn shorter<T>([first, second]: [T; 2], length: impl Fn(&T) -> usize) -> T {
    let order = |one: &T| length(one).checked_sub(1).unwrap_or(usize::MAX);
    match order(&second) < order(&first) {
        true => second,
        false => first,
    }
}

/// The UTF-16 offset in `now` of the edge `units` of a range of `earlier`.
fn moved_units(units: u32, side: Side, align: Align, earlier: &str, now: &str) -> u32 {
    let wanted = usize::try_from(units).unwrap_or(usize::MAX);
    let at = (earlier.chars())
        .scan(0, |length, char| {
            *length += char.len_utf16();
            (*length <= wanted).then_some(())
        })
        .count();
    let (earlier, now): (Vec<char>, Vec<char>) = (earlier.chars().collect(), now.chars().collect());
    let place = moved(at, side, align, &earlier, &now);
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

/// Move a Chapter text reference of a RunStep with the Writing Scope `scope` from its base to the head
/// `head_revision_id` of its Chapter. At a Writing Boundary the range does not grow.
pub fn follow_chapter_selection(
    reference: &SelectionReference,
    scope: Option<&WritingScope>,
    base: &[ManuscriptBlock],
    head_revision_id: &str,
    head: &[ManuscriptBlock],
) -> Option<ChapterHeadPlace> {
    match scope {
        Some(WritingScope::PermittedPrefix { .. }) => {
            follow_selected_range(reference, base, head_revision_id, head)
        }
        Some(WritingScope::NoLaterText { .. } | WritingScope::WholeBookReview) | None => {
            follow_chapter_head(
                reference,
                &texts_of(base),
                head_revision_id,
                &texts_of(head),
            )
        }
    }
}

/// The `(block id, text)` pairs of `blocks`.
fn texts_of(blocks: &[ManuscriptBlock]) -> Vec<(String, String)> {
    (blocks.iter())
        .map(|block| (block.manuscript_block_id.clone(), block.text.clone()))
        .collect()
}

/// Move a Chapter text reference from its base to the head `head_revision_id` of its Chapter.
/// `base` and `head` are the `(block id, text)` pairs of the two revisions in block
/// order. A start or an end whose block has the same text in the head stays. A changed or removed
/// start moves to offset 0 of the first covered block in the head, and a changed or removed end
/// to the end of the last covered block in the head. `None` leaves the reference as it is: the
/// reference is not a Chapter text reference, its base is the head, or its range has no text at
/// its base.
fn follow_chapter_head(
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
fn follow_selected_range(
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
    if base_authoritative_revision_id == head_revision_id {
        return None;
    }
    select_chapter_text(&texts_of(base), start, end)?;
    let head_texts = texts_of(head);
    let range = |align| {
        follow_point(start, Side::RangeStart, align, base, head)
            .zip(follow_point(end, Side::RangeEnd, align, base, head))
            .and_then(|(start, end)| {
                let (text, _) = select_chapter_text(&head_texts, &start, &end)?;
                Some((start, end, text.len()))
            })
    };
    let range = shorter([Align::Start, Align::End].map(range), |range| {
        (range.as_ref()).map_or(0, |(.., length)| *length)
    });
    Some(match range {
        Some((start, end, _)) => ChapterHeadPlace::Moved(SelectionReference::ChapterText {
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
        moved.extend(added.into_iter().filter_map(|candidate| {
            let shown = (limited.iter())
                .find(|block| block.manuscript_block_id == candidate.manuscript_block_id);
            let (start_offset, end_offset) = range_of(candidate.candidate_text, shown);
            // With no text in the range that the request showed, no reference stays.
            let selected =
                select_candidate_text(candidate.candidate_text, start_offset, end_offset)?;
            Some(AdmittedSelection {
                reference: SelectionReference::ProposalCandidateText {
                    chapter_id: candidate.chapter_id.to_owned(),
                    proposal_id: candidate.target.proposal_id.clone(),
                    operation_id: candidate.target.operation_id.clone(),
                    revision_id: candidate.target.revision_id.clone(),
                    start_offset,
                    end_offset,
                },
                selected_text: Some(selected),
                manuscript_block_ids: vec![candidate.manuscript_block_id.to_owned()],
                candidate_text: Some(candidate.candidate_text.to_owned()),
            })
        }));
    }
    moved
}

#[cfg(test)]
#[path = "followed_references_tests.rs"]
mod tests;
