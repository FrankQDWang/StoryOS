use super::*;
use crate::{DeclaredTargetKind, ProseChangeRefusal};

fn declared(block: &str, kind: DeclaredTargetKind) -> DeclaredLocation {
    DeclaredLocation {
        chapter_id: "chapter-1".to_owned(),
        block_id: block.to_owned(),
        base_revision_id: "revision-1".to_owned(),
        kind,
    }
}

fn edit(blocks: &[&str]) -> ProposedEdit {
    ProposedEdit {
        summary: "Shorter.".to_owned(),
        changes: blocks
            .iter()
            .map(|block| BlockChange {
                block_id: (*block).to_owned(),
                candidate_text: "Rain hit the roof.".to_owned(),
                explanation: "Shorter.".to_owned(),
            })
            .collect(),
    }
}

fn refusal(targets: &[DeclaredLocation], blocks: &[&str]) -> Option<ProposeEditRefusal> {
    edit(blocks).validate(targets).err()
}

#[test]
fn a_change_can_change_a_subset_of_the_declared_targets_once_each() {
    let declared =
        ["block-1", "block-2"].map(|block| declared(block, DeclaredTargetKind::ChapterBlock));
    let rule = |rule| Some(ProposeEditRefusal::Validation(rule));

    assert_eq!(
        (
            edit(&["block-2"]).validate(&declared),
            [
                refusal(&declared, &["block-2", "block-2"]),
                refusal(&declared, &[]),
                refusal(&declared, &["block-2", "block-3"]),
                refusal(&[], &["block-1"]),
            ],
        ),
        (
            Ok(vec![ProseChangeCandidate {
                chapter_id: "chapter-1".to_owned(),
                manuscript_block_id: "block-2".to_owned(),
                base_authoritative_revision_id: "revision-1".to_owned(),
                candidate_text: "Rain hit the roof.".to_owned(),
                explanation: "Shorter.".to_owned(),
            }]),
            [
                rule(ProseChangeRefusal::RepeatedBlock),
                rule(ProseChangeRefusal::NoChange),
                rule(ProseChangeRefusal::UndeclaredBlock),
                rule(ProseChangeRefusal::UndeclaredBlock),
            ],
        )
    );
}

#[test]
fn one_call_can_change_open_suggestions_and_other_blocks_together() {
    let declared = [
        declared("block-1", DeclaredTargetKind::ChapterBlock),
        declared("block-2", DeclaredTargetKind::PendingCandidate),
        declared("block-3", DeclaredTargetKind::PendingCandidate),
        declared("block-4", DeclaredTargetKind::JoinableBlock { distance: 2 }),
    ];

    assert_eq!(
        refusal(&declared, &["block-1", "block-2", "block-3", "block-4"]),
        None
    );
}

#[test]
fn a_joinable_block_joins_when_each_block_before_it_also_changes() {
    let joined = |changed: &[i32]| -> Vec<i32> {
        let all = changed.iter().copied().collect();
        (changed.iter().copied())
            .filter(|distance| crate::joins_with_no_gap(*distance, &all))
            .collect()
    };

    assert_eq!(
        [
            joined(&[-2, -1, 1]),
            joined(&[-2, 1, 2]),
            joined(&[1, 3]),
            joined(&[2]),
        ],
        [vec![-2, -1, 1], vec![1, 2], vec![1], vec![]]
    );
}

#[test]
fn a_text_with_u0000_is_refused_and_other_control_characters_stay() {
    let declared = [declared("block-1", DeclaredTargetKind::ChapterBlock)];
    let with = |change: fn(&mut ProposedEdit)| {
        let mut edit = edit(&["block-1"]);
        change(&mut edit);
        edit.validate(&declared).err()
    };

    assert_eq!(
        [
            with(|edit| edit.summary = "Short\0er.".to_owned()),
            with(|edit| edit.changes[0].candidate_text = "Rain\0hit.".to_owned()),
            with(|edit| edit.changes[0].explanation = "Short\0er.".to_owned()),
            with(|edit| edit.changes[0].candidate_text = "Rain\n\thit.".to_owned()),
        ],
        [
            Some(ProposeEditRefusal::NulCharacter),
            Some(ProposeEditRefusal::NulCharacter),
            Some(ProposeEditRefusal::NulCharacter),
            None,
        ]
    );
}

/// The empty candidate text of a Chapter block or a joinable block removes that block (ADR 0116).
/// A pending candidate has no removal, and the other rules stay.
#[test]
fn an_empty_candidate_text_is_a_removal_of_each_block_that_the_call_can_change() {
    let declared = [
        declared("block-1", DeclaredTargetKind::ChapterBlock),
        declared("block-2", DeclaredTargetKind::ChapterBlock),
        declared("candidate", DeclaredTargetKind::PendingCandidate),
        declared("below-1", DeclaredTargetKind::JoinableBlock { distance: 1 }),
    ];
    let removing = |changes: &[(&str, &str)]| {
        ProposedEdit {
            summary: "Shorter.".to_owned(),
            changes: changes
                .iter()
                .map(|(block, text)| BlockChange {
                    block_id: (*block).to_owned(),
                    candidate_text: (*text).to_owned(),
                    explanation: "Shorter.".to_owned(),
                })
                .collect(),
        }
        .validate(&declared)
        .err()
    };
    let rule = |rule| Some(ProposeEditRefusal::Validation(rule));

    assert_eq!(
        [
            removing(&[("block-1", ""), ("block-2", "")]),
            removing(&[("block-1", ""), ("block-2", "Rain.")]),
            removing(&[("block-1", ""), ("block-1", "")]),
            removing(&[("block-1", ""), ("block-1", "Rain.")]),
            removing(&[("other", "")]),
            removing(&[("candidate", "")]),
            removing(&[("candidate", "Rain."), ("below-1", "")]),
            removing(&[("block-1", "\n")]),
        ],
        [
            None,
            None,
            rule(ProseChangeRefusal::RepeatedBlock),
            rule(ProseChangeRefusal::RepeatedBlock),
            rule(ProseChangeRefusal::UndeclaredBlock),
            None,
            None,
            None,
        ]
    );
}

/// ADR 0117: a Block that is not in the last text of its Chapter that the Run got gets the
/// refusal `unread_block`, and its result tells the model to read the Chapter first.
#[test]
fn a_block_that_the_run_did_not_get_tells_the_model_to_read_its_chapter() {
    let declared = [declared("block-1", DeclaredTargetKind::ChapterBlock)];
    let unread = refusal(&declared, &["block-9"]).unwrap();

    assert_eq!(
        (unread.label(), unread.result_text()),
        (
            "unread_block",
            "The Host refused this call because it names a block that is not in the last text of \
             its Chapter that this Run got, so no Proposal opened. Read that Chapter with \
             read_chapter first, and then name its blocks."
                .to_owned()
        )
    );
}
