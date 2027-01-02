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
        block_text: (kind != DeclaredTargetKind::PendingCandidate)
            .then(|| format!("Text of {block_id}.")),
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
        open_candidates: None,
        read_blocks: None,
    }
}

fn got(chapter_id: &str, revision_id: &str, block_ids: &[&str]) -> GotChapterBlocks {
    GotChapterBlocks {
        chapter_id: chapter_id.to_owned(),
        revision_id: revision_id.to_owned(),
        blocks: (block_ids.iter())
            .map(|block| ((*block).to_owned(), format!("Text of {block}.")))
            .collect(),
    }
}

fn suggestion(chapter_id: &str, block_id: &str, text: &str) -> OpenCandidate {
    OpenCandidate {
        chapter_id: chapter_id.to_owned(),
        manuscript_block_id: block_id.to_owned(),
        base_authoritative_revision_id: "earlier".to_owned(),
        proposal_id: "proposal".to_owned(),
        operation_id: format!("operation-{block_id}"),
        revision_id: "proposal-revision".to_owned(),
        candidate_text: text.to_owned(),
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
        &[],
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
        open_set(&request, &[got("a", "r2", &["a2", "a1"])], &[]),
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

    assert_eq!(open_set(&request, &[], &[]), request);
}

#[test]
fn a_block_with_an_open_suggestion_keeps_the_base_of_its_proposal_in_the_open_set() {
    let chapter = got("a", "r2", &["a1", "a2"]);
    let candidates = [suggestion("a", "a2", "Fog.")];

    assert_eq!(
        open_set(&[], &[chapter], &candidates),
        [
            chapter_block("a", "a1", "r2"),
            target("a", "a2", "earlier", DeclaredTargetKind::PendingCandidate),
        ]
    );
}

/// A read of a Chapter gives its open suggestions, and a search does not tell them.
#[test]
fn the_last_read_that_tells_the_open_suggestions_of_a_chapter_gives_them() {
    let told = |text: &str| ShownChapter {
        open_candidates: Some(vec![suggestion("a", "a2", text)]),
        ..shown("a", "r1")
    };
    let result = |call_position, chapter| GotChapters::ToolResult {
        decision_position: 1,
        call_position,
        chapters: vec![chapter],
    };
    let request = GotChapters::Request {
        decision_position: 1,
        chapters: vec![told("Fog.")],
        open_candidates: Vec::new(),
    };

    assert_eq!(
        last_got(vec![
            result(1, shown("a", "r2")),
            request,
            result(0, told("Mist.")),
        ]),
        LastGot {
            revisions: BTreeMap::from([("a".to_owned(), "r2".to_owned())]),
            shown: vec![told("Fog."), told("Mist."), shown("a", "r2")],
            open_candidates: vec![suggestion("a", "a2", "Mist.")],
        }
    );
}

/// The newest read of a Block gives its suggestion. A later read of another part of the Chapter does
/// not tell it, and a later read of the Block after a decision gives no suggestion for it.
#[test]
fn the_newest_read_of_each_block_gives_its_open_suggestion() {
    let read = |call_position, blocks: &[&str], open: Vec<OpenCandidate>| GotChapters::ToolResult {
        decision_position: 0,
        call_position,
        chapters: vec![ShownChapter {
            open_candidates: Some(open),
            read_blocks: Some(blocks.iter().map(|block| (*block).to_owned()).collect()),
            ..shown("a", "r1")
        }],
    };
    let open = |block: &str, text: &str| suggestion("a", block, text);
    let texts = |facts| -> Vec<(String, String)> {
        (last_got(facts).open_candidates.into_iter())
            .map(|candidate| (candidate.manuscript_block_id, candidate.candidate_text))
            .collect()
    };
    let pair = |block: &str, text: &str| (block.to_owned(), text.to_owned());
    let first = read(
        0,
        &["a1", "a2"],
        vec![open("a1", "Fog."), open("a2", "Rain.")],
    );

    assert_eq!(
        [
            texts(vec![
                first.clone(),
                read(1, &["a3"], vec![open("a3", "Wind.")])
            ]),
            texts(vec![
                first.clone(),
                read(1, &["a2"], vec![open("a2", "Hail.")])
            ]),
            texts(vec![first, read(1, &["a2"], Vec::new())]),
        ],
        [
            vec![pair("a1", "Fog."), pair("a2", "Rain."), pair("a3", "Wind.")],
            vec![pair("a1", "Fog."), pair("a2", "Hail.")],
            vec![pair("a1", "Fog.")],
        ]
    );
}

/// A request gives a referenced suggestion of a Chapter that is not in its Working text. The newest
/// of that request and a read counts, in both orders.
#[test]
fn the_newer_of_a_request_and_a_read_gives_a_referenced_suggestion() {
    let request = |decision_position, text| GotChapters::Request {
        decision_position,
        chapters: vec![shown("a", "r1")],
        open_candidates: vec![suggestion("fog", "f1", text)],
    };
    let read = GotChapters::ToolResult {
        decision_position: 0,
        call_position: 0,
        chapters: vec![ShownChapter {
            open_candidates: Some(vec![suggestion("fog", "f1", "Mist.")]),
            ..shown("fog", "r9")
        }],
    };

    assert_eq!(
        [
            last_got(vec![read.clone(), request(1, "Hail.")]).open_candidates,
            last_got(vec![read, request(0, "Fog.")]).open_candidates,
        ],
        [
            vec![suggestion("fog", "f1", "Hail.")],
            vec![suggestion("fog", "f1", "Mist.")],
        ]
    );
}

#[test]
fn the_last_revision_of_each_chapter_follows_the_order_of_the_run() {
    let facts = vec![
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
            open_candidates: Vec::new(),
        },
        GotChapters::Request {
            decision_position: 2,
            chapters: vec![shown("a", "a3")],
            open_candidates: Vec::new(),
        },
    ];

    assert_eq!(
        last_got(facts).revisions.into_iter().collect::<Vec<_>>(),
        [
            ("a".to_owned(), "a3".to_owned()),
            ("fog".to_owned(), "f3".to_owned())
        ]
    );
}

#[test]
fn a_chapter_that_only_an_earlier_run_got_gives_no_text_to_the_open_set() {
    let own = last_got(vec![GotChapters::ToolResult {
        decision_position: 0,
        call_position: 0,
        chapters: vec![shown("a", "r2")],
    }]);
    let reads = vec![shown("fog", "r9"), shown("a", "r1"), shown("a", "r2")];

    assert_eq!(
        own.open_reads(reads.clone()),
        [shown("a", "r1"), shown("a", "r2")]
    );
    assert_eq!(LastGot::default().open_reads(reads), []);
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
