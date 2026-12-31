use super::*;

fn shown(revision_id: &str, blocks: Option<&[&str]>) -> ShownChapter {
    ShownChapter {
        chapter_id: "fog".to_owned(),
        revision_id: revision_id.to_owned(),
        open_candidates: None,
        read_blocks: blocks.map(|blocks| blocks.iter().map(|id| (*id).to_owned()).collect()),
    }
}

fn texts(revision_id: &str, blocks: &[(&str, &str)]) -> GotChapterBlocks {
    GotChapterBlocks {
        chapter_id: "fog".to_owned(),
        revision_id: revision_id.to_owned(),
        blocks: (blocks.iter())
            .map(|(id, text)| ((*id).to_owned(), (*text).to_owned()))
            .collect(),
    }
}

/// The name, the shown texts, the paragraphs of the Head, and whether the Chapter is changed.
type Case<'a> = (&'a str, &'a [ShownChapter], &'a [(&'a str, &'a str)], bool);

/// Fog is Chapter 2. The Run read the Revision `r1` with the paragraphs `Rain.` and `Wind.`, and the
/// Head is `r2`.
#[test]
fn a_chapter_is_changed_when_a_shown_text_is_not_the_text_now() {
    let read = [("f1", "Rain."), ("f2", "Wind.")];
    let whole = [shown("r1", None)];
    let first = [shown("r1", Some(&["f1"]))];
    let again = [shown("r1", None), shown("r2", None)];
    let half_again = [shown("r1", None), shown("r2", Some(&["f1"]))];
    let edited = [("f1", "Rain."), ("f2", "Hail.")];
    let cases: [Case<'_>; 11] = [
        ("an edit", &whole, &edited, true),
        (
            "a split",
            &whole,
            &[("f1", "Ra"), ("f3", "in."), ("f2", "Wind.")],
            true,
        ),
        ("a deletion", &whole, &[("f1", "Rain.")], true),
        (
            "a new paragraph",
            &whole,
            &[("f1", "Rain."), ("f2", "Wind."), ("f3", "Hail.")],
            true,
        ),
        (
            "a new empty paragraph",
            &whole,
            &[("f1", "Rain."), ("f3", ""), ("f2", "Wind.")],
            false,
        ),
        ("a move", &whole, &[("f2", "Wind."), ("f1", "Rain.")], false),
        ("an edit that goes back", &whole, &read, false),
        (
            "an edit of a paragraph that the read did not show",
            &first,
            &edited,
            false,
        ),
        (
            "an edit of the paragraph of a range",
            &first,
            &[("f1", "Hail."), ("f2", "Wind.")],
            true,
        ),
        ("a new read of the Chapter", &again, &edited, false),
        (
            "a new read of the other paragraph",
            &half_again,
            &edited,
            true,
        ),
    ];
    let head = |chapter_id: &str| NumberedHead {
        number: 2,
        chapter_id: chapter_id.to_owned(),
        revision_id: "r2".to_owned(),
    };
    for (case, shown, now, changed) in cases {
        let texts = [texts("r1", &read), texts("r2", now)];
        let expected = if changed { vec![2] } else { vec![] };

        assert_eq!(
            changed_chapters(shown, &[head("fog")], &texts),
            expected,
            "{case}"
        );
        // The author deleted Fog, so no Head has it.
        assert!(changed_chapters(shown, &[head("mist")], &texts).is_empty());
    }
}

#[test]
fn only_a_changed_chapter_costs_a_read() {
    let head = |revision_id: &str| {
        [NumberedHead {
            number: 2,
            chapter_id: "fog".to_owned(),
            revision_id: revision_id.to_owned(),
        }]
    };
    let shown = [shown("r1", None), shown("r1", Some(&["f1"]))];

    assert!(compared_revisions(&shown, &head("r1")).is_empty());
    assert!(compared_revisions(&[], &head("r2")).is_empty());
    assert_eq!(
        compared_revisions(&shown, &head("r2")),
        BTreeSet::from([("fog", "r1"), ("fog", "r2")])
    );
}

/// The Run read Fog, the author changed both paragraphs, and a search then showed only the first one.
#[test]
fn each_block_has_the_text_that_the_run_read_last() {
    let shown = [shown("r1", None), shown("r2", Some(&["f1"]))];
    let revisions = BTreeMap::from([("fog".to_owned(), "r2".to_owned())]);
    let loaded = [
        texts("r1", &[("f1", "Rain."), ("f2", "Wind.")]),
        texts("r2", &[("f1", "Hail."), ("f2", "Mist."), ("f3", "Snow.")]),
    ];

    assert_eq!(
        read_texts(&revisions, &shown, &loaded),
        [texts(
            "r2",
            &[("f1", "Hail."), ("f2", "Wind."), ("f3", "Snow.")]
        )]
    );
}

#[test]
fn the_sentence_gives_the_number_of_each_changed_chapter() {
    assert_eq!(
        changed_chapters_sentence(&[2, 5]),
        "The text of Chapter 2, Chapter 5 changed after you read it in this work: read the Chapter \
         again before you use that text."
    );
}
