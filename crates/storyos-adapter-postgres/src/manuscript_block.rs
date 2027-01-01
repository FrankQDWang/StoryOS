use crate::command_sequence::one_row;
use crate::statement_cache::{Client, GenericClient};
use storyos_application::ProjectCommandError;
use storyos_core::{ManuscriptBlock, chapter_display_body, upgrade_legacy_manuscript};
use tokio_postgres::types::ToSql;
use uuid::Uuid;

/// The stored text of a Chapter (`stored_chapter_payload` of the Core, ADR 0136).
#[cfg(test)]
pub(crate) use storyos_core::stored_chapter_payload as persist_canonical_bytes;
pub(crate) use storyos_core::{first_line_from_text, first_line_text, parse_versioned_payload};

pub(crate) fn display_body_from_stored(stored: &str, blocks: &[ManuscriptBlock]) -> String {
    if blocks.is_empty() {
        stored.to_owned()
    } else {
        chapter_display_body(blocks)
    }
}

pub(crate) async fn insert_paragraph_block(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    manuscript_block_id: &str,
) -> Result<(), tokio_postgres::Error> {
    insert_paragraph(
        client,
        owner_user_id,
        project_id,
        chapter_id,
        manuscript_block_id,
    )
    .await?;
    insert_only_member(
        client,
        owner_user_id,
        project_id,
        chapter_id,
        revision_id,
        manuscript_block_id,
    )
    .await?;
    Ok(())
}

/// Inserts one empty paragraph of a Chapter, which no Revision has yet.
pub(crate) async fn insert_paragraph(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    manuscript_block_id: &str,
) -> Result<u64, tokio_postgres::Error> {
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
        .await
}

/// Makes the Block `manuscript_block_id` the only member of a Revision with no members.
pub(crate) async fn insert_only_member(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    manuscript_block_id: &str,
) -> Result<u64, tokio_postgres::Error> {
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
        .await
}

pub(crate) async fn load_revision_blocks(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
    body: &str,
) -> Result<Vec<ManuscriptBlock>, tokio_postgres::Error> {
    let ids = load_revision_member_ids(client, owner_user_id, project_id, chapter_id, revision_id)
        .await?;
    Ok(blocks_from_stored_payload(body, &ids))
}

/// The Blocks of a stored Revision of the Chapter, or `None` when the Chapter does not have it. A
/// Revision does not change after it is written.
pub(crate) async fn stored_revision_blocks(
    client: &impl GenericClient,
    scope: &storyos_application::ProjectScope,
    chapter_id: &str,
    revision_id: &str,
) -> Result<Option<Vec<ManuscriptBlock>>, tokio_postgres::Error> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let row = client
        .query_opt(
            "SELECT convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_revisions AS revision
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE revision.owner_user_id = $1::text::uuid AND revision.project_id = $2::text::uuid
                AND revision.manuscript_object_id = $3::text::uuid
                AND revision.revision_id = $4::text::uuid",
            &[&owner, &project, &chapter_id, &revision_id],
        )
        .await?;
    let Some(row) = row else { return Ok(None) };
    let body: &str = row.get(/*idx*/ 0);
    load_revision_blocks(client, owner, project, chapter_id, revision_id, body)
        .await
        .map(Some)
}

/// The identities of the Blocks of `revision_id`, in order.
pub(crate) async fn load_revision_member_ids(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
) -> Result<Vec<String>, tokio_postgres::Error> {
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
    Ok(rows.iter().map(|row| row.get::<_, String>(0)).collect())
}

/// The identities of `blocks` as the database gives them back. `None` when one has a spelling that
/// only the database reads.
pub(crate) fn stored_block_ids(blocks: &[ManuscriptBlock]) -> Option<Vec<String>> {
    let stored = |id| Uuid::parse_str(id).ok().map(|id| id.to_string());
    blocks
        .iter()
        .map(|block| stored(&block.manuscript_block_id))
        .collect()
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

/// Copies the members of one Revision to another. An earlier Revision with no members gives 0.
pub(crate) async fn copy_revision_members(
    client: &impl GenericClient,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    from_revision_id: &str,
    to_revision_id: &str,
) -> Result<u64, tokio_postgres::Error> {
    client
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
            .await
}

/// Gives an earlier Revision with no members its one Block, in one group.
pub(crate) async fn give_one_block(
    client: &Client,
    owner_user_id: &str,
    project_id: &str,
    chapter_id: &str,
    revision_id: &str,
) -> Result<(), ProjectCommandError> {
    let block_id = Uuid::now_v7().to_string();
    let (block, member) = tokio::join!(
        biased;
        insert_paragraph(client, owner_user_id, project_id, chapter_id, &block_id),
        insert_only_member(client, owner_user_id, project_id, chapter_id, revision_id, &block_id),
    );
    one_row(block, "the Block of the earlier Revision has no row")?;
    one_row(member, "the member of the earlier Revision has no row")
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

/// The `Client` sends the two inserts in the order of the calls. A `Transaction` does not.
pub(crate) async fn persist_revision_members_from_blocks(
    client: &Client,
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
    let identities: [&(dyn ToSql + Sync); 4] =
        [&owner_user_id, &project_id, &block_ids, &chapter_id];
    let members: [&(dyn ToSql + Sync); 5] = [
        &owner_user_id,
        &project_id,
        &chapter_id,
        &revision_id,
        &block_ids,
    ];
    // One identity insert and one membership insert, not two inserts per Block. They go together,
    // and the first error in their order is the error of the one that failed.
    let (identities, members) = tokio::join!(
        biased;
        execute_membership_sql(
            client,
            "INSERT INTO storyos.manuscript_blocks
               (owner_user_id, project_id, manuscript_block_id, manuscript_object_id, block_kind)
             SELECT $1::text::uuid, $2::text::uuid, block_id::uuid, $4::text::uuid, 'paragraph'
               FROM unnest($3::text[]) AS block_id
             ON CONFLICT (owner_user_id, project_id, manuscript_block_id) DO NOTHING",
            &identities,
        ),
        execute_membership_sql(
            client,
            "INSERT INTO storyos.manuscript_revision_members
               (owner_user_id, project_id, manuscript_object_id, revision_id, manuscript_block_id,
                block_order)
             SELECT $1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                    block_id::uuid, block_order
               FROM unnest($5::text[]) WITH ORDINALITY AS members(block_id, block_order)",
            &members,
        ),
    );
    identities?;
    members
}

#[cfg(test)]
#[path = "manuscript_block_tests.rs"]
mod persist_encoding_tests;
