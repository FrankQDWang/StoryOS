use storyos_core::{
    GivenPlace, ManuscriptBlock, ManuscriptBlockKind, PassageContextTarget, SelectionReference,
    TextPoint, WritingScope, count_stored_texts, parse_ordinary_passage_request,
    stored_chapter_payload,
};

use super::{ListedChapter, WorkingChapters, read_listed_chapters};
use crate::manuscript_block::blocks_from_stored_payload;
use crate::ordinary_passage_targets::resolve;
use crate::passage_collection::available_chapter;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{titled_chapter, titled_volume};
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::assisted_chapter;
use crate::statement_cache::Client;

fn block_id(number: usize) -> String {
    format!("018f0000-0000-7001-8000-0000000026e{}", number + 6)
}

fn blocks(texts: &[&str]) -> Vec<ManuscriptBlock> {
    (texts.iter().enumerate())
        .map(|(number, text)| ManuscriptBlock {
            manuscript_block_id: block_id(number),
            block_kind: match number {
                1 => ManuscriptBlockKind::Heading,
                _ => ManuscriptBlockKind::Paragraph,
            },
            text: (*text).to_owned(),
            first_line: None,
        })
        .collect()
}

async fn volume_of(admin: &Client, chapter_id: &str) -> String {
    let row = admin
        .query_one(
            "SELECT parent_volume_id::text FROM storyos.manuscript_objects
              WHERE manuscript_object_id = $1::text::uuid",
            &[&chapter_id],
        )
        .await
        .unwrap();
    row.get(/*idx*/ 0)
}

/// Begins a transaction whose writes of stored text pass no check.
async fn begin(admin: &Client) {
    let begun = admin.batch_execute("BEGIN; SET LOCAL session_replication_role = replica");
    begun.await.unwrap();
}

/// Makes `stored` the head text of `chapter_id`, with the first `members` Blocks as its members.
async fn store_text(admin: &Client, chapter_id: &str, stored: &str, members: usize) {
    let ids: Vec<String> = (0..members).map(block_id).collect();
    for sql in [
        "DELETE FROM storyos.manuscript_revision_members
          WHERE manuscript_object_id = $1::text::uuid AND $2::text[] IS NOT NULL",
        "INSERT INTO storyos.manuscript_blocks
           (owner_user_id, project_id, manuscript_block_id, manuscript_object_id, block_kind)
         SELECT owner_user_id, project_id, member::uuid, manuscript_object_id, 'paragraph'
           FROM storyos.manuscript_objects, unnest($2::text[]) AS member
          WHERE manuscript_object_id = $1::text::uuid
         ON CONFLICT DO NOTHING",
        "INSERT INTO storyos.manuscript_revision_members
           (owner_user_id, project_id, manuscript_object_id, revision_id, manuscript_block_id,
            block_order)
         SELECT owner_user_id, project_id, manuscript_object_id, current_revision_id,
                member::uuid, place
           FROM storyos.authoritative_heads,
                unnest($2::text[]) WITH ORDINALITY AS members(member, place)
          WHERE manuscript_object_id = $1::text::uuid",
    ] {
        admin.execute(sql, &[&chapter_id, &ids]).await.unwrap();
    }
    admin
        .execute(
            "UPDATE storyos.authoritative_payloads AS payload
                SET canonical_bytes = $2
               FROM storyos.authoritative_heads AS head
               JOIN storyos.authoritative_revisions AS revision
                 ON revision.revision_id = head.current_revision_id
              WHERE head.manuscript_object_id = $1::text::uuid
                AND payload.payload_id = revision.payload_id",
            &[&chapter_id, &stored.as_bytes()],
        )
        .await
        .unwrap();
}

/// The count of the database is the count of `count_stored_texts`, which counts Unicode scalar
/// values and nothing between two Blocks.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_database_counts_the_characters_as_the_statistics_do() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "26e").await;
    let mixed = "林舟𠮷👩\u{200d}🚀，e\u{301}\n\"渡口\"\\";
    let versioned = stored_chapter_payload(&blocks(&["第一章", mixed, "", "Alpha"]));
    // For each stored text: the count of its member rows, and whether the database counts it.
    let cases = [
        ("one paragraph", mixed.to_owned(), 1, true),
        ("an empty paragraph", String::new(), 1, true),
        ("more than one Block", versioned.clone(), 4, true),
        ("a payload of other Blocks", versioned.clone(), 3, false),
        ("a payload with no member", versioned, 0, false),
        ("a paragraph with no member", mixed.to_owned(), 0, true),
        (
            "a paragraph that starts as JSON",
            " {𠮷".to_owned(),
            1,
            false,
        ),
        (
            "a paragraph that is JSON",
            r#"{"blocks":7}"#.to_owned(),
            1,
            false,
        ),
        (
            "a payload with a NUL",
            stored_chapter_payload(&blocks(&["a\0b", "渡口"])),
            2,
            false,
        ),
    ];
    begin(&admin).await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (case, stored, members, counted) in cases {
        store_text(&admin, &chapter_id, &stored, members).await;
        let ids: Vec<String> = (0..members).map(block_id).collect();
        let held = blocks_from_stored_payload(&stored, &ids);
        let length =
            count_stored_texts(held.iter().map(|block| block.text.as_str())).character_count;
        let chapters = read_listed_chapters(&admin, &scope, Some(&[]))
            .await
            .unwrap();
        let [
            ListedChapter {
                entry,
                old_form,
                blocks: read,
                ..
            },
        ] = &chapters[..]
        else {
            panic!("the Project has one Chapter");
        };
        observed.push((case, entry.length, old_form.is_none() && read.is_empty()));
        expected.push((case, length, counted));
        // A named Chapter has its Blocks, whoever counts them.
        let chapters = read_listed_chapters(&admin, &scope, Some(&[&chapter_id]))
            .await
            .unwrap();
        assert_eq!((case, &chapters[0].blocks), (case, &held));
    }
    admin.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(observed, expected);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_a_named_chapter_gives_its_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, first) = assisted_chapter(&store, "26f").await;
    let volume_id = volume_of(&admin, &first).await;
    for (suffix, title, revision) in [("26f5", "Chapter B", 3), ("26f6", "Chapter C", 4)] {
        titled_chapter(&store, &scope, suffix, &volume_id, title, revision).await;
    }
    let mut observed = Vec::new();
    for named in [Some(&[][..]), Some(&[first.as_str()][..]), None] {
        let chapters = read_listed_chapters(&admin, &scope, named).await.unwrap();
        observed.push(
            (chapters.iter())
                .map(|chapter| (chapter.entry.title.clone(), chapter.blocks.len()))
                .collect::<Vec<_>>(),
        );
    }

    let blocks = |a, b, c| {
        [
            ("第1章 Chapter A", a),
            ("第2章 Chapter B", b),
            ("第3章 Chapter C", c),
        ]
        .map(|(title, count)| (title.to_owned(), count))
        .to_vec()
    };
    assert_eq!(
        observed,
        [blocks(0, 0, 0), blocks(1, 0, 0), blocks(1, 1, 1)]
    );
}

/// The order is the order of the Volumes, then of their Chapters, and not the order of creation. A
/// number in a message is the shown number, so it does not count a Chapter with no number. A count from the end counts
/// Blocks.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_message_names_a_chapter_by_its_place_and_blocks_from_the_end() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, first) = assisted_chapter(&store, "287").await;
    let volume_id = volume_of(&admin, &first).await;
    let later = titled_volume(&store, &scope, "2875", "Volume B", 3).await;
    let last = titled_chapter(&store, &scope, "2876", &later, "Chapter C", 4).await;
    let prologue = titled_chapter(&store, &scope, "2878", &volume_id, "楔子", 5).await;
    let second = titled_chapter(&store, &scope, "2877", &volume_id, "Chapter B", 6).await;
    begin(&admin).await;
    let text = stored_chapter_payload(&blocks(&["one", "two", "three"]));
    store_text(&admin, &second, &text, 3).await;
    let (mut named, mut last_block) = (Vec::new(), String::new());
    for message in [
        "Revise paragraph 1 of chapter 2",
        "修改\"Chapter B\"后2段",
        "修改\"Chapter B\"倒数第1段",
        "修改\"第2章 Chapter B\"后2段",
        "Revise paragraph 1 of chapter 3",
        "Revise paragraph 1 of chapter 4",
    ] {
        let working = WorkingChapters::read(&admin, &scope, &first, message, None, None)
            .await
            .unwrap();
        let order: Vec<_> = (working.chapters.iter())
            .map(|chapter| (chapter.entry.volume_order, &chapter.entry.chapter_id))
            .collect();
        assert_eq!(
            order,
            [(1, &first), (1, &prologue), (1, &second), (2, &last)]
        );
        let blocks = &working.chapter(&last).unwrap().blocks;
        last_block = blocks[0].manuscript_block_id.clone();
        let request = parse_ordinary_passage_request(message).unwrap().unwrap();
        named.push(resolve(&working, &first, &request).map(|targets| {
            (targets.into_iter())
                .map(|target| (target.chapter_id, target.manuscript_block_ids))
                .collect::<Vec<_>>()
        }));
    }
    admin.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(
        named,
        [
            Some(vec![(second.clone(), vec![block_id(0)])]),
            Some(vec![(second.clone(), vec![block_id(1), block_id(2)])]),
            Some(vec![(second.clone(), vec![block_id(2)])]),
            Some(vec![(second, vec![block_id(1), block_id(2)])]),
            Some(vec![(last, vec![last_block])]),
            None,
        ]
    );
}

/// A passage gives a Chapter in the old form its one Block, and a selection does not: no page had a
/// Block of such a Chapter to select.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_a_passage_upgrades_another_chapter_in_the_old_form() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, first) = assisted_chapter(&store, "288").await;
    let volume_id = volume_of(&admin, &first).await;
    let old = titled_chapter(&store, &scope, "2885", &volume_id, "Chapter B", 3).await;
    let (revision, _) = crate::shared_tests::chapter_list_context::head(&admin, &old).await;
    let point = || TextPoint {
        manuscript_block_id: block_id(0),
        offset: 0,
    };
    let selection = [SelectionReference::ChapterText {
        chapter_id: old.clone(),
        base_authoritative_revision_id: revision.clone(),
        start: point(),
        end: point(),
    }];
    let passage = [PassageContextTarget {
        chapter_id: old.clone(),
        base_authoritative_revision_id: revision,
        manuscript_block_ids: Vec::new(),
    }];
    let mut observed = Vec::new();
    for (passages, references) in [(None, Some(&selection[..])), (Some(&passage[..]), None)] {
        begin(&admin).await;
        store_text(&admin, &old, "渡口", 0).await;
        let mut working = WorkingChapters::read(&admin, &scope, &first, "", passages, references)
            .await
            .unwrap();
        working.upgrade(&admin, &scope).await.unwrap();
        let chapter = available_chapter(&working, &passage[0]).unwrap();
        let texts: Vec<_> = (chapter.blocks.iter())
            .map(|block| block.text.clone())
            .collect();
        observed.push((texts, chapter.entry.length));
        admin.batch_execute("ROLLBACK").await.unwrap();
    }

    assert_eq!(observed, [(vec![], 0), (vec!["渡口".to_owned()], 2)]);
}

/// The list of the Chapters gives a Chapter in the old form the length 0 (see above), and its text is
/// manuscript text that follows the Current Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_later_chapter_in_the_old_form_is_later_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, first) = assisted_chapter(&store, "e1f").await;
    let volume_id = volume_of(&admin, &first).await;
    let old = titled_chapter(&store, &scope, "e1f5", &volume_id, "Chapter B", 3).await;
    begin(&admin).await;
    let mut observed = Vec::new();
    for text in ["渡口", ""] {
        store_text(&admin, &old, text, 0).await;
        let working = WorkingChapters::read(&admin, &scope, &first, "", None, None)
            .await
            .unwrap();
        let resolved = crate::insertion_point::writing_scope(
            &admin,
            &scope,
            &working,
            working.chapter(&first),
            GivenPlace::Request(None),
        )
        .await
        .unwrap();
        observed.push((
            working.chapter(&old).unwrap().entry.length,
            matches!(resolved, Some(WritingScope::PermittedPrefix { .. })),
            matches!(resolved, Some(WritingScope::NoLaterText { .. })),
        ));
    }
    admin.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(observed, [(0, true, false), (0, false, true)]);
}
