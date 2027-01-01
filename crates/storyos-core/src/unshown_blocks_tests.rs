use super::*;

/// A search with very many hits keeps the first omitted Blocks in result order and the exact count of
/// the others. A Block that two passages have is one Block.
#[test]
fn the_record_names_the_first_omitted_blocks_and_counts_the_rest() {
    let mut unshown = UnshownBlocks::default();
    let blocks = (1..=300).flat_map(|block| [(0, block), (1, block), (1, block)]);
    unshown.omit(OmissionReason::ResultLimit, blocks, |index| {
        [("a", "a1"), ("b", "b1")][index]
    });
    let named = |chapter_id: &str| OmittedBlocks {
        chapter_id: chapter_id.to_owned(),
        revision_id: format!("{chapter_id}1"),
        reason: OmissionReason::ResultLimit,
        blocks: (1..=250).collect(),
    };
    assert_eq!(
        unshown,
        UnshownBlocks {
            partial: Vec::new(),
            omitted: vec![named("a"), named("b")],
            omitted_unnamed: 100,
        }
    );
}
