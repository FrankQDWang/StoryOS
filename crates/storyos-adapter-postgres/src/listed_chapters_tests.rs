use storyos_core::{
    ManuscriptBlock, ManuscriptBlockKind, count_stored_texts, stored_chapter_payload,
};

use super::{ListedChapter, read_listed_chapters};
use crate::manuscript_block::blocks_from_stored_payload;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::titled_chapter;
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
/// values and one line feed between two Blocks.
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
    admin
        .batch_execute("BEGIN; SET LOCAL session_replication_role = replica")
        .await
        .unwrap();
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
    let volume_id = {
        let row = admin
            .query_one(
                "SELECT parent_volume_id::text FROM storyos.manuscript_objects
                  WHERE manuscript_object_id = $1::text::uuid",
                &[&first],
            )
            .await
            .unwrap();
        row.get::<_, String>(/*idx*/ 0)
    };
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
        [("Chapter A", a), ("Chapter B", b), ("Chapter C", c)]
            .map(|(title, count)| (title.to_owned(), count))
            .to_vec()
    };
    assert_eq!(
        observed,
        [blocks(0, 0, 0), blocks(1, 0, 0), blocks(1, 1, 1)]
    );
}
