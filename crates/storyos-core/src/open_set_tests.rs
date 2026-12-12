use super::*;

fn target(
    chapter_id: &str,
    block_id: &str,
    base: &str,
    kind: DeclaredTargetKind,
) -> DeclaredLocation {
    DeclaredLocation {
        chapter_id: chapter_id.to_owned(),
        block_id: block_id.to_owned(),
        base_revision_id: base.to_owned(),
        kind,
    }
}

fn chapter_block(chapter_id: &str, block_id: &str, base: &str) -> DeclaredLocation {
    target(chapter_id, block_id, base, DeclaredTargetKind::ChapterBlock)
}

fn shown(chapter_id: &str, revision_id: &str) -> ShownChapter {
    ShownChapter {
        chapter_id: chapter_id.to_owned(),
        revision_id: revision_id.to_owned(),
    }
}

fn got(chapter_id: &str, revision_id: &str, block_ids: &[&str]) -> GotChapterBlocks {
    GotChapterBlocks {
        chapter_id: chapter_id.to_owned(),
        revision_id: revision_id.to_owned(),
        block_ids: block_ids.iter().map(|block| (*block).to_owned()).collect(),
    }
}

fn change(chapter_id: &str, block_id: &str) -> ProseChangeCandidate {
    ProseChangeCandidate {
        chapter_id: chapter_id.to_owned(),
        manuscript_block_id: block_id.to_owned(),
        base_authoritative_revision_id: String::new(),
        candidate_text: "Text.".to_owned(),
        explanation: "Why.".to_owned(),
    }
}

#[test]
fn a_got_chapter_gives_each_block_in_block_order_and_keeps_a_joinable_block_at_its_place() {
    // Blocks a1, a2, a3; a Proposal holds a3, and the request declares a2 joinable. The request
    // left a3 out, and a later read of Fog gave r9.
    let joinable = DeclaredTargetKind::JoinableBlock { distance: -1 };
    let request = [
        chapter_block("a", "a1", "r1"),
        target("a", "a2", "r1", joinable),
        chapter_block("x", "x1", "r5"),
    ];
    let open = open_set(
        &request,
        &[
            got("fog", "r9", &["f1", "f2"]),
            got("a", "r1", &["a1", "a2", "a3"]),
        ],
    );

    assert_eq!(
        open,
        [
            chapter_block("a", "a1", "r1"),
            target("a", "a2", "r1", joinable),
            chapter_block("a", "a3", "r1"),
            chapter_block("x", "x1", "r5"),
            chapter_block("fog", "f1", "r9"),
            chapter_block("fog", "f2", "r9"),
        ]
    );
}

#[test]
fn a_later_revision_of_a_chapter_replaces_the_base_of_its_request_targets() {
    let request = [
        chapter_block("a", "a1", "r1"),
        chapter_block("a", "a2", "r1"),
    ];

    assert_eq!(
        open_set(&request, &[got("a", "r2", &["a2", "a1"])]),
        [
            chapter_block("a", "a2", "r2"),
            chapter_block("a", "a1", "r2")
        ]
    );
}

#[test]
fn with_no_got_chapter_the_open_set_is_the_request() {
    let candidate = target("a", "a1", "c1", DeclaredTargetKind::PendingCandidate);
    let request = [candidate.clone(), chapter_block("b", "b1", "r2")];

    assert_eq!(open_set(&request, &[]), request);
}

#[test]
fn the_last_revision_of_each_chapter_follows_the_order_of_the_run() {
    let facts = [
        GotChapters::ToolResult {
            decision_position: 1,
            call_position: 1,
            chapters: vec![shown("fog", "f3")],
        },
        GotChapters::ToolResult {
            decision_position: 1,
            call_position: 0,
            chapters: vec![shown("fog", "f2"), shown("a", "a2")],
        },
        GotChapters::Request {
            decision_position: 1,
            chapters: vec![shown("a", "a1"), shown("fog", "f1")],
        },
        GotChapters::Request {
            decision_position: 2,
            chapters: vec![shown("a", "a3")],
        },
    ];

    assert_eq!(
        last_got_revisions(&facts),
        BTreeMap::from([
            ("a".to_owned(), "a3".to_owned()),
            ("fog".to_owned(), "f3".to_owned())
        ])
    );
}

#[test]
fn changes_come_in_the_block_order_of_the_open_set() {
    let open = [
        chapter_block("a", "a1", "r1"),
        chapter_block("a", "a2", "r1"),
        chapter_block("fog", "f1", "r9"),
    ];
    let changes = [change("fog", "f1"), change("a", "a2"), change("a", "a1")];

    let ordered: Vec<_> = (in_open_set_order(&changes, &open).into_iter())
        .map(|change| change.manuscript_block_id.as_str())
        .collect();

    assert_eq!(ordered, ["a1", "a2", "f1"]);
}

#[test]
fn an_open_set_over_the_item_limit_validates_one_change() {
    let blocks: Vec<String> = (0..=crate::CONTEXT_ITEM_TOKEN_LIMIT + 1)
        .map(|index| format!("b{index}"))
        .collect();
    let open: Vec<DeclaredLocation> = (blocks.iter())
        .map(|block| chapter_block("a", block, "r1"))
        .collect();
    let mut one = change("a", "b7");
    one.base_authoritative_revision_id = "r1".to_owned();

    assert_eq!(crate::prose_change_refusal(&open, &[one]), None);
}
