use std::collections::HashSet;

use super::{
    MANUSCRIPT_SEARCH_PAGE_ITEM_LIMIT, MANUSCRIPT_SEARCH_PROJECTION_KIND,
    ManuscriptSearchBlockFact, ManuscriptSearchChapterFact, ManuscriptSearchCompleteness,
    ManuscriptSearchFactExtent, ManuscriptSearchFacts, ManuscriptSearchMatch, ManuscriptSearchPage,
    ManuscriptSearchRead, ManuscriptSearchReader, ManuscriptSearchRequest,
    ManuscriptSearchSelection, ManuscriptSearchSide, SearchManuscript, search_manuscript,
};
use crate::{CanonicalSnapshot, ChapterId, ProjectId, ProjectReadError, ProjectScope, UserId};

struct FixtureReader {
    read: ManuscriptSearchRead,
}

impl ManuscriptSearchReader for FixtureReader {
    async fn read_search_facts(
        &self,
        _scope: &ProjectScope,
        _fact_extent: ManuscriptSearchFactExtent,
    ) -> Result<ManuscriptSearchRead, ProjectReadError> {
        Ok(self.read.clone())
    }
}

fn owned_scope() -> ProjectScope {
    ProjectScope::new(UserId::new("user-a"), ProjectId::new("project-a"))
}

fn snapshot() -> CanonicalSnapshot {
    CanonicalSnapshot {
        snapshot_id: "snapshot-search".to_owned(),
        project_activity_position: 4,
        replay_generation: 1,
        floor_position: 0,
        redaction_profile: "storyos.author.v1".to_owned(),
        schema_profile: "storyos.public.release.1".to_owned(),
        created_at: "2026-08-31T00:00:00.000Z".to_owned(),
        expires_at: None,
    }
}

fn chapter(
    id: &str,
    volume_order: u64,
    chapter_order: u64,
    block_id: &str,
    text: &str,
) -> ManuscriptSearchChapterFact {
    ManuscriptSearchChapterFact {
        chapter_id: ChapterId::new(id),
        volume_order,
        chapter_order,
        volume_title: "Volume".to_owned(),
        title: "Chapter".to_owned(),
        head_revision_id: "revision".to_owned(),
        blocks: vec![ManuscriptSearchBlockFact {
            manuscript_block_id: block_id.to_owned(),
            block_kind: storyos_core::ManuscriptBlockKind::Paragraph,
            text: text.to_owned(),
            first_line: None,
        }],
    }
}

fn facts(chapters: Vec<ManuscriptSearchChapterFact>) -> ManuscriptSearchFacts {
    ManuscriptSearchFacts {
        snapshot: snapshot(),
        current_chapter_id: Some(ChapterId::new("chapter-a")),
        chapters,
        suggested_block_ids: HashSet::new(),
        changed_chapters: Vec::new(),
    }
}

fn ready(facts: ManuscriptSearchFacts) -> ManuscriptSearchRead {
    ManuscriptSearchRead::Ready(Box::new(facts))
}

fn manuscript_request(query_text: &str) -> ManuscriptSearchRequest {
    ManuscriptSearchRequest {
        query_text: query_text.to_owned(),
        selection: ManuscriptSearchSelection::Manuscript,
        required_watermark: None,
    }
}

#[tokio::test]
async fn astral_unicode_before_and_inside_matches_keeps_exact_utf16_ranges() {
    let scope = owned_scope();
    let facts = facts(vec![chapter(
        "chapter-a",
        /*volume_order*/ 1,
        /*chapter_order*/ 1,
        "block-a",
        "😀ax😀b😀cx😀d",
    )]);
    let snapshot = facts.snapshot.clone();
    let reader = FixtureReader { read: ready(facts) };

    let result = search_manuscript(&reader, &scope, &manuscript_request("x😀"))
        .await
        .unwrap();

    assert_eq!(
        result,
        SearchManuscript::Ready(ManuscriptSearchPage {
            source_snapshot: snapshot,
            projection_kind: MANUSCRIPT_SEARCH_PROJECTION_KIND.to_owned(),
            projection_generation: 4,
            projection_watermark: 4,
            required_watermark: None,
            completeness: ManuscriptSearchCompleteness::Complete,
            lag: 0,
            items: vec![
                ManuscriptSearchMatch {
                    chapter_id: ChapterId::new("chapter-a"),
                    manuscript_block_id: "block-a".to_owned(),
                    start: 3,
                    end: 6,
                    before: whole("😀a"),
                    after: whole("b😀cx😀d"),
                    open_suggestion: false,
                },
                ManuscriptSearchMatch {
                    chapter_id: ChapterId::new("chapter-a"),
                    manuscript_block_id: "block-a".to_owned(),
                    start: 10,
                    end: 13,
                    before: whole("😀ax😀b😀c"),
                    after: whole("d"),
                    open_suggestion: false,
                },
            ],
            page_count: 2,
        })
    );
}

#[tokio::test]
async fn dense_ascii_page_decodes_each_utf16_unit_once() {
    const BLOCK_LEN: usize = 1_000_001;
    const MATCH_STRIDE: usize = 2_000;
    const TARGET_UTF16_UNITS: u64 = 997_502;
    let mut text = vec![b'a'; BLOCK_LEN];
    for offset in (0..=1_000_000).step_by(MATCH_STRIDE) {
        text[offset] = b'x';
    }
    let text = String::from_utf8(text).expect("ascii block");
    let scope = owned_scope();
    let reader = FixtureReader {
        read: ready(facts(vec![chapter(
            "chapter-a",
            /*volume_order*/ 1,
            /*chapter_order*/ 1,
            "block-a",
            &text,
        )])),
    };

    super::utf16_decode_count::reset();
    let result = search_manuscript(&reader, &scope, &manuscript_request("x"))
        .await
        .unwrap();

    match result {
        SearchManuscript::Ready(page) => {
            assert_eq!(page.items.len(), MANUSCRIPT_SEARCH_PAGE_ITEM_LIMIT);
            assert_eq!(page.completeness, ManuscriptSearchCompleteness::Truncated);
            assert_eq!(page.page_count, MANUSCRIPT_SEARCH_PAGE_ITEM_LIMIT as u64);
            assert_eq!(page.items[0].start, 0);
            assert_eq!(page.items[0].end, 1);
            assert_eq!(
                page.items[MANUSCRIPT_SEARCH_PAGE_ITEM_LIMIT - 1].start,
                998_000
            );
            assert_eq!(
                page.items[MANUSCRIPT_SEARCH_PAGE_ITEM_LIMIT - 1].end,
                998_001
            );
        }
        other => panic!("expected ready search, got {other:?}"),
    }
    assert_eq!(super::utf16_decode_count::take(), TARGET_UTF16_UNITS);
}

fn whole(text: &str) -> ManuscriptSearchSide {
    ManuscriptSearchSide {
        text: text.to_owned(),
        truncated: false,
    }
}

fn cut(text: &str) -> ManuscriptSearchSide {
    ManuscriptSearchSide {
        text: text.to_owned(),
        truncated: true,
    }
}

/// The text before and after each match of `query` in a Chapter with one Block `text`.
async fn sides_of(text: &str, query: &str) -> Vec<(ManuscriptSearchSide, ManuscriptSearchSide)> {
    let reader = FixtureReader {
        read: ready(facts(vec![chapter(
            "chapter-a",
            /*volume_order*/ 1,
            /*chapter_order*/ 1,
            "block-a",
            text,
        )])),
    };
    match search_manuscript(&reader, &owned_scope(), &manuscript_request(query))
        .await
        .unwrap()
    {
        SearchManuscript::Ready(page) => page
            .items
            .into_iter()
            .map(|item| (item.before, item.after))
            .collect(),
        other => panic!("expected ready search, got {other:?}"),
    }
}

#[tokio::test]
async fn match_in_a_long_sentence_shows_two_hundred_characters_on_each_side_with_cut_signs() {
    let before = "前".to_owned() + &"甲乙".repeat(100);
    let after = "丙丁".repeat(100) + "后";

    let sides = sides_of(&format!("{before}星辰{after}"), "星辰").await;

    assert_eq!(
        sides,
        vec![(cut(&"甲乙".repeat(100)), cut(&"丙丁".repeat(100)))]
    );
}

#[tokio::test]
async fn match_shows_its_complete_sentence_and_each_sentence_that_it_is_in() {
    let text = "江上有雾。　老人说：“星辰落了。”他没有抬头。";

    assert_eq!(
        (sides_of(text, "星辰").await, sides_of(text, "”他").await),
        (
            vec![(whole("老人说：“"), whole("落了。”"))],
            vec![(whole("老人说：“星辰落了。"), whole("没有抬头。"))],
        )
    );
}

#[tokio::test]
async fn match_at_the_start_or_the_end_of_a_block_has_an_empty_side_with_no_cut_sign() {
    let twenty = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸";

    let at_start = sides_of(&format!("星辰{twenty}"), "星辰").await;
    let at_end = sides_of(&format!("{twenty}星辰"), "星辰").await;

    assert_eq!(
        (at_start, at_end),
        (
            vec![(whole(""), whole(twenty))],
            vec![(whole(twenty), whole(""))],
        )
    );
}

#[tokio::test]
async fn side_near_characters_of_more_than_one_utf16_unit_or_byte_keeps_whole_characters() {
    let before = "a".repeat(3) + &"😀é".repeat(100);
    let after = "漢😀".repeat(100) + "z";

    let sides = sides_of(&format!("{before}X{after}"), "X").await;

    assert_eq!(
        sides,
        vec![(cut(&"😀é".repeat(100)), cut(&"漢😀".repeat(100)))]
    );
}

#[tokio::test]
async fn two_matches_in_one_block_each_have_their_own_sides() {
    let sides = sides_of("甲星辰乙星辰丙", "星辰").await;

    assert_eq!(
        sides,
        vec![
            (whole("甲"), whole("乙星辰丙")),
            (whole("甲星辰乙"), whole("丙")),
        ]
    );
}

#[tokio::test]
async fn a_match_tells_whether_its_block_has_an_open_suggestion() {
    let scope = owned_scope();
    let chapters = vec![
        chapter(
            "chapter-a",
            /*volume_order*/ 1,
            /*chapter_order*/ 1,
            "block-a",
            "雨",
        ),
        chapter(
            "chapter-b",
            /*volume_order*/ 1,
            /*chapter_order*/ 2,
            "block-b",
            "雨",
        ),
    ];
    let reader = FixtureReader {
        read: ready(ManuscriptSearchFacts {
            suggested_block_ids: HashSet::from(["block-b".to_owned()]),
            ..facts(chapters)
        }),
    };
    let SearchManuscript::Ready(page) =
        search_manuscript(&reader, &scope, &manuscript_request("雨"))
            .await
            .unwrap()
    else {
        panic!("the search is not ready");
    };
    let flags: Vec<bool> = page.items.iter().map(|item| item.open_suggestion).collect();
    assert_eq!(flags, [false, true]);
}
