use super::ranges;

#[test]
fn the_block_numbers_become_sorted_ranges() {
    let cases: [(&[usize], &str); 4] = [
        (&[], ""),
        (&[7], "7"),
        (&[3, 1, 2, 7], "1-3,7"),
        (&[5, 4, 9, 10, 12], "4-5,9-10,12"),
    ];
    for (blocks, want) in cases {
        assert_eq!(ranges(blocks.to_vec()), want);
    }
}
