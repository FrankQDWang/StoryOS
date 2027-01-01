use super::*;
use crate::{
    BlockChange, DeclaredLocation, DeclaredTargetKind, InsertionPlace, InsertionPoint,
    ProposedEdit, TextPoint,
};

const HIDDEN: &str = "HIDDEN";

fn chapter(id: &str) -> ChapterListEntry {
    ChapterListEntry {
        volume_order: 1,
        volume_title: "Volume".to_owned(),
        chapter_id: id.to_owned(),
        address: 1,
        title: id.to_owned(),
        length: 1,
    }
}

pub(crate) fn block(id: &str, text: &str) -> ManuscriptBlock {
    ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        text: text.to_owned(),
        ..crate::upgrade_legacy_manuscript("", id).blocks[0].clone()
    }
}

/// The Blocks of `marked` texts. `<` and `>` mark the selected range, and `|` the Insertion Point.
pub(crate) struct Marked {
    pub blocks: Vec<ManuscriptBlock>,
    pub references: Vec<AdmittedSelection>,
    pub point: TextPoint,
}

pub(crate) fn marked(texts: &[(&str, &str)]) -> Marked {
    let clean = |text: &str| text.replace(['<', '>', '|'], "");
    let place = |mark: char| {
        (texts.iter()).find_map(|(id, text)| {
            let before = clean(&text[..text.find(mark)?]);
            Some(TextPoint {
                manuscript_block_id: (*id).to_owned(),
                offset: u32::try_from(before.encode_utf16().count()).unwrap(),
            })
        })
    };
    let reference = (place('<').zip(place('>'))).map(|(start, end)| AdmittedSelection {
        reference: SelectionReference::ChapterText {
            chapter_id: "now".to_owned(),
            base_authoritative_revision_id: "head".to_owned(),
            start,
            end,
        },
        selected_text: Some("selected".to_owned()),
        manuscript_block_ids: Vec::new(),
        candidate_text: None,
    });
    Marked {
        blocks: (texts.iter())
            .map(|(id, text)| block(id, &clean(text)))
            .collect(),
        references: reference.into_iter().collect(),
        point: place('|').unwrap(),
    }
}

pub(crate) fn at(point: TextPoint) -> WritingScope {
    WritingScope::PermittedPrefix {
        insertion_point: InsertionPoint {
            chapter_id: "now".to_owned(),
            base_authoritative_revision_id: "head".to_owned(),
            place: InsertionPlace::Caret { point },
        },
    }
}

pub(crate) fn chapters() -> Vec<ChapterListEntry> {
    ["before", "now", "later"].map(chapter).to_vec()
}

/// Each target Block as its ID, its text before the shown range, the range, and the text after it.
fn targets(
    shown: &ShownText,
    blocks: &[ManuscriptBlock],
    open: &[OpenCandidate],
) -> Vec<(String, String, String, String)> {
    (shown.block_ids.iter())
        .map(|id| {
            let text = (open.iter())
                .find(|open| open.manuscript_block_id == *id)
                .map(|open| &open.candidate_text)
                .or_else(|| {
                    let block = blocks.iter().find(|block| block.manuscript_block_id == *id);
                    block.map(|block| &block.text)
                })
                .unwrap();
            let limited = (shown.limited.iter()).find(|one| one.manuscript_block_id == *id);
            let (before, after) = limited.map_or(("", ""), |one| {
                (one.hidden_before.as_str(), one.hidden_after.as_str())
            });
            let range = &text[before.len()..text.len() - after.len()];
            (
                id.clone(),
                before.to_owned(),
                range.to_owned(),
                after.to_owned(),
            )
        })
        .collect()
}

pub(crate) fn open(block_id: &str, text: &str) -> OpenCandidate {
    OpenCandidate {
        manuscript_block_id: block_id.to_owned(),
        chapter_id: "now".to_owned(),
        base_authoritative_revision_id: "head".to_owned(),
        proposal_id: "proposal".to_owned(),
        operation_id: block_id.to_owned(),
        revision_id: "revision".to_owned(),
        candidate_text: text.to_owned(),
    }
}

/// The edit of the model to one Block, and the text that StoryOS stores.
fn stored(block: &ManuscriptBlock, limited: Option<&LimitedBlock>, candidate: &str) -> String {
    let edit = ProposedEdit {
        summary: "Summary".to_owned(),
        changes: vec![BlockChange {
            block_id: block.manuscript_block_id.clone(),
            candidate_text: candidate.to_owned(),
            explanation: "Explanation".to_owned(),
        }],
    };
    let location = DeclaredLocation {
        chapter_id: "now".to_owned(),
        block_id: block.manuscript_block_id.clone(),
        base_revision_id: "head".to_owned(),
        kind: DeclaredTargetKind::ChapterBlock,
        block_text: Some(block.text.clone()),
        limited: limited.cloned(),
    };
    edit.validate(&[location]).unwrap().candidates[0]
        .candidate_text
        .clone()
}

#[test]
fn each_target_block_has_one_shown_range_and_a_change_keeps_the_text_around_it() {
    type Row<'a> = (
        &'a str,
        &'a [(&'a str, &'a str)],
        &'a str,
        &'a [[&'a str; 4]],
    );
    let rows: [Row<'_>; 9] = [
        (
            "the Cut Block",
            &[("a", "First."), ("b", "雨😀 falls|HIDDEN"), ("c", HIDDEN)],
            "First.\n雨😀 falls",
            &[["a", "", "First.", ""], ["b", "", "雨😀 falls", HIDDEN]],
        ),
        (
            "the point at the start of a Block",
            &[("a", "First."), ("b", "|HIDDEN")],
            "First.\n",
            &[["a", "", "First.", ""], ["b", "", "", HIDDEN]],
        ),
        (
            "the point at the end of a Block",
            &[("a", "First.|"), ("b", HIDDEN)],
            "First.",
            &[["a", "", "First.", ""]],
        ),
        (
            "a selection in one Block after the point",
            &[("a", "First.|HIDDEN"), ("b", "HIDDEN<雨😀>HIDDEN")],
            "First.",
            &[["a", "", "First.", HIDDEN], ["b", HIDDEN, "雨😀", HIDDEN]],
        ),
        (
            "a selection across Blocks after the point",
            &[
                ("a", "First.|HIDDEN"),
                ("b", "HIDDEN<two"),
                ("c", "three"),
                ("d", "four>HIDDEN"),
            ],
            "First.",
            &[
                ["a", "", "First.", HIDDEN],
                ["b", HIDDEN, "two", ""],
                ["c", "", "three", ""],
                ["d", "", "four", HIDDEN],
            ],
        ),
        (
            "a selection in the Cut Block after the point",
            &[("a", "First.|HIDDEN<two>HIDDEN")],
            "First.",
            &[["a", "First.HIDDEN", "two", HIDDEN]],
        ),
        (
            "a selection across the point",
            &[("a", "Fir<st.|two>HIDDEN")],
            "First.",
            &[["a", "", "First.two", HIDDEN]],
        ),
        (
            "a selection that starts at the point",
            &[("a", "First.|<two>HIDDEN")],
            "First.",
            &[["a", "", "First.two", HIDDEN]],
        ),
        (
            "a selection before the point",
            &[("a", "<First>."), ("b", "Second.|HIDDEN")],
            "First.\nSecond.",
            &[["a", "", "First.", ""], ["b", "", "Second.", HIDDEN]],
        ),
    ];
    for (name, texts, body, expected) in rows {
        let Marked {
            blocks,
            references,
            point,
        } = marked(texts);
        let named = NamedText {
            block_ids: &[],
            references: &references,
        };
        let shown = at(point).shown_text(&chapters(), ("now", &blocks), named, &[]);
        let expected: Vec<_> = (expected.iter())
            .map(|[id, before, range, after]| {
                (
                    (*id).to_owned(),
                    (*before).to_owned(),
                    (*range).to_owned(),
                    (*after).to_owned(),
                )
            })
            .collect();
        assert_eq!(
            (shown.body.as_str(), targets(&shown, &blocks, &[])),
            (body, expected.clone()),
            "{name}"
        );
        for (id, before, _, after) in expected {
            let block = (blocks.iter())
                .find(|block| block.manuscript_block_id == id)
                .unwrap();
            let limited = (shown.limited.iter()).find(|one| one.manuscript_block_id == id);
            let text = format!("{before}New text.{after}");
            assert_eq!(stored(block, limited, "New text."), text, "{name}: {id}");
        }
    }
}

#[test]
fn a_last_line_feed_of_a_candidate_keeps_the_hidden_text_in_its_own_paragraph() {
    let Marked { blocks, point, .. } = marked(&[("a", "First.|Rest.")]);
    let shown = at(point).shown_text(&chapters(), ("now", &blocks), NamedText::default(), &[]);
    assert_eq!(
        stored(&blocks[0], shown.limited.first(), "First.\nNew.\n"),
        "First.\nNew.\nRest."
    );
}

#[test]
fn a_chapter_shows_its_whole_text_before_the_point_and_only_the_named_text_after_it() {
    let Marked {
        blocks,
        references,
        point,
    } = marked(&[("a", "First <one>."), ("b", "Second."), ("c", "|")]);
    type Row<'a> = (&'a str, &'a [&'a str], &'a str, &'a [&'a str], bool);
    let rows: [Row<'_>; 4] = [
        ("before", &["b"], "First one.\nSecond.\n", &["b"], false),
        ("later", &["b"], "Second.", &["b"], true),
        ("later", &[], "", &[], false),
        ("now", &[], "First one.\nSecond.\n", &["a", "b", "c"], false),
    ];
    for (chapter_id, numbers, body, ids, limited) in rows {
        let block_ids: Vec<String> = numbers.iter().map(|id| (*id).to_owned()).collect();
        let named = NamedText {
            block_ids: &block_ids,
            references: &references,
        };
        let scope = at(point.clone());
        let shown = scope.shown_text(&chapters(), (chapter_id, &blocks), named, &[]);
        assert_eq!(
            (shown.body.as_str(), &shown.block_ids[..]),
            (
                body,
                &ids.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>()[..]
            ),
            "{chapter_id}"
        );
        let extents: Vec<_> = shown.limited.iter().map(LimitedBlock::extent).collect();
        let expected = match limited {
            true => vec![BlockExtent::Named],
            false => vec![],
        };
        assert_eq!(extents, expected, "{chapter_id}");
    }
}

#[test]
fn an_open_suggestion_goes_out_when_it_does_not_have_the_hidden_text_of_its_block() {
    let rows = [
        ("First.HIDDEN", Some("First.")),
        ("First. And more.HIDDEN", Some("First. And more.")),
        (HIDDEN, Some("")),
        ("Another text.", None),
        ("", None),
    ];
    for (suggestion, expected) in rows {
        let Marked { blocks, point, .. } = marked(&[("a", "First.|HIDDEN")]);
        let open = [open("a", suggestion)];
        let named = NamedText::default();
        let shown = at(point).shown_text(&chapters(), ("now", &blocks), named, &open);
        let ranges: Vec<_> = (targets(&shown, &blocks, &open).into_iter())
            .map(|(_, _, range, _)| range)
            .collect();
        assert_eq!(
            ranges,
            expected.map(str::to_owned).into_iter().collect::<Vec<_>>(),
            "{suggestion}"
        );
    }
}

#[test]
fn a_named_suggestion_after_the_point_shows_only_the_selected_range() {
    let Marked { blocks, point, .. } = marked(&[("a", "First.|"), ("b", HIDDEN)]);
    let suggestion = open("b", "HIDDEN雨 pick HIDDEN");
    let named = AdmittedSelection {
        reference: SelectionReference::ProposalCandidateText {
            chapter_id: "now".to_owned(),
            proposal_id: suggestion.proposal_id.clone(),
            operation_id: suggestion.operation_id.clone(),
            revision_id: suggestion.revision_id.clone(),
            start_offset: 6,
            end_offset: 12,
        },
        selected_text: Some("雨 pick".to_owned()),
        manuscript_block_ids: vec!["b".to_owned()],
        candidate_text: Some(suggestion.candidate_text.clone()),
    };
    for (references, expected) in [
        (vec![named], vec!["First.", "雨 pick"]),
        (vec![], vec!["First."]),
    ] {
        let named = NamedText {
            block_ids: &[],
            references: &references,
        };
        let open = [suggestion.clone()];
        let shown = at(point.clone()).shown_text(&chapters(), ("now", &blocks), named, &open);
        let ranges: Vec<_> = (targets(&shown, &blocks, &open).into_iter())
            .map(|(_, _, range, _)| range)
            .collect();
        assert_eq!(ranges, expected);
    }
}
