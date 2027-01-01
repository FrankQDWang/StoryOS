use super::*;

fn passage(chapter_id: &str, block_ids: &[&str]) -> PassageContextTarget {
    PassageContextTarget {
        chapter_id: chapter_id.to_owned(),
        base_authoritative_revision_id: format!("{chapter_id}-r1"),
        manuscript_block_ids: block_ids.iter().map(|block| (*block).to_owned()).collect(),
    }
}

#[test]
fn the_target_blocks_list_the_blocks_of_the_current_chapter_and_each_open_suggestion() {
    let joinable = DeclaredTargetKind::JoinableBlock { distance: 1 };
    let listed = [
        ("a", DeclaredTargetKind::ChapterBlock),
        ("a", joinable),
        ("a", DeclaredTargetKind::PendingCandidate),
        ("fog", DeclaredTargetKind::ChapterBlock),
        ("fog", joinable),
        ("fog", DeclaredTargetKind::PendingCandidate),
    ]
    .map(|(chapter_id, kind)| listed_target(chapter_id, kind, BlockExtent::Whole, "a"));

    assert_eq!(listed, [true, true, true, false, false, true]);
    for extent in [BlockExtent::Named, BlockExtent::Part] {
        let kind = DeclaredTargetKind::ChapterBlock;
        assert!(listed_target("fog", kind, extent, "a"));
    }
}

#[test]
fn named_paragraphs_keep_each_block_of_the_current_chapter_and_add_other_chapters() {
    let current = passage("a", &["a1", "a2", "a3"]);
    let named = vec![
        passage("fog", &["f2"]),
        passage("a", &["a2"]),
        passage("mist", &["m1"]),
    ];

    assert_eq!(
        with_current_chapter(current.clone(), named),
        [current, passage("fog", &["f2"]), passage("mist", &["m1"])]
    );
}

#[test]
fn the_named_paragraphs_of_a_later_step_have_the_chapter_heads() {
    let current = passage("a", &["a1", "a3", "a4"]);
    let named = [
        passage("a", &["a1", "a2"]),
        passage("fog", &["f1", "f2", "f3"]),
        passage("mist", &["m1"]),
        passage("deleted", &["d1"]),
    ];
    let head = |chapter_id: &str, block_ids: &[&str]| PassageContextTarget {
        base_authoritative_revision_id: format!("{chapter_id}-r2"),
        ..passage(chapter_id, block_ids)
    };
    let heads = [head("fog", &["f3", "f0", "f1"]), head("mist", &["m2"])];

    assert_eq!(
        (
            follow_heads(&named, current.clone(), &heads),
            follow_heads(&named[2..], current.clone(), &heads),
        ),
        (
            vec![current.clone(), head("fog", &["f3", "f1"])],
            vec![current]
        )
    );
}
