use super::{OpenAuthorAction, author_edit_takes_back};

fn edit(sequence: u64) -> OpenAuthorAction {
    OpenAuthorAction {
        sequence,
        edits_chapter: true,
    }
}

#[test]
fn a_save_takes_back_only_open_edits_of_its_chapter_from_the_named_one_with_the_text_before_it() {
    let other = OpenAuthorAction {
        sequence: 8,
        edits_chapter: false,
    };
    let rows = [
        ("one edit", 9, vec![edit(9)], true, true),
        (
            "a run of edits",
            7,
            vec![edit(9), edit(8), edit(7)],
            true,
            true,
        ),
        ("another text", 9, vec![edit(9)], false, false),
        (
            "another action between",
            7,
            vec![edit(9), other, edit(7)],
            true,
            false,
        ),
        (
            "another action at the name",
            8,
            vec![edit(9), other],
            true,
            false,
        ),
        // The named action is not open: a Compensation took it back, or it does not exist.
        ("a closed name", 7, vec![edit(9)], true, false),
        ("no open action", 9, vec![], true, false),
    ];
    let observed: Vec<_> = rows
        .iter()
        .map(|(name, named, open, restores, _)| {
            (*name, author_edit_takes_back(*named, open, *restores))
        })
        .collect();
    let expected: Vec<_> = rows
        .iter()
        .map(|(name, .., expected)| (*name, *expected))
        .collect();
    assert_eq!(observed, expected);
}
