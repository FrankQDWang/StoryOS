use super::*;

#[test]
fn upgrade_legacy_string_preserves_exact_unicode_and_one_stable_block() {
    assert_eq!(
        upgrade_legacy_manuscript("A😀B\n雨落在窗沿。", "block-1"),
        ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![ManuscriptBlock {
                manuscript_block_id: "block-1".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "A😀B\n雨落在窗沿。".to_owned(),
                first_line: None,
            }],
        }
    );
}

#[test]
fn empty_legacy_string_becomes_one_empty_paragraph_block() {
    assert_eq!(
        upgrade_legacy_manuscript("", "block-empty"),
        ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![ManuscriptBlock {
                manuscript_block_id: "block-empty".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: String::new(),
                first_line: None,
            }],
        }
    );
}

fn versioned_command() -> ApplyVersionedAuthorEdit {
    ApplyVersionedAuthorEdit {
        chapter_id: "chapter".to_owned(),
        current_authoritative_revision_id: "revision-1".to_owned(),
        current_payload: upgrade_legacy_manuscript("A😀B\n雨", "block-1"),
        expected_authoritative_revision_id: "revision-1".to_owned(),
        expected_proposal_head_revision_ids: Vec::new(),
        current_target_ownership: super::VersionedTargetOwnership::Chapter,
        current_ownership: CurrentOwnershipFacts {
            proposal_head_revision_ids: Vec::new(),
            unresolved_reservation_refs: Vec::new(),
        },
        target_refs: vec!["manuscript:chapter".to_owned()],
        observed_ownership_partition: "authoritative".to_owned(),
        author_edit_units: vec![AuthorEditUnit {
            normalized_primitives: vec![AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: "block-1".to_owned(),
                from: 1,
                to: 3,
                text: "!".to_owned(),
            }],
            selection_snapshot: SelectionSnapshot {
                coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
                from: 1,
                to: 3,
            },
        }],
    }
}

#[test]
fn legacy_replace_against_versioned_payload_is_unsupported() {
    let mut command = versioned_command();
    command.author_edit_units[0].normalized_primitives =
        vec![AuthorEditPrimitive::ReplaceSelection {
            from: 1,
            to: 3,
            text: "!".to_owned(),
        }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::UnsupportedIntentShape)
    );
}

#[test]
fn replace_on_unknown_block_is_invalid_selection() {
    let mut command = versioned_command();
    let AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id,
        ..
    } = &mut command.author_edit_units[0].normalized_primitives[0]
    else {
        panic!("versioned command must target one block")
    };
    *manuscript_block_id = "block-other".to_owned();
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::InvalidSelection)
    );
}

fn two_paragraphs() -> ManuscriptPayload {
    ManuscriptPayload {
        schema_version: MANUSCRIPT_SCHEMA_VERSION,
        coordinate_version: COORDINATE_VERSION,
        blocks: vec![
            ManuscriptBlock {
                manuscript_block_id: "block-left".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "Hello".to_owned(),
                first_line: None,
            },
            ManuscriptBlock {
                manuscript_block_id: "block-right".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "World".to_owned(),
                first_line: None,
            },
        ],
    }
}

fn split_command() -> ApplyVersionedAuthorEdit {
    ApplyVersionedAuthorEdit {
        chapter_id: "chapter".to_owned(),
        current_authoritative_revision_id: "revision-1".to_owned(),
        current_payload: upgrade_legacy_manuscript("HelloWorld", "block-left"),
        expected_authoritative_revision_id: "revision-1".to_owned(),
        expected_proposal_head_revision_ids: Vec::new(),
        current_target_ownership: super::VersionedTargetOwnership::Chapter,
        current_ownership: CurrentOwnershipFacts {
            proposal_head_revision_ids: Vec::new(),
            unresolved_reservation_refs: Vec::new(),
        },
        target_refs: vec!["manuscript:chapter".to_owned()],
        observed_ownership_partition: "authoritative".to_owned(),
        author_edit_units: vec![AuthorEditUnit {
            normalized_primitives: vec![AuthorEditPrimitive::SplitBlock {
                manuscript_block_id: "block-left".to_owned(),
                offset: 5,
                new_manuscript_block_id: "block-right".to_owned(),
            }],
            selection_snapshot: SelectionSnapshot {
                coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
                from: 5,
                to: 5,
            },
        }],
    }
}

#[test]
fn split_keeps_the_starting_fragment_identity_and_assigns_the_new_right_id() {
    assert_eq!(
        apply_versioned_author_edit(&split_command()),
        TransitionOutcome::Applied(two_paragraphs())
    );
}

/// Input that waits behind a save goes in one save with no regard to its kind (ADR 0159), so each
/// unit applies to the result of the unit before it, also after an Enter.
#[test]
fn one_save_applies_an_enter_and_the_letter_after_it_in_their_order() {
    let mut command = split_command();
    let mut letter = command.author_edit_units[0].clone();
    (letter.selection_snapshot.from, letter.selection_snapshot.to) = (0, 0);
    letter.normalized_primitives = vec![AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: "block-right".to_owned(),
        from: 0,
        to: 0,
        text: "x".to_owned(),
    }];
    command.author_edit_units.push(letter);
    let mut expected = two_paragraphs();
    expected.blocks[1].text = "xWorld".to_owned();
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(expected)
    );
}

#[test]
fn join_keeps_the_left_identity_and_drops_the_right_from_current_payload() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::JoinBlocks {
            left_manuscript_block_id: "block-left".to_owned(),
            right_manuscript_block_id: "block-right".to_owned(),
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 5,
            to: 5,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(upgrade_legacy_manuscript("HelloWorld", "block-left"))
    );
}

#[test]
fn join_of_nonadjacent_blocks_is_invalid() {
    let mut command = split_command();
    command.current_payload = ManuscriptPayload {
        schema_version: MANUSCRIPT_SCHEMA_VERSION,
        coordinate_version: COORDINATE_VERSION,
        blocks: vec![
            ManuscriptBlock {
                manuscript_block_id: "block-left".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "Hello".to_owned(),
                first_line: None,
            },
            ManuscriptBlock {
                manuscript_block_id: "block-mid".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "Mid".to_owned(),
                first_line: None,
            },
            ManuscriptBlock {
                manuscript_block_id: "block-right".to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "World".to_owned(),
                first_line: None,
            },
        ],
    };
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::JoinBlocks {
            left_manuscript_block_id: "block-left".to_owned(),
            right_manuscript_block_id: "block-right".to_owned(),
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 5,
            to: 5,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::InvalidSelection)
    );
}

#[test]
fn replace_still_targets_one_block_inside_a_split_payload() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::ReplaceBlockSelection {
            manuscript_block_id: "block-right".to_owned(),
            from: 0,
            to: 5,
            text: "StoryOS".to_owned(),
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 5,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![
                ManuscriptBlock {
                    manuscript_block_id: "block-left".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "Hello".to_owned(),
                    first_line: None,
                },
                ManuscriptBlock {
                    manuscript_block_id: "block-right".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "StoryOS".to_owned(),
                    first_line: None,
                },
            ],
        })
    );
}

#[test]
fn split_at_the_end_keeps_an_empty_right_block_and_the_starting_identity() {
    let mut command = split_command();
    command.current_payload = upgrade_legacy_manuscript("Hello", "block-left");
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![
                ManuscriptBlock {
                    manuscript_block_id: "block-left".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "Hello".to_owned(),
                    first_line: None,
                },
                ManuscriptBlock {
                    manuscript_block_id: "block-right".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: String::new(),
                    first_line: None,
                },
            ],
        })
    );
}

#[test]
fn one_unit_joins_then_replaces_across_adjacent_blocks_atomically() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![
            AuthorEditPrimitive::JoinBlocks {
                left_manuscript_block_id: "block-left".to_owned(),
                right_manuscript_block_id: "block-right".to_owned(),
            },
            AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: "block-left".to_owned(),
                from: 2,
                to: 8,
                text: "X".to_owned(),
            },
        ],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 2,
            to: 8,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(upgrade_legacy_manuscript("HeXld", "block-left"))
    );
}

#[test]
fn a_later_invalid_primitive_in_the_same_unit_refuses_the_complete_range() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![
            AuthorEditPrimitive::JoinBlocks {
                left_manuscript_block_id: "block-left".to_owned(),
                right_manuscript_block_id: "block-right".to_owned(),
            },
            AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: "block-left".to_owned(),
                from: 0,
                to: 99,
                text: "X".to_owned(),
            },
        ],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 99,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::InvalidSelection)
    );
}

#[test]
fn one_unit_replaces_then_splits_so_pasted_paragraphs_receive_new_identities() {
    let mut command = split_command();
    command.current_payload = upgrade_legacy_manuscript("Hello", "block-left");
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![
            AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: "block-left".to_owned(),
                from: 5,
                to: 5,
                text: "XY".to_owned(),
            },
            AuthorEditPrimitive::SplitBlock {
                manuscript_block_id: "block-left".to_owned(),
                offset: 6,
                new_manuscript_block_id: "block-pasted".to_owned(),
            },
        ],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 5,
            to: 5,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![
                ManuscriptBlock {
                    manuscript_block_id: "block-left".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "HelloX".to_owned(),
                    first_line: None,
                },
                ManuscriptBlock {
                    manuscript_block_id: "block-pasted".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "Y".to_owned(),
                    first_line: None,
                },
            ],
        })
    );
}

/// A paste of many lines: each split keeps no capacity of the text that left its Block (ADR 0136).
#[test]
fn splits_of_a_paste_keep_no_capacity_of_the_text_that_left_each_block() {
    let lines: Vec<String> = (0..50).map(|index| format!("第{index}行")).collect();
    let mut command = split_command();
    command.current_payload = upgrade_legacy_manuscript("Hello", "block-left");
    let mut primitives = vec![AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: "block-left".to_owned(),
        from: 5,
        to: 5,
        text: lines.concat(),
    }];
    let mut left = ("block-left".to_owned(), 5_u32);
    for (index, line) in lines.iter().enumerate() {
        let new_manuscript_block_id = format!("block-{index}");
        primitives.push(AuthorEditPrimitive::SplitBlock {
            manuscript_block_id: left.0.clone(),
            offset: left.1,
            new_manuscript_block_id: new_manuscript_block_id.clone(),
        });
        left = (new_manuscript_block_id, line.encode_utf16().count() as u32);
    }
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: primitives,
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 5,
            to: 5,
        },
    }];
    let TransitionOutcome::Applied(payload) = apply_versioned_author_edit(&command) else {
        panic!("the paste did not apply");
    };
    assert_eq!(
        payload
            .blocks
            .iter()
            .map(|block| (
                block.text.as_str(),
                block.text.capacity() == block.text.len()
            ))
            .collect::<Vec<_>>(),
        std::iter::once("Hello")
            .chain(lines.iter().map(String::as_str))
            .map(|text| (text, true))
            .collect::<Vec<_>>()
    );
}

#[test]
fn one_unit_moves_a_block_and_keeps_both_identities() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::MoveBlock {
            manuscript_block_id: "block-left".to_owned(),
            to_index: 1,
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 0,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![
                ManuscriptBlock {
                    manuscript_block_id: "block-right".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "World".to_owned(),
                    first_line: None,
                },
                ManuscriptBlock {
                    manuscript_block_id: "block-left".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "Hello".to_owned(),
                    first_line: None,
                },
            ],
        })
    );
}

#[test]
fn an_invalid_move_index_refuses_without_changing_payload_order() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::MoveBlock {
            manuscript_block_id: "block-left".to_owned(),
            to_index: 2,
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 0,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::InvalidSelection)
    );
}

#[test]
fn one_to_one_retype_keeps_identity_and_text() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::RetypeBlock {
            manuscript_block_id: "block-left".to_owned(),
            block_kind: ManuscriptBlockKind::Heading,
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 0,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks: vec![
                ManuscriptBlock {
                    manuscript_block_id: "block-left".to_owned(),
                    block_kind: ManuscriptBlockKind::Heading,
                    text: "Hello".to_owned(),
                    first_line: None,
                },
                ManuscriptBlock {
                    manuscript_block_id: "block-right".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                    text: "World".to_owned(),
                    first_line: None,
                },
            ],
        })
    );
}

/// 删除段落 on the first Block: the first Block keeps its identity, with the text and the kind of the second Block.
/// The second case has no text to replace: an empty small heading before an empty paragraph.
#[test]
fn one_unit_joins_replaces_and_retypes_the_first_block() {
    let block = |id: &str, kind: ManuscriptBlockKind, text: &str| ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        block_kind: kind,
        text: text.to_owned(),
        first_line: None,
    };
    let payload = |blocks: Vec<ManuscriptBlock>| ManuscriptPayload {
        schema_version: MANUSCRIPT_SCHEMA_VERSION,
        coordinate_version: COORDINATE_VERSION,
        blocks,
    };
    for (left, right, to) in [("Hello", "World", 5), ("", "", 0)] {
        let mut command = split_command();
        command.current_payload = payload(vec![
            block("block-left", ManuscriptBlockKind::Heading, left),
            block("block-right", ManuscriptBlockKind::Paragraph, right),
        ]);
        command.author_edit_units = vec![AuthorEditUnit {
            normalized_primitives: vec![
                AuthorEditPrimitive::JoinBlocks {
                    left_manuscript_block_id: "block-left".to_owned(),
                    right_manuscript_block_id: "block-right".to_owned(),
                },
                AuthorEditPrimitive::ReplaceBlockSelection {
                    manuscript_block_id: "block-left".to_owned(),
                    from: 0,
                    to,
                    text: String::new(),
                },
                AuthorEditPrimitive::RetypeBlock {
                    manuscript_block_id: "block-left".to_owned(),
                    block_kind: ManuscriptBlockKind::Paragraph,
                },
            ],
            selection_snapshot: SelectionSnapshot {
                coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
                from: 0,
                to,
            },
        }];
        assert_eq!(
            apply_versioned_author_edit(&command),
            TransitionOutcome::Applied(payload(vec![block(
                "block-left",
                ManuscriptBlockKind::Paragraph,
                right
            )]))
        );
    }
}

#[test]
fn a_stale_head_still_has_zero_authority_effect_for_move() {
    let mut command = split_command();
    command.current_payload = two_paragraphs();
    command.expected_authoritative_revision_id = "stale".to_owned();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![AuthorEditPrimitive::MoveBlock {
            manuscript_block_id: "block-left".to_owned(),
            to_index: 1,
        }],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 0,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Conflicted(AuthorEditConflict::StaleAuthoritativeHead)
    );
}

#[test]
fn two_disconnected_block_replacements_in_one_unit_are_an_unsupported_intent() {
    let mut command = versioned_command();
    command.current_payload = two_paragraphs();
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: vec![
            AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: "block-left".to_owned(),
                from: 0,
                to: 5,
                text: "Hi".to_owned(),
            },
            AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: "block-right".to_owned(),
                from: 0,
                to: 5,
                text: "Hi".to_owned(),
            },
        ],
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from: 0,
            to: 5,
        },
    }];
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::UnsupportedIntentShape)
    );
}

#[test]
fn chapter_display_body_joins_current_paragraphs_with_one_line_break() {
    assert_eq!(
        chapter_display_body(&two_paragraphs().blocks),
        "Hello\nWorld"
    );
    assert_eq!(
        chapter_display_body(&upgrade_legacy_manuscript("A\nB", "block-1").blocks),
        "A\nB"
    );
}

#[test]
fn versioned_range_edits_preserve_unicode_and_reject_invalid_selections() {
    for (from, to, text, expected) in [
        (3, 3, "!", Ok("A😀!B\n雨")),
        (3, 5, "", Ok("A😀雨")),
        (1, 3, "", Ok("AB\n雨")),
        (3, 1, "!", Err(AuthorEditRefusal::InvalidSelection)),
        (1, 2, "!", Err(AuthorEditRefusal::InvalidSelection)),
        (2, 3, "!", Err(AuthorEditRefusal::InvalidSelection)),
        (3, 7, "!", Err(AuthorEditRefusal::InvalidSelection)),
    ] {
        let mut command = versioned_command();
        let unit = &mut command.author_edit_units[0];
        unit.selection_snapshot.from = from;
        unit.selection_snapshot.to = to;
        unit.normalized_primitives = vec![AuthorEditPrimitive::ReplaceBlockSelection {
            manuscript_block_id: "block-1".to_owned(),
            from,
            to,
            text: text.to_owned(),
        }];
        let expected = match expected {
            Ok(text) => TransitionOutcome::Applied(upgrade_legacy_manuscript(text, "block-1")),
            Err(reason) => TransitionOutcome::Refused(reason),
        };
        assert_eq!(apply_versioned_author_edit(&command), expected);
    }
}

#[test]
fn a_versioned_range_replacement_with_the_same_text_has_no_effect() {
    let mut command = versioned_command();
    let AuthorEditPrimitive::ReplaceBlockSelection { text, .. } =
        &mut command.author_edit_units[0].normalized_primitives[0]
    else {
        panic!("versioned command must target one block")
    };
    *text = "😀".to_owned();
    assert_eq!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::NoEffect(AuthorEditNoEffect::ContentUnchanged)
    );
}

fn block(id: &str, kind: ManuscriptBlockKind, text: &str) -> ManuscriptBlock {
    ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        block_kind: kind,
        text: text.to_owned(),
        first_line: None,
    }
}

/// The bound of the Web Client (`chapterBound` of `author-edit-limit.ts`): the bytes of each text
/// as JSON writes it, 128 bytes for each Block, and 128 bytes for the Chapter.
fn web_client_bound(blocks: &[ManuscriptBlock]) -> usize {
    blocks
        .iter()
        .map(|block| serde_json::to_string(&block.text).unwrap().len() + 128)
        .sum::<usize>()
        + 128
}

// The store gives each Block a UUID identity, so the fields of one Block are below 128 bytes, and
// the bound of the Web Client is not smaller than the stored form (ADR 0136).
#[test]
fn the_bound_of_the_web_client_is_not_smaller_than_the_stored_form() {
    let id = |index: usize| format!("018f0000-0000-7001-8000-{index:012x}");
    let versioned = r#"{"format":"storyos.manuscript-payload.v1","schema_version":1,"coordinate_version":1,"blocks":[]}"#;
    let chapters = [
        vec![],
        vec![block(
            &id(1),
            ManuscriptBlockKind::Paragraph,
            "雨\"夜\u{1}\\",
        )],
        vec![block(&id(1), ManuscriptBlockKind::Paragraph, versioned)],
        vec![block(
            &id(1),
            ManuscriptBlockKind::Paragraph,
            &format!(" {versioned}"),
        )],
        vec![block(&id(1), ManuscriptBlockKind::Heading, "渡口")],
        (0..2000)
            .map(|index| block(&id(index), ManuscriptBlockKind::Paragraph, ""))
            .collect(),
        (0..2000)
            .map(|index| block(&id(index), ManuscriptBlockKind::Heading, "\u{2028}😀"))
            .collect(),
        // The longest fields of a Block: a paragraph with a first line (ADR 0126).
        (0..2000)
            .map(|index| ManuscriptBlock {
                first_line: Some(FirstLine::Indented),
                ..block(&id(index), ManuscriptBlockKind::Paragraph, "")
            })
            .collect(),
    ];
    for blocks in chapters {
        assert!(
            stored_chapter_payload(&blocks).len() <= web_client_bound(&blocks),
            "{} Blocks",
            blocks.len()
        );
    }
}

#[test]
fn an_author_edit_whose_chapter_is_larger_than_the_store_holds_is_refused() {
    let at_limit = |extra: usize| {
        let mut command = versioned_command();
        let start =
            stored_chapter_payload(&[block("block-1", ManuscriptBlockKind::Paragraph, "A😀B\n雨")])
                .len();
        let AuthorEditPrimitive::ReplaceBlockSelection { text, .. } =
            &mut command.author_edit_units[0].normalized_primitives[0]
        else {
            panic!("versioned command must target one block")
        };
        // "😀" (4 bytes) leaves, and the new text fills the store to the limit and `extra` more bytes.
        *text = "a".repeat(CHAPTER_STORED_MAX_BYTES - start + 4 + extra);
        apply_stored_author_edit(&command)
    };
    assert!(matches!(at_limit(0), TransitionOutcome::Applied(stored)
        if stored.bytes.len() == CHAPTER_STORED_MAX_BYTES
            && stored.bytes == stored_chapter_payload(&stored.blocks)));
    assert_eq!(
        at_limit(1),
        TransitionOutcome::Refused(AuthorEditRefusal::ChapterTooLarge)
    );
}

// The identity of a new Block has no length limit in the request, so the size rule counts it.
#[test]
fn a_long_identity_of_a_new_block_counts_in_the_size_of_the_chapter() {
    let mut command = versioned_command();
    command.author_edit_units[0].normalized_primitives = vec![AuthorEditPrimitive::SplitBlock {
        manuscript_block_id: "block-1".to_owned(),
        offset: 1,
        new_manuscript_block_id: "b".repeat(CHAPTER_STORED_MAX_BYTES),
    }];
    command.author_edit_units[0].selection_snapshot.from = 1;
    command.author_edit_units[0].selection_snapshot.to = 1;
    assert!(matches!(
        apply_versioned_author_edit(&command),
        TransitionOutcome::Applied(_)
    ));
    assert_eq!(
        apply_stored_author_edit(&command),
        TransitionOutcome::Refused(AuthorEditRefusal::ChapterTooLarge)
    );
}

#[test]
fn the_store_holds_a_chapter_of_the_limit_and_not_one_byte_more() {
    let blocks = |extra: usize| {
        let head = block("block-1", ManuscriptBlockKind::Paragraph, "雨夜。");
        let empty = stored_chapter_payload(&[
            head.clone(),
            block("block-2", ManuscriptBlockKind::Paragraph, ""),
        ]);
        // JSON writes a double quote in 2 bytes.
        let quotes = "\"".repeat((CHAPTER_STORED_MAX_BYTES - empty.len()) / 2);
        let fill = CHAPTER_STORED_MAX_BYTES - empty.len() - quotes.len() * 2 + extra;
        vec![
            head,
            block(
                "block-2",
                ManuscriptBlockKind::Paragraph,
                &format!("{quotes}{}", "a".repeat(fill)),
            ),
        ]
    };
    assert_eq!(
        [0, 1].map(|extra| stored_chapter(blocks(extra)).map(|stored| stored.bytes.len())),
        [Some(CHAPTER_STORED_MAX_BYTES), None]
    );
    assert_eq!(
        held_by_store("a".repeat(CHAPTER_STORED_MAX_BYTES + 1)),
        None
    );
}

fn first_line_payload() -> ManuscriptPayload {
    let mut payload = two_paragraphs();
    payload.blocks[0].first_line = Some(FirstLine::Flush);
    payload.blocks[1].first_line = Some(FirstLine::Indented);
    payload
}

fn first_line_edit(
    payload: ManuscriptPayload,
    primitives: Vec<AuthorEditPrimitive>,
    from: u32,
    to: u32,
) -> ApplyVersionedAuthorEditOutcome {
    let mut command = split_command();
    command.current_payload = payload;
    command.author_edit_units = vec![AuthorEditUnit {
        normalized_primitives: primitives,
        selection_snapshot: SelectionSnapshot {
            coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
            from,
            to,
        },
    }];
    apply_versioned_author_edit(&command)
}

type FirstLines = Vec<(String, Option<FirstLine>)>;

fn first_lines(outcome: ApplyVersionedAuthorEditOutcome) -> FirstLines {
    let TransitionOutcome::Applied(payload) = outcome else {
        panic!("the edit applies: {outcome:?}");
    };
    payload
        .blocks
        .into_iter()
        .map(|block| (block.manuscript_block_id, block.first_line))
        .collect()
}

/// One row for each Author Edit primitive: what it does to the first line of a paragraph (ADR 0126).
#[test]
fn each_primitive_keeps_moves_or_removes_the_first_line_by_its_rule() {
    use FirstLine::{Flush, Indented};
    let id = |value: &str| value.to_owned();
    let retype = |kind: ManuscriptBlockKind| AuthorEditPrimitive::RetypeBlock {
        manuscript_block_id: id("block-left"),
        block_kind: kind,
    };
    let rows: Vec<(&str, Vec<AuthorEditPrimitive>, u32, u32, FirstLines)> = vec![
        (
            "an edit of the text keeps the value",
            vec![AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: id("block-left"),
                from: 0,
                to: 1,
                text: "J".to_owned(),
            }],
            0,
            1,
            vec![
                (id("block-left"), Some(Flush)),
                (id("block-right"), Some(Indented)),
            ],
        ),
        (
            "a split keeps the value on the first part, and the new Block has none",
            vec![AuthorEditPrimitive::SplitBlock {
                manuscript_block_id: id("block-left"),
                offset: 2,
                new_manuscript_block_id: id("block-new"),
            }],
            2,
            2,
            vec![
                (id("block-left"), Some(Flush)),
                (id("block-new"), None),
                (id("block-right"), Some(Indented)),
            ],
        ),
        (
            "a join keeps the value of the Block that stays",
            vec![AuthorEditPrimitive::JoinBlocks {
                left_manuscript_block_id: id("block-left"),
                right_manuscript_block_id: id("block-right"),
            }],
            5,
            5,
            vec![(id("block-left"), Some(Flush))],
        ),
        (
            "a move keeps the value",
            vec![AuthorEditPrimitive::MoveBlock {
                manuscript_block_id: id("block-left"),
                to_index: 1,
            }],
            0,
            0,
            vec![
                (id("block-right"), Some(Indented)),
                (id("block-left"), Some(Flush)),
            ],
        ),
        (
            "a change to a small heading removes the value",
            vec![retype(ManuscriptBlockKind::Heading)],
            0,
            0,
            vec![
                (id("block-left"), None),
                (id("block-right"), Some(Indented)),
            ],
        ),
        (
            "a change back to a paragraph gives no value",
            vec![
                retype(ManuscriptBlockKind::Heading),
                retype(ManuscriptBlockKind::Paragraph),
            ],
            0,
            0,
            vec![
                (id("block-left"), None),
                (id("block-right"), Some(Indented)),
            ],
        ),
        (
            "the first-line edit sets the value of one paragraph",
            vec![AuthorEditPrimitive::SetFirstLine {
                manuscript_block_id: id("block-right"),
                first_line: Some(Flush),
            }],
            0,
            0,
            vec![
                (id("block-left"), Some(Flush)),
                (id("block-right"), Some(Flush)),
            ],
        ),
        (
            "the first-line edit with no value takes the value of one paragraph away",
            vec![AuthorEditPrimitive::SetFirstLine {
                manuscript_block_id: id("block-right"),
                first_line: None,
            }],
            0,
            0,
            vec![(id("block-left"), Some(Flush)), (id("block-right"), None)],
        ),
    ];
    for (name, primitives, from, to, expected) in rows {
        assert_eq!(
            first_lines(first_line_edit(first_line_payload(), primitives, from, to)),
            expected,
            "{name}"
        );
    }
}

#[test]
fn the_first_line_edit_is_refused_for_a_small_heading_and_an_unknown_block() {
    let mut headed = first_line_payload();
    headed.blocks[0].block_kind = ManuscriptBlockKind::Heading;
    headed.blocks[0].first_line = None;
    for (payload, block) in [
        (headed, "block-left"),
        (first_line_payload(), "block-unknown"),
    ] {
        assert_eq!(
            first_line_edit(
                payload,
                vec![AuthorEditPrimitive::SetFirstLine {
                    manuscript_block_id: block.to_owned(),
                    first_line: Some(FirstLine::Indented),
                }],
                0,
                0,
            ),
            TransitionOutcome::Refused(AuthorEditRefusal::InvalidSelection),
            "{block}"
        );
    }
    assert_eq!(
        first_line_edit(
            first_line_payload(),
            vec![AuthorEditPrimitive::SetFirstLine {
                manuscript_block_id: "block-left".to_owned(),
                first_line: Some(FirstLine::Flush),
            }],
            0,
            0,
        ),
        TransitionOutcome::NoEffect(AuthorEditNoEffect::ContentUnchanged)
    );
}

#[test]
fn an_edit_of_a_removed_chapter_is_refused_only_at_its_head() {
    let refused = Some(AuthorEditRefusal::TargetMismatch);
    for (chapter_removed, expected, refusal) in [
        (true, "head", refused),
        (true, "earlier", None),
        (false, "head", None),
        (false, "earlier", None),
    ] {
        assert_eq!(
            removed_chapter_refusal(chapter_removed, expected, "head"),
            refusal,
            "{chapter_removed} {expected}"
        );
    }
}
