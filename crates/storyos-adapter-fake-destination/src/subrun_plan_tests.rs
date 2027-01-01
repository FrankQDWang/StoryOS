use super::Script;

/// ADR 0103: the script gives at most 5 calls, one more than the Subrun Requests of one
/// Run. A larger count, or a count that is not a number, does not get the Subrun script.
#[test]
fn the_script_gives_at_most_five_calls() {
    let counts = ["", " 1", " 5", " 6", " 18446744073709551616", " x", "x"]
        .map(|suffix| format!("SCRIPT:start_subrun{suffix}"));
    assert_eq!(
        counts.each_ref().map(|script| super::script(script)),
        [
            Some(Script::One),
            Some(Script::Indexed(1)),
            Some(Script::Indexed(5)),
            None,
            None,
            None,
            None
        ]
    );
}
