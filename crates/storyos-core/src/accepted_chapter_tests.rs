use super::*;
use crate::ManuscriptBlockKind;

fn block(id: &str, text: &str) -> ManuscriptBlock {
    ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        block_kind: ManuscriptBlockKind::Paragraph,
        text: text.to_owned(),
        first_line: None,
    }
}

fn accepted(
    blocks: &[ManuscriptBlock],
    changes: &[(&str, AcceptedChange<'_>)],
) -> Vec<(String, String)> {
    let mut next = 0;
    accepted_chapter_blocks(
        blocks,
        |id| {
            changes
                .iter()
                .find(|(block_id, _)| *block_id == id)
                .map(|(_, change)| *change)
        },
        || {
            next += 1;
            format!("new-{next}")
        },
    )
    .into_iter()
    .map(|block| (block.manuscript_block_id, block.text))
    .collect()
}

fn pairs(blocks: &[(&str, &str)]) -> Vec<(String, String)> {
    blocks
        .iter()
        .map(|(id, text)| ((*id).to_owned(), (*text).to_owned()))
        .collect()
}

/// A removed Block leaves, and each other Block keeps its place, also beside a replacement with a
/// line feed. When each Block leaves, the first Block stays with empty text. A replacement with an
/// empty text, as a candidate that the author made empty, keeps its Block with empty text.
#[test]
fn a_removed_block_leaves_the_chapter_and_a_chapter_keeps_one_block() {
    let chapter = [block("a", "A."), block("b", "B."), block("c", "C.")];
    let removal = AcceptedChange::Removal;

    assert_eq!(
        [
            accepted(&chapter, &[("b", removal)]),
            accepted(
                &chapter,
                &[
                    ("a", AcceptedChange::Replacement("One.\nTwo.")),
                    ("b", removal)
                ]
            ),
            accepted(&chapter, &[("a", removal), ("b", removal), ("c", removal)]),
            accepted(&chapter[..1], &[("a", removal)]),
            accepted(&chapter, &[("b", AcceptedChange::Replacement(""))]),
        ],
        [
            pairs(&[("a", "A."), ("c", "C.")]),
            pairs(&[("a", "One."), ("new-1", "Two."), ("c", "C.")]),
            pairs(&[("a", "")]),
            pairs(&[("a", "")]),
            pairs(&[("a", "A."), ("b", ""), ("c", "C.")]),
        ]
    );
}
