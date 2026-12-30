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
    .map(|(chapter_id, kind)| listed_target(chapter_id, kind, "a"));

    assert_eq!(listed, [true, true, true, false, false, true]);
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
