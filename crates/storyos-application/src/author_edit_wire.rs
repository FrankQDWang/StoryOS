use storyos_contracts as wire;

/// Map the exact public unit list to the Core domain input.
pub fn author_edit_units_from_wire(
    units: &[wire::AuthorEditUnit],
) -> Vec<storyos_core::AuthorEditUnit> {
    units
        .iter()
        .map(|unit| storyos_core::AuthorEditUnit {
            normalized_primitives: unit
                .normalized_primitives
                .iter()
                .map(|primitive| match primitive {
                    wire::AuthorEditPrimitive::ReplaceSelection { from, to, text } => {
                        storyos_core::AuthorEditPrimitive::ReplaceSelection {
                            from: *from,
                            to: *to,
                            text: text.clone(),
                        }
                    }
                    wire::AuthorEditPrimitive::ReplaceBlockSelection {
                        manuscript_block_id,
                        from,
                        to,
                        text,
                    } => storyos_core::AuthorEditPrimitive::ReplaceBlockSelection {
                        manuscript_block_id: manuscript_block_id.clone(),
                        from: *from,
                        to: *to,
                        text: text.clone(),
                    },
                    wire::AuthorEditPrimitive::SplitBlock {
                        manuscript_block_id,
                        offset,
                        new_manuscript_block_id,
                    } => storyos_core::AuthorEditPrimitive::SplitBlock {
                        manuscript_block_id: manuscript_block_id.clone(),
                        offset: *offset,
                        new_manuscript_block_id: new_manuscript_block_id.clone(),
                    },
                    wire::AuthorEditPrimitive::JoinBlocks {
                        left_manuscript_block_id,
                        right_manuscript_block_id,
                    } => storyos_core::AuthorEditPrimitive::JoinBlocks {
                        left_manuscript_block_id: left_manuscript_block_id.clone(),
                        right_manuscript_block_id: right_manuscript_block_id.clone(),
                    },
                    wire::AuthorEditPrimitive::MoveBlock {
                        manuscript_block_id,
                        to_index,
                    } => storyos_core::AuthorEditPrimitive::MoveBlock {
                        manuscript_block_id: manuscript_block_id.clone(),
                        to_index: *to_index,
                    },
                    wire::AuthorEditPrimitive::RetypeBlock {
                        manuscript_block_id,
                        block_kind,
                    } => storyos_core::AuthorEditPrimitive::RetypeBlock {
                        manuscript_block_id: manuscript_block_id.clone(),
                        block_kind: match block_kind {
                            wire::ManuscriptBlockKind::Paragraph => {
                                storyos_core::ManuscriptBlockKind::Paragraph
                            }
                            wire::ManuscriptBlockKind::Heading => {
                                storyos_core::ManuscriptBlockKind::Heading
                            }
                        },
                    },
                    wire::AuthorEditPrimitive::SetFirstLine {
                        manuscript_block_id,
                        first_line,
                    } => storyos_core::AuthorEditPrimitive::SetFirstLine {
                        manuscript_block_id: manuscript_block_id.clone(),
                        first_line: first_line.map(first_line_from_wire),
                    },
                })
                .collect(),
            selection_snapshot: storyos_core::SelectionSnapshot {
                coordinate_profile: unit.selection_snapshot.coordinate_profile.clone(),
                from: unit.selection_snapshot.from,
                to: unit.selection_snapshot.to,
            },
        })
        .collect()
}

/// The Core first line of a public one (ADR 0126).
pub fn first_line_from_wire(first_line: wire::FirstLine) -> storyos_core::FirstLine {
    match first_line {
        wire::FirstLine::Indented => storyos_core::FirstLine::Indented,
        wire::FirstLine::Flush => storyos_core::FirstLine::Flush,
    }
}

/// The public first line of a Core one (ADR 0126).
pub fn first_line_to_wire(first_line: storyos_core::FirstLine) -> wire::FirstLine {
    match first_line {
        storyos_core::FirstLine::Indented => wire::FirstLine::Indented,
        storyos_core::FirstLine::Flush => wire::FirstLine::Flush,
    }
}
