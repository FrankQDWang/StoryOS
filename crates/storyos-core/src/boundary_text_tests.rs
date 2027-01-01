use super::*;
use crate::limited_block::tests::{at, block, chapters, marked, open};

fn head<'a>(chapter_id: &'a str, blocks: &'a [ManuscriptBlock]) -> ChapterHead<'a> {
    ChapterHead {
        chapter_id,
        revision_id: chapter_id,
        blocks,
    }
}

fn target(chapter_id: &str, block_ids: &[&str]) -> PassageContextTarget {
    PassageContextTarget {
        chapter_id: chapter_id.to_owned(),
        base_authoritative_revision_id: chapter_id.to_owned(),
        manuscript_block_ids: block_ids.iter().map(|id| (*id).to_owned()).collect(),
    }
}

/// Each Chapter of the result as its ID, its targets, and its Working text.
type Row<'a> = (&'a str, &'a [&'a str], Option<&'a str>);

/// The author selects text in a later Chapter. An open suggestion without the hidden text of the Block takes the
/// Block out, and then the Chapter is out too.
#[test]
fn a_later_chapter_is_a_target_only_when_it_shows_a_block() {
    let now = marked(&[("a", "First|.")]);
    let later = marked(&[("x", "Hidden <pick> hidden.|"), ("y", "Other.")]);
    let mut references = later.references;
    for one in &mut references {
        let SelectionReference::ChapterText { chapter_id, .. } = &mut one.reference else {
            unreachable!("marked() makes a Chapter text reference")
        };
        "later".clone_into(chapter_id);
    }
    let earlier = [block("e", "Earlier.")];
    let heads = [
        head("before", &earlier),
        head("now", &now.blocks),
        head("later", &later.blocks),
    ];
    let rows: [(&str, &[OpenCandidate], &[Row<'_>]); 3] = [
        (
            "no suggestion",
            &[],
            &[
                ("now", &["a"], Some("First")),
                ("later", &["x"], Some("pick")),
            ],
        ),
        (
            "a suggestion with the hidden text",
            &[open("x", "Hidden NEW hidden.")],
            &[
                ("now", &["a"], Some("First")),
                ("later", &["x"], Some("pick")),
            ],
        ),
        (
            "a suggestion without the hidden text",
            &[open("x", "All new.")],
            &[("now", &["a"], Some("First"))],
        ),
    ];
    let chapters = chapters();
    for (name, open, expected) in rows {
        let text = BoundaryRequest {
            scope: &at(now.point.clone()),
            chapters: &chapters,
            heads: &heads,
            current_chapter_id: "now",
            named: &[],
            references: &references,
            open,
            held: &HashSet::new(),
        }
        .text();
        let found: Vec<_> = (text.chapters.iter())
            .map(|chapter| (chapter.target.clone(), chapter.body.as_deref()))
            .collect();
        let expected: Vec<_> = (expected.iter())
            .map(|(id, blocks, body)| (target(id, blocks), *body))
            .collect();
        assert_eq!(found, expected, "{name}");
        for (target, _) in found
            .iter()
            .filter(|(target, _)| target.chapter_id == "later")
        {
            let limited = (text.limited.iter()).any(|one| one.chapter_id == target.chapter_id);
            assert!(limited, "{name}");
        }
    }
}

#[test]
fn a_held_block_is_no_target_and_a_passage_of_an_earlier_revision_has_no_text() {
    let now = marked(&[("a", "First."), ("b", "Second.|"), ("c", "Third.")]);
    let heads = [head("now", &now.blocks)];
    let old = PassageContextTarget {
        base_authoritative_revision_id: "old".to_owned(),
        ..target("later", &["x"])
    };
    let text = BoundaryRequest {
        scope: &at(now.point),
        chapters: &chapters(),
        heads: &heads,
        current_chapter_id: "now",
        named: std::slice::from_ref(&old),
        references: &[],
        open: &[],
        held: &HashSet::from(["a".to_owned()]),
    }
    .text();
    let found: Vec<_> = (text.chapters.iter())
        .map(|chapter| (&chapter.target, chapter.body.as_deref()))
        .collect();
    assert_eq!(
        found,
        [
            (&target("now", &["b"]), Some("First.\nSecond.")),
            (&old, None)
        ]
    );
}

#[test]
fn a_later_run_step_keeps_only_the_paragraphs_that_the_author_named() {
    let blocks = ["a", "b", "c"].map(|id| block(id, "Text."));
    let heads = [head("now", &blocks), head("later", &blocks[1..])];
    let limited = |block_id: &str, hidden_after: &str| LimitedBlock {
        chapter_id: "now".to_owned(),
        manuscript_block_id: block_id.to_owned(),
        hidden_before: String::new(),
        hidden_after: hidden_after.to_owned(),
    };
    let before = [
        target("now", &["a", "b", "c"]),
        target("later", &["a", "b"]),
        target("gone", &["a"]),
    ];
    let kept = kept_passages(
        &before,
        "now",
        &[limited("b", " Hidden."), limited("c", "")],
        &heads,
    );
    assert_eq!(kept, [target("now", &["c"]), target("later", &["b"])]);
}
