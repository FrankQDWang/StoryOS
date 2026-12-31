use super::*;

#[test]
fn a_refusal_with_no_chapter_is_a_fault() {
    let nothing = |too_large_chapter_id| {
        Some(NothingReplaced {
            kept_block_ids: Vec::new(),
            too_large_chapter_id,
        })
    };
    let named = too_large_chapter(nothing(Some("chapter-a".to_owned())));
    assert_eq!(named.unwrap(), "chapter-a");
    for record in [nothing(None), None] {
        assert!(matches!(
            too_large_chapter(record),
            Err(ProjectCommandError::Unavailable(_))
        ));
    }
}
