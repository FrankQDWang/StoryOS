use storyos_core::{FirstLine, ManuscriptBlock, ManuscriptBlockKind};
use tokio_postgres::NoTls;

use super::{
    blocks_from_stored_payload, display_body_from_stored, parse_versioned_payload,
    persist_canonical_bytes, persist_revision_members_from_blocks,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;

const USER: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT: &str = "018f0000-0000-7001-8000-000000000002";
const CHAPTER: &str = "018f0000-0000-7001-8000-000000000003";
const EXISTING_BLOCK: &str = "018f0000-0000-7001-8000-0000000000b1";
const SECOND_BLOCK: &str = "018f0000-0000-7001-8000-0000000000b2";
const THIRD_BLOCK: &str = "018f0000-0000-7001-8000-0000000000b3";
const PAYLOAD: &str = "018f0000-0000-7001-8000-0000000000c4";
const REVISION: &str = "018f0000-0000-7001-8000-0000000000c5";

#[test]
fn two_paragraphs_including_empty_right_roundtrip_through_canonical_bytes() {
    let blocks = vec![
        ManuscriptBlock {
            manuscript_block_id: "018f0000-0000-7001-8000-0000000000b1".to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: "Hello".to_owned(),
            first_line: None,
        },
        ManuscriptBlock {
            manuscript_block_id: "018f0000-0000-7001-8000-0000000000b2".to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: String::new(),
            first_line: None,
        },
    ];
    let stored = persist_canonical_bytes(&blocks);
    let parsed = parse_versioned_payload(&stored).expect("versioned payload");
    assert_eq!(parsed, blocks);
    assert_eq!(display_body_from_stored(&stored, &parsed), "Hello\n");
}

#[test]
fn one_heading_roundtrips_through_versioned_payload_bytes() {
    let blocks = vec![ManuscriptBlock {
        manuscript_block_id: "018f0000-0000-7001-8000-0000000000b1".to_owned(),
        block_kind: ManuscriptBlockKind::Heading,
        text: "Hello".to_owned(),
        first_line: None,
    }];
    let stored = persist_canonical_bytes(&blocks);
    let parsed = parse_versioned_payload(&stored).expect("versioned payload");
    assert_eq!(parsed, blocks);
    assert_eq!(display_body_from_stored(&stored, &parsed), "Hello");
}

fn paragraph(id: &str, text: &str) -> ManuscriptBlock {
    ManuscriptBlock {
        manuscript_block_id: id.to_owned(),
        block_kind: ManuscriptBlockKind::Paragraph,
        text: text.to_owned(),
        first_line: None,
    }
}

#[test]
fn one_paragraph_reads_back_as_its_text_through_canonical_bytes() {
    let payload_text = |blocks: &[ManuscriptBlock]| {
        let encoded = persist_canonical_bytes(blocks);
        assert!(parse_versioned_payload(&encoded).is_some());
        encoded
    };
    let two = [paragraph(SECOND_BLOCK, "a"), paragraph(THIRD_BLOCK, "b")];
    let texts = [
        "Hello".to_owned(),
        String::new(),
        payload_text(&two),
        payload_text(&[ManuscriptBlock {
            block_kind: ManuscriptBlockKind::Heading,
            ..paragraph(EXISTING_BLOCK, "Inner")
        }]),
    ];
    let mut stored = Vec::new();
    for text in &texts {
        let blocks = vec![paragraph(EXISTING_BLOCK, text)];
        let encoded = persist_canonical_bytes(&blocks);
        assert_eq!(
            blocks_from_stored_payload(&encoded, &[EXISTING_BLOCK.to_owned()]),
            blocks
        );
        stored.push(encoded == *text);
    }

    // A text that the reader cannot take as a versioned payload stays the raw text.
    assert_eq!(stored, [true, true, false, false]);
}

#[test]
fn legacy_payload_with_one_member_upgrades_that_block() {
    assert_eq!(
        blocks_from_stored_payload(
            "Hello",
            &["018f0000-0000-7001-8000-0000000000b1".to_owned()]
        ),
        vec![paragraph("018f0000-0000-7001-8000-0000000000b1", "Hello")]
    );
}

#[test]
fn legacy_payload_with_more_than_one_member_decodes_no_blocks() {
    assert_eq!(
        blocks_from_stored_payload(
            "Hello",
            &[
                "018f0000-0000-7001-8000-0000000000b1".to_owned(),
                "018f0000-0000-7001-8000-0000000000b2".to_owned()
            ]
        ),
        Vec::<ManuscriptBlock>::new()
    );
}

#[derive(Debug, Eq, PartialEq)]
struct OrderedRevisionMember {
    manuscript_block_id: String,
    block_order: String,
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn several_ordered_blocks_persist_complete_payload_and_member_rows() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (runtime, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    let mut runtime = crate::statement_cache::Client::new(runtime);
    tokio::spawn(async move { connection.await.unwrap() });
    let transaction = runtime.transaction().await.unwrap();
    transaction
        .batch_execute(
            "SET LOCAL storyos.owner_user_id = '018f0000-0000-7001-8000-000000000001';
             SET LOCAL storyos.project_id = '018f0000-0000-7001-8000-000000000002';",
        )
        .await
        .unwrap();
    let blocks = vec![
        ManuscriptBlock {
            manuscript_block_id: EXISTING_BLOCK.to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: "Alpha".to_owned(),
            first_line: None,
        },
        ManuscriptBlock {
            manuscript_block_id: SECOND_BLOCK.to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: "Beta".to_owned(),
            first_line: None,
        },
        ManuscriptBlock {
            manuscript_block_id: THIRD_BLOCK.to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: "Gamma".to_owned(),
            first_line: None,
        },
    ];
    let stored = persist_canonical_bytes(&blocks);
    transaction
        .execute(
            "INSERT INTO storyos.authoritative_payloads
               (owner_user_id, project_id, payload_id, canonical_bytes)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, convert_to($4, 'UTF8'))",
            &[&USER, &PROJECT, &PAYLOAD, &stored],
        )
        .await
        .unwrap();
    transaction
        .execute(
            "INSERT INTO storyos.authoritative_revisions
               (owner_user_id, project_id, manuscript_object_id, revision_id, payload_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, $5::text::uuid)",
            &[&USER, &PROJECT, &CHAPTER, &REVISION, &PAYLOAD],
        )
        .await
        .unwrap();
    super::membership_sql_statement_count::reset();
    let inserted = persist_revision_members_from_blocks(
        &transaction,
        USER,
        PROJECT,
        CHAPTER,
        REVISION,
        &blocks,
    )
    .await
    .unwrap();
    assert_eq!(super::membership_sql_statement_count::take(), 2);
    assert_eq!(inserted, 3);
    let payload = transaction
        .query_one(
            "SELECT convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_payloads AS payload
              WHERE payload.owner_user_id = $1::text::uuid
                AND payload.project_id = $2::text::uuid
                AND payload.payload_id = $3::text::uuid",
            &[&USER, &PROJECT, &PAYLOAD],
        )
        .await
        .unwrap()
        .get::<_, String>(0);
    assert_eq!(payload, stored);
    assert_eq!(
        parse_versioned_payload(&payload).expect("versioned payload"),
        blocks
    );
    let members: Vec<OrderedRevisionMember> = transaction
        .query(
            "SELECT member.manuscript_block_id::text, member.block_order::text
               FROM storyos.manuscript_revision_members AS member
              WHERE member.owner_user_id = $1::text::uuid
                AND member.project_id = $2::text::uuid
                AND member.manuscript_object_id = $3::text::uuid
                AND member.revision_id = $4::text::uuid
              ORDER BY member.block_order",
            &[&USER, &PROJECT, &CHAPTER, &REVISION],
        )
        .await
        .unwrap()
        .into_iter()
        .map(|row| OrderedRevisionMember {
            manuscript_block_id: row.get(0),
            block_order: row.get(1),
        })
        .collect();
    assert_eq!(
        members,
        vec![
            OrderedRevisionMember {
                manuscript_block_id: EXISTING_BLOCK.to_owned(),
                block_order: "1".to_owned(),
            },
            OrderedRevisionMember {
                manuscript_block_id: SECOND_BLOCK.to_owned(),
                block_order: "2".to_owned(),
            },
            OrderedRevisionMember {
                manuscript_block_id: THIRD_BLOCK.to_owned(),
                block_order: "3".to_owned(),
            },
        ]
    );
    transaction.rollback().await.unwrap();
}

/// Stored payloads of before ADR 0126: each reads with no first line and writes back to the same
/// bytes, so the digest of each stays.
#[test]
fn a_stored_payload_with_no_first_line_keeps_its_bytes_and_its_digest() {
    let two_paragraphs = format!(
        r#"{{"blocks":[{{"block_kind":"paragraph","manuscript_block_id":"{EXISTING_BLOCK}","text":"雨落在窗沿。"}},{{"block_kind":"paragraph","manuscript_block_id":"{SECOND_BLOCK}","text":""}}],"coordinate_version":1,"format":"storyos.manuscript-payload.v1","schema_version":1}}"#
    );
    let heading_and_paragraph = format!(
        r#"{{"blocks":[{{"block_kind":"heading","manuscript_block_id":"{EXISTING_BLOCK}","text":"第一章 \"雨\""}},{{"block_kind":"paragraph","manuscript_block_id":"{SECOND_BLOCK}","text":"A😀B"}}],"coordinate_version":1,"format":"storyos.manuscript-payload.v1","schema_version":1}}"#
    );
    let rows = [
        (two_paragraphs.as_str(), vec![EXISTING_BLOCK, SECOND_BLOCK]),
        (
            heading_and_paragraph.as_str(),
            vec![EXISTING_BLOCK, SECOND_BLOCK],
        ),
        ("他推开门。", vec![EXISTING_BLOCK]),
    ];
    for (stored, ids) in rows {
        let ids = ids.into_iter().map(str::to_owned).collect::<Vec<_>>();
        let blocks = blocks_from_stored_payload(stored, &ids);
        assert_eq!(blocks.len(), ids.len(), "{stored}");
        assert!(
            blocks.iter().all(|block| block.first_line.is_none()),
            "{stored}"
        );
        let written = persist_canonical_bytes(&blocks);
        assert_eq!(written, stored);
    }
}

#[test]
fn a_first_line_reads_back_and_a_lone_paragraph_with_one_takes_the_versioned_form() {
    let lone = [ManuscriptBlock {
        first_line: Some(FirstLine::Flush),
        ..paragraph(EXISTING_BLOCK, "他推开门。")
    }];
    let stored = persist_canonical_bytes(&lone);
    assert!(stored.contains(r#""first_line":"flush""#), "{stored}");
    assert_eq!(
        blocks_from_stored_payload(&stored, &[EXISTING_BLOCK.to_owned()]),
        lone
    );
    let mixed = [
        ManuscriptBlock {
            first_line: Some(FirstLine::Indented),
            ..paragraph(EXISTING_BLOCK, "a")
        },
        paragraph(SECOND_BLOCK, "b"),
    ];
    assert_eq!(
        parse_versioned_payload(&persist_canonical_bytes(&mixed)).expect("versioned payload"),
        mixed
    );
}

/// The reader takes each text as a payload that it took before ADR 0126. A first line that is
/// null, unknown, or on a small heading reads as no value, so the text stays a versioned payload
/// and does not become the raw text of one paragraph.
#[test]
fn a_first_line_that_is_not_a_known_value_on_a_paragraph_reads_as_no_value() {
    let payload = |block_kind: &str, first_line: &str| {
        format!(
            r#"{{"blocks":[{{"block_kind":"{block_kind}","first_line":{first_line},"manuscript_block_id":"{EXISTING_BLOCK}","text":"a"}}],"coordinate_version":1,"format":"storyos.manuscript-payload.v1","schema_version":1}}"#
        )
    };
    for (block_kind, first_line) in [
        ("paragraph", "null"),
        ("paragraph", r#""hanging""#),
        ("paragraph", "1"),
        ("heading", r#""flush""#),
    ] {
        let stored = payload(block_kind, first_line);
        let blocks = blocks_from_stored_payload(&stored, &[EXISTING_BLOCK.to_owned()]);
        assert_eq!(
            blocks,
            vec![ManuscriptBlock {
                block_kind: if block_kind == "heading" {
                    ManuscriptBlockKind::Heading
                } else {
                    ManuscriptBlockKind::Paragraph
                },
                ..paragraph(EXISTING_BLOCK, "a")
            }],
            "{stored}"
        );
    }
}
