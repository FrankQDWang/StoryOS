use super::*;
use crate::{DeclaredTargetKind, ProseChangeRefusal};

fn declared(block: &str, kind: DeclaredTargetKind) -> DeclaredLocation {
    DeclaredLocation {
        chapter_id: "chapter-1".to_owned(),
        block_id: block.to_owned(),
        base_revision_id: "revision-1".to_owned(),
        kind,
        block_text: (kind != DeclaredTargetKind::PendingCandidate)
            .then(|| format!("Text of {block}.")),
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
            (edit(&["block-2"]).validate(&declared)).map(|validated| validated.candidates),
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

/// The Author, 2027-01-02: the result of a call for changed paragraphs names each one, and it tells the
/// model to read only these again and then to make the call again.
#[test]
fn a_call_for_changed_paragraphs_tells_the_model_which_blocks_to_read_again() {
    let changed = ProposeEditRefusal::ChangedBlock;
    let reason = "The Host refused this call because it names a paragraph whose text changed after \
                  you read it in this conversation, so no Proposal opened.";
    assert_eq!(
        [
            changed_paragraphs_result(changed, &[(2, 1), (2, 5), (-1, 3)]),
            changed_paragraphs_result(ProposeEditRefusal::StaleCandidate, &[(2, 1)]),
            changed_paragraphs_result(changed, &[]),
        ],
        [
            format!(
                "{reason} Read these blocks again with read_chapter: Chapter 2, block 1; Chapter 2, \
                 block 5; Chapter -1, block 3. Then make this call again with all its changes, and \
                 write the changes of these blocks on their current text."
            ),
            "The Host refused this call because the open suggestion changed after this request read \
             it, so no Proposal opened. Read these blocks again with read_chapter: Chapter 2, block \
             1. Then make this call again with all its changes, and write the changes of these blocks on \
             their current text."
                .to_owned(),
            reason.to_owned(),
        ]
    );
}

/// Issue 2651: a change that gives a block the text that it has is a decision about nothing. The removal of an empty
/// block and one more paragraph are changes, and a new version of an open suggestion stays with each text.
#[test]
fn a_change_with_the_text_of_its_block_is_no_candidate() {
    let empty = DeclaredLocation {
        block_text: Some(String::new()),
        ..declared("empty", DeclaredTargetKind::ChapterBlock)
    };
    let lines = DeclaredLocation {
        block_text: Some("Rain.\nWind.".to_owned()),
        ..declared("lines", DeclaredTargetKind::ChapterBlock)
    };
    let targets = [
        declared("block-1", DeclaredTargetKind::ChapterBlock),
        declared("block-2", DeclaredTargetKind::ChapterBlock),
        declared("below-1", DeclaredTargetKind::JoinableBlock { distance: 1 }),
        declared("candidate", DeclaredTargetKind::PendingCandidate),
        empty,
        lines,
    ];
    let kept = |changes: &[(&str, &str)]| {
        let edit = ProposedEdit {
            summary: "Shorter.".to_owned(),
            changes: (changes.iter())
                .map(|(block, text)| BlockChange {
                    block_id: (*block).to_owned(),
                    candidate_text: (*text).to_owned(),
                    explanation: "Shorter.".to_owned(),
                })
                .collect(),
        };
        edit.validate(&targets).map(|validated| {
            let opens: Vec<_> = (validated.candidates.into_iter())
                .map(|candidate| candidate.manuscript_block_id)
                .collect();
            let same: Vec<_> = (validated.refused.into_iter())
                .map(|(block, refusal)| {
                    assert_eq!(refusal, crate::LocationRefusal::SameText);
                    block
                })
                .collect();
            (opens, same)
        })
    };
    let refused = |rule| Err(ProposeEditRefusal::Validation(rule));
    let opens = |opens: &[&str], same: &[&str]| {
        let owned = |blocks: &[&str]| blocks.iter().map(|block| (*block).to_owned()).collect();
        Ok::<(Vec<String>, Vec<String>), _>((owned(opens), owned(same)))
    };

    assert_eq!(
        [
            kept(&[("block-1", "Text of block-1.")]),
            kept(&[("block-1", "\nText of block-1.\n")]),
            kept(&[
                ("block-1", "Text of block-1."),
                ("block-2", "Rain."),
                ("below-1", "Text of below-1.")
            ]),
            kept(&[("block-1", "Text of block-1. ")]),
            kept(&[("block-1", "Text of block-1.\nRain.")]),
            kept(&[("candidate", "Text of candidate.")]),
            kept(&[("empty", "")]),
            kept(&[("empty", "\n\n")]),
            kept(&[("empty", "\nRain.\n")]),
            kept(&[("lines", "Rain.\nWind.")]),
            // An invalid call stays invalid.
            kept(&[("block-1", "Text of block-1."), ("block-9", "Rain.")]),
        ],
        [
            refused(ProseChangeRefusal::SameText),
            refused(ProseChangeRefusal::SameText),
            opens(&["block-2"], &["block-1", "below-1"]),
            opens(&["block-1"], &[]),
            opens(&["block-1"], &[]),
            opens(&["candidate"], &[]),
            opens(&["empty"], &[]),
            refused(ProseChangeRefusal::SameText),
            opens(&["empty"], &[]),
            opens(&["lines"], &[]),
            refused(ProseChangeRefusal::UndeclaredBlock),
        ]
    );
}

/// One Run makes one of the two changes: `propose_edit` and `propose_replacement` share the calls of one
/// response, the accepted call, and the limit of the refused calls.
#[test]
fn a_replacement_and_an_edit_of_one_run_have_one_screen() {
    let targets = [declared("block-1", DeclaredTargetKind::ChapterBlock)];
    let edit = json!({"summary": "-", "changes": [
        {"block_id": "block-1", "candidate_text": "Rain.", "explanation": "-"}]});
    let replacement = json!({"summary": "-", "pairs": [
        {"text": "Rain", "replacement": "Snow", "places": null}]});
    let call = |call_id: &str, spec: &crate::ToolSpec, arguments: &serde_json::Value| {
        RequestedToolCall::Validated(crate::ValidatedToolCall {
            call_id: call_id.to_owned(),
            name: spec.operation.function_name().to_owned(),
            registration_id: "host_tools".to_owned(),
            registration_revision: crate::HOST_TOOL_REGISTRATION.revision.to_owned(),
            spec_revision: spec.revision.to_owned(),
            intake: spec.intake(arguments).unwrap(),
        })
    };
    let edit = |id| call(id, &crate::PROPOSE_EDIT_TOOL_SPEC, &edit);
    let replacement = |id| call(id, &crate::PROPOSE_REPLACEMENT_TOOL_SPEC, &replacement);
    let screen = |calls, refused, proposal_open| -> Vec<&'static str> {
        let history = ProposeEditHistory {
            refused,
            proposal_open,
        };
        let batch = screen_proposed_edits(ToolCallBatch::Valid(calls), &[], &targets, history);
        let ToolCallBatch::Valid(calls) = batch else {
            panic!("the batch is valid")
        };
        (calls.iter())
            .map(|call| match call {
                RequestedToolCall::Validated(_) => "accepted",
                RequestedToolCall::Refused(call) => call.refusal.label(),
            })
            .collect()
    };
    let open = /*proposal_open*/ true;
    assert_eq!(
        [
            screen(vec![replacement("1"), edit("2")], 0, !open),
            screen(vec![edit("1"), replacement("2")], 2, !open),
            screen(vec![replacement("1")], 0, open),
            screen(vec![replacement("1")], 3, !open),
        ],
        [
            vec!["accepted", "second_in_response"],
            vec!["accepted", "second_in_response"],
            vec!["after_proposal"],
            vec!["refusal_limit"],
        ]
    );
}
