use super::{ApiError, invalid_request_shape, valid_uuid};
use storyos_contracts::{
    InsertionPoint, SelectionCoordinateProfile, SelectionPoint, SelectionReference,
};

/// The core references of a request, after the shape checks that need no Project data. An
/// empty or reversed range goes on to the Context Assembly, which blocks it.
pub(super) fn resolve(
    references: &[SelectionReference],
) -> Result<Vec<storyos_core::SelectionReference>, ApiError> {
    if references.is_empty() || references.len() > storyos_core::SELECTION_REFERENCE_LIMIT {
        return Err(invalid_request_shape());
    }
    let mut resolved = Vec::with_capacity(references.len());
    for reference in references {
        let core = match reference {
            SelectionReference::ChapterText {
                chapter_id,
                base_authoritative_revision_id,
                coordinate_profile: SelectionCoordinateProfile::Utf16CodeUnitV1,
                start,
                end,
            } => {
                for id in [
                    chapter_id,
                    base_authoritative_revision_id,
                    &start.manuscript_block_id,
                    &end.manuscript_block_id,
                ] {
                    valid_uuid(id)?;
                }
                storyos_core::SelectionReference::ChapterText {
                    chapter_id: chapter_id.clone(),
                    base_authoritative_revision_id: base_authoritative_revision_id.clone(),
                    start: core_point(start),
                    end: core_point(end),
                }
            }
            SelectionReference::ProposalCandidateText {
                chapter_id,
                proposal_id,
                operation_id,
                revision_id,
                coordinate_profile: SelectionCoordinateProfile::Utf16CodeUnitV1,
                start_offset,
                end_offset,
            } => {
                for id in [chapter_id, proposal_id, operation_id, revision_id] {
                    valid_uuid(id)?;
                }
                storyos_core::SelectionReference::ProposalCandidateText {
                    chapter_id: chapter_id.clone(),
                    proposal_id: proposal_id.clone(),
                    operation_id: operation_id.clone(),
                    revision_id: revision_id.clone(),
                    start_offset: *start_offset,
                    end_offset: *end_offset,
                }
            }
        };
        if resolved.contains(&core) {
            return Err(invalid_request_shape());
        }
        resolved.push(core);
    }
    Ok(resolved)
}

/// The core Insertion Point of a request whose Current Chapter is `chapter_id`, after the shape
/// checks.
pub(super) fn insertion_point(
    chapter_id: &str,
    point: &InsertionPoint,
) -> Result<storyos_core::InsertionPoint, ApiError> {
    let InsertionPoint {
        base_authoritative_revision_id,
        coordinate_profile: SelectionCoordinateProfile::Utf16CodeUnitV1,
        point,
    } = point;
    for id in [base_authoritative_revision_id, &point.manuscript_block_id] {
        valid_uuid(id)?;
    }
    Ok(storyos_core::InsertionPoint {
        chapter_id: chapter_id.to_owned(),
        base_authoritative_revision_id: base_authoritative_revision_id.clone(),
        place: storyos_core::InsertionPlace::Caret {
            point: core_point(point),
        },
    })
}

/// The public form of one admitted reference.
pub(super) fn inspect(reference: &storyos_core::SelectionReference) -> SelectionReference {
    match reference {
        storyos_core::SelectionReference::ChapterText {
            chapter_id,
            base_authoritative_revision_id,
            start,
            end,
        } => SelectionReference::ChapterText {
            chapter_id: chapter_id.clone(),
            base_authoritative_revision_id: base_authoritative_revision_id.clone(),
            coordinate_profile: SelectionCoordinateProfile::Utf16CodeUnitV1,
            start: public_point(start),
            end: public_point(end),
        },
        storyos_core::SelectionReference::ProposalCandidateText {
            chapter_id,
            proposal_id,
            operation_id,
            revision_id,
            start_offset,
            end_offset,
        } => SelectionReference::ProposalCandidateText {
            chapter_id: chapter_id.clone(),
            proposal_id: proposal_id.clone(),
            operation_id: operation_id.clone(),
            revision_id: revision_id.clone(),
            coordinate_profile: SelectionCoordinateProfile::Utf16CodeUnitV1,
            start_offset: *start_offset,
            end_offset: *end_offset,
        },
    }
}

fn core_point(point: &SelectionPoint) -> storyos_core::TextPoint {
    storyos_core::TextPoint {
        manuscript_block_id: point.manuscript_block_id.clone(),
        offset: point.offset,
    }
}

fn public_point(point: &storyos_core::TextPoint) -> SelectionPoint {
    SelectionPoint {
        manuscript_block_id: point.manuscript_block_id.clone(),
        offset: point.offset,
    }
}
