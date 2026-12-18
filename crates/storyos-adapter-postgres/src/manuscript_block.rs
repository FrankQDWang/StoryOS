use crate::statement_cache::GenericClient;
use storyos_core::{
    FirstLine, ManuscriptBlock, ManuscriptBlockKind, chapter_display_body,
    upgrade_legacy_manuscript,
};
use uuid::Uuid;

const VERSIONED_PAYLOAD_FORMAT: &str = "storyos.manuscript-payload.v1";

/// The stored text of a Chapter. One paragraph keeps its raw text when the reader cannot take
/// that text as a versioned payload (`blocks_from_stored_payload`).
pub(crate) fn persist_canonical_bytes(blocks: &[ManuscriptBlock]) -> String {
    // A paragraph with a first line needs the versioned form: raw text has no place for it.
    let only_plain_paragraphs = blocks.iter().all(|block| {
        block.block_kind == ManuscriptBlockKind::Paragraph && block.first_line.is_none()
    });
    let text = blocks.first().map_or("", |block| block.text.as_str());
    if blocks.len() <= 1 && only_plain_paragraphs && parse_versioned_payload(text).is_none() {
        return text.to_owned();
    }
    serde_json::json!({
        "format": VERSIONED_PAYLOAD_FORMAT,
        "schema_version": 1,
        "coordinate_version": 1,
        "blocks": blocks.iter().map(|block| {
            let mut encoded = serde_json::json!({
                "manuscript_block_id": block.manuscript_block_id,
                "block_kind": match block.block_kind {
                    ManuscriptBlockKind::Paragraph => "paragraph",
                    ManuscriptBlockKind::Heading => "heading",
                },
                "text": block.text,
            });
            // A Block with no first line has no key, so a payload of before ADR 0126 keeps its bytes.
            if let Some(first_line) = block.first_line {
                encoded["first_line"] = serde_json::json!(first_line_text(first_line));
            }
            encoded
        }).collect::<Vec<_>>(),
    })
    .to_string()
}

/// The stored text of a first line, in a payload and in the default of a Project (ADR 0126).
pub(crate) fn first_line_text(first_line: FirstLine) -> &'static str {
    match first_line {
        FirstLine::Indented => "indented",
        FirstLine::Flush => "flush",
    }
}

pub(crate) fn first_line_from_text(text: &str) -> Option<FirstLine> {
    match text {
        "indented" => Some(FirstLine::Indented),
        "flush" => Some(FirstLine::Flush),
        _ => None,
    }
}

pub(crate) fn display_body_from_stored(stored: &str, blocks: &[ManuscriptBlock]) -> String {
    if blocks.is_empty() {
        stored.to_owned()
    } else {
        chapter_display_body(blocks)
    }
}

fn parse_versioned_payload(body: &str) -> Option<Vec<ManuscriptBlock>> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    if value.get("format")?.as_str()? != VERSIONED_PAYLOAD_FORMAT {
        return None;
    }
    if value.get("schema_version")?.as_u64()? != 1
        || value.get("coordinate_version")?.as_u64()? != 1
    {
        return None;
    }
    let encoded = value.get("blocks")?.as_array()?;
    let mut blocks = Vec::with_capacity(encoded.len());
    for block in encoded {
        let kind = match block.get("block_kind")?.as_str()? {
            "paragraph" => ManuscriptBlockKind::Paragraph,
            "heading" => ManuscriptBlockKind::Heading,
            _ => return None,
        };
        // The reader takes each text that it took before ADR 0126: a first line that is not a
        // known value on a paragraph reads as no value.
        let first_line = block
            .get("first_line")
            .and_then(serde_json::Value::as_str)
            .and_then(first_line_from_text)
            .filter(|_| kind == ManuscriptBlockKind::Paragraph);
        blocks.push(ManuscriptBlock {
            manuscript_block_id: block.get("manuscript_block_id")?.as_str()?.to_owned(),
            block_kind: kind,
            text: block.get("text")?.as_str()?.to_owned(),
            first_line,
        });
    }
    Some(blocks)
}

pub(crate) async fn insert_paragraph_block(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    manuscript_block_id: &str,
) -> Result<(), tokio_postgres::Error> {
    client
        .execute(
            "INSERT INTO storyos.manuscript_blocks
               (owner_user_id, project_id, manuscript_block_id, manuscript_object_id, block_kind)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, 'paragraph')",
            &[
                &owner_user_id,
                &project_id,
                &manuscript_block_id,
                &chapter_id,
            ],
        )
        .await?;
    client
        .execute(
            "INSERT INTO storyos.manuscript_revision_members
               (owner_user_id, project_id, manuscript_object_id, revision_id, manuscript_block_id,
                block_order)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, $5::text::uuid,
                     1)",
            &[
                &owner_user_id,
                &project_id,
                &chapter_id,
                &revision_id,
                &manuscript_block_id,
            ],
        )
        .await?;
    Ok(())
}

pub(crate) async fn load_revision_blocks(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    body: &str,
) -> Result<Vec<ManuscriptBlock>, tokio_postgres::Error> {
    #[cfg(test)]
    revision_member_read_sql_statement_count::increment();
    let rows = client
        .query(
            "SELECT block.manuscript_block_id::text
               FROM storyos.manuscript_revision_members AS member
               JOIN storyos.manuscript_blocks AS block
                 ON (block.owner_user_id, block.project_id, block.manuscript_block_id) =
                    (member.owner_user_id, member.project_id, member.manuscript_block_id)
              WHERE member.owner_user_id = $1::text::uuid
                AND member.project_id = $2::text::uuid
                AND member.manuscript_object_id = $3::text::uuid
                AND member.revision_id = $4::text::uuid
              ORDER BY member.block_order",
            &[&owner_user_id, &project_id, &chapter_id, &revision_id],
        )
        .await?;
    let ids: Vec<String> = rows.iter().map(|row| row.get::<_, String>(0)).collect();
    Ok(blocks_from_stored_payload(body, &ids))
}

pub(crate) fn blocks_from_stored_payload(body: &str, ids: &[String]) -> Vec<ManuscriptBlock> {
    if let Some(parsed) = parse_versioned_payload(body) {
        if parsed
            .iter()
            .map(|block| block.manuscript_block_id.as_str())
            .eq(ids.iter().map(String::as_str))
        {
            return parsed;
        }
        return Vec::new();
    }
    let Some(manuscript_block_id) = ids.first() else {
        return Vec::new();
    };
    if ids.len() != 1 {
        return Vec::new();
    }
    upgrade_legacy_manuscript(body, manuscript_block_id).blocks
}

pub(crate) async fn load_or_upgrade_blocks(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    body: &str,
) -> Result<Vec<ManuscriptBlock>, tokio_postgres::Error> {
    let blocks = load_revision_blocks(
        client,
        owner_user_id,
        project_id,
        chapter_id,
        revision_id,
        body,
    )
    .await?;
    if !blocks.is_empty() {
        return Ok(blocks);
    }
    let manuscript_block_id = Uuid::now_v7().to_string();
    insert_paragraph_block(
        client,
        owner_user_id,
        project_id,
        chapter_id,
        revision_id,
        &manuscript_block_id,
    )
    .await?;
    Ok(upgrade_legacy_manuscript(body, &manuscript_block_id).blocks)
}

pub(crate) async fn copy_or_upgrade_revision_members(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    from_revision_id: &str,
    to_revision_id: &str,
) -> Result<u64, tokio_postgres::Error> {
    for already_upgraded in [false, true] {
        let copied = client
            .execute(
                "INSERT INTO storyos.manuscript_revision_members
                   (owner_user_id, project_id, manuscript_object_id, revision_id, manuscript_block_id,
                    block_order)
                 SELECT owner_user_id, project_id, manuscript_object_id, $5::text::uuid,
                        manuscript_block_id, block_order
                   FROM storyos.manuscript_revision_members
                  WHERE owner_user_id = $1::text::uuid
                    AND project_id = $2::text::uuid
                    AND manuscript_object_id = $3::text::uuid
                    AND revision_id = $4::text::uuid",
                &[
                    &owner_user_id,
                    &project_id,
                    &chapter_id,
                    &from_revision_id,
                    &to_revision_id,
                ],
            )
            .await?;
        if copied > 0 {
            return Ok(copied);
        }
        if already_upgraded {
            return Ok(0);
        }
        let manuscript_block_id = Uuid::now_v7().to_string();
        insert_paragraph_block(
            client,
            owner_user_id,
            project_id,
            chapter_id,
            from_revision_id,
            &manuscript_block_id,
        )
        .await?;
    }
    Ok(0)
}

#[cfg(test)]
pub(crate) mod revision_member_read_sql_statement_count {
    use std::cell::Cell;

    thread_local! {
        static COUNT: Cell<u64> = const { Cell::new(0) };
    }

    pub fn reset() {
        COUNT.with(|count| count.set(0));
    }

    pub fn increment() {
        COUNT.with(|count| count.set(count.get() + 1));
    }

    pub fn take() -> u64 {
        COUNT.with(|count| count.replace(0))
    }
}

#[cfg(test)]
mod membership_sql_statement_count {
    use std::cell::Cell;

    thread_local! {
        static COUNT: Cell<u64> = const { Cell::new(0) };
    }

    pub fn reset() {
        COUNT.with(|count| count.set(0));
    }

    pub fn increment() {
        COUNT.with(|count| count.set(count.get() + 1));
    }

    pub fn take() -> u64 {
        COUNT.with(|count| count.replace(0))
    }
}

async fn execute_membership_sql(
    client: &impl GenericClient,
    sql: &str,
    params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
) -> Result<u64, tokio_postgres::Error> {
    #[cfg(test)]
    membership_sql_statement_count::increment();
    client.execute(sql, params).await
}

pub(crate) async fn persist_revision_members_from_blocks(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    blocks: &[ManuscriptBlock],
) -> Result<u64, tokio_postgres::Error> {
    if blocks.is_empty() {
        return Ok(0);
    }
    let block_ids: Vec<&str> = blocks
        .iter()
        .map(|block| block.manuscript_block_id.as_str())
        .collect();
    // One identity insert and one membership insert, not two inserts per Block.
    execute_membership_sql(
        client,
        "INSERT INTO storyos.manuscript_blocks
           (owner_user_id, project_id, manuscript_block_id, manuscript_object_id, block_kind)
         SELECT $1::text::uuid, $2::text::uuid, block_id::uuid, $4::text::uuid, 'paragraph'
           FROM unnest($3::text[]) AS block_id
         ON CONFLICT (owner_user_id, project_id, manuscript_block_id) DO NOTHING",
        &[&owner_user_id, &project_id, &block_ids, &chapter_id],
    )
    .await?;
    execute_membership_sql(
        client,
        "INSERT INTO storyos.manuscript_revision_members
           (owner_user_id, project_id, manuscript_object_id, revision_id, manuscript_block_id,
            block_order)
         SELECT $1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                block_id::uuid, block_order
           FROM unnest($5::text[]) WITH ORDINALITY AS members(block_id, block_order)",
        &[
            &owner_user_id,
            &project_id,
            &chapter_id,
            &revision_id,
            &block_ids,
        ],
    )
    .await
}

#[cfg(test)]
#[path = "manuscript_block_tests.rs"]
mod persist_encoding_tests;
