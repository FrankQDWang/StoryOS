//! The Chapters of the Project with the character count of each one: the live ones for the context of
//! a Run, with the text of only the Chapters that the Run names, and the removed ones.

use std::collections::BTreeMap;

use storyos_application::{CreateAgentRunError, ProjectReadError, ProjectScope};
use storyos_core::{
    ChapterListEntry, ChapterTitle, HumanChapterReference, ManuscriptBlock, PassageContextTarget,
    SelectionReference, count_stored_texts,
};

use crate::create_agent_run::agent_run_database_error;
use crate::manuscript_block::{blocks_from_stored_payload, load_or_upgrade_blocks};
use crate::manuscript_search::{CHAPTER_BLOCKS_SELECT_FROM_WHERE, LIVE_CHAPTERS};
use crate::open_candidates::{self, ReservedBlocks};
use crate::statement_cache::{Client, GenericClient};

pub(crate) struct ListedChapter {
    pub(crate) entry: ChapterListEntry,
    pub(crate) head_revision_id: String,
    /// The Blocks of the head of a Chapter that the reader names. Empty for each other Chapter,
    /// and for a head in the old form with no member row.
    pub(crate) blocks: Vec<ManuscriptBlock>,
    /// The stored text of a head in the old form that `WorkingChapters::upgrade` gives its Block.
    old_form: Option<String>,
    /// The character count of a text in the old form, which the `length` of the entry does not have.
    pub(crate) old_form_length: u64,
}

/// The Chapters and the reserved Blocks of the Project, for the working text of a RunStep.
pub(crate) struct WorkingChapters {
    pub(crate) chapters: Vec<ListedChapter>,
    pub(crate) reserved: ReservedBlocks,
}

impl WorkingChapters {
    /// Reads the Chapters in one group, with the text of each Chapter that the message names.
    pub(crate) async fn read(
        client: &Client,
        scope: &ProjectScope,
        chapter_id: &str,
        author_message: &str,
        passages: Option<&[PassageContextTarget]>,
        references: Option<&[SelectionReference]>,
    ) -> Result<Self, CreateAgentRunError> {
        let targets = passages.unwrap_or_default().iter();
        let mut named = vec![chapter_id];
        named.extend(targets.map(|target| target.chapter_id.as_str()));
        let upgraded = named.clone();
        let selected = references.unwrap_or_default().iter();
        named.extend(selected.map(SelectionReference::chapter_id));
        // Only the list gives the Chapter of a title or of a number in an ordinary message.
        let ordinary = storyos_core::parse_ordinary_passage_request(author_message);
        let by_name = passages.is_none()
            && references.is_none()
            && ordinary.is_some_and(|request| {
                (request.iter().flatten())
                    .any(|passage| passage.chapter != HumanChapterReference::Current)
            });
        let texts_of = (!by_name).then_some(&named[..]);
        let (chapters, reserved) = tokio::join!(
            biased;
            read_listed_chapters(client, scope, texts_of),
            open_candidates::read(client, scope, texts_of),
        );
        let mut chapters =
            chapters.map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
        let mut reserved = reserved.map_err(agent_run_database_error)?;
        for chapter in &mut chapters {
            let upgraded = upgraded.contains(&chapter.entry.chapter_id.as_str());
            chapter.old_form = chapter.old_form.take().filter(|_| upgraded);
        }
        // A candidate whose Block left its Chapter has no place.
        reserved.candidates.retain(|candidate| {
            chapters.iter().any(|chapter| {
                chapter.entry.chapter_id == candidate.chapter_id
                    && (chapter.blocks.iter())
                        .any(|block| block.manuscript_block_id == candidate.manuscript_block_id)
            })
        });
        Ok(Self { chapters, reserved })
    }

    /// The Blocks of the Chapter that a call can change, in order: each one that no Proposal
    /// holds, and each one with an open suggestion.
    pub(crate) fn open_blocks<'a>(
        &'a self,
        blocks: impl IntoIterator<Item = &'a String>,
    ) -> impl Iterator<Item = &'a String> {
        (blocks.into_iter()).filter(|block_id| !self.reserved.held.contains(*block_id))
    }

    /// Writes the one Block of each `old_form`. A command calls it after its reads and refusals.
    pub(crate) async fn upgrade(
        &mut self,
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<(), CreateAgentRunError> {
        let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
        for chapter in &mut self.chapters {
            let (id, revision) = (&chapter.entry.chapter_id, &chapter.head_revision_id);
            if let Some(stored) = chapter.old_form.take() {
                chapter.blocks =
                    load_or_upgrade_blocks(client, owner, project, id, revision, &stored)
                        .await
                        .map_err(agent_run_database_error)?;
                chapter.entry.length = character_count(&chapter.blocks);
                chapter.old_form_length = 0;
            }
        }
        Ok(())
    }

    pub(crate) fn chapter(&self, chapter_id: &str) -> Option<&ListedChapter> {
        (self.chapters.iter()).find(|chapter| chapter.entry.chapter_id == chapter_id)
    }
}

/// Reads each live Chapter in manuscript order, with the text of each Chapter of `texts_of`, or of
/// every Chapter with `None`.
pub(crate) async fn read_listed_chapters(
    client: &impl GenericClient,
    scope: &ProjectScope,
    texts_of: Option<&[&str]>,
) -> Result<Vec<ListedChapter>, ProjectReadError> {
    let mut chapters = read_chapters(client, scope, LIVE_CHAPTERS, texts_of).await?;
    let titles = storyos_core::chapter_titles(chapters.iter().map(|chapter| &*chapter.entry.title));
    for (chapter, title) in chapters.iter_mut().zip(titles) {
        chapter.entry.address = title.address;
        chapter.entry.title = title.shown;
    }
    Ok(chapters)
}

/// Reads the id, the address, and the shown title of each live Chapter in manuscript order, with no text.
pub(crate) async fn live_chapter_titles(
    client: &impl GenericClient,
    scope: &ProjectScope,
) -> Result<Vec<(String, ChapterTitle)>, ProjectReadError> {
    let rows = client
        .query(
            &format!(
                "SELECT chapter.manuscript_object_id::text, chapter.title
                   FROM storyos.manuscript_objects AS chapter
                   JOIN storyos.manuscript_objects AS volume
                     ON (volume.owner_user_id, volume.project_id, volume.manuscript_object_id) =
                        (chapter.owner_user_id, chapter.project_id, chapter.parent_volume_id)
                  WHERE chapter.owner_user_id = $1::text::uuid
                    AND chapter.project_id = $2::text::uuid
                    AND chapter.object_kind = 'chapter' AND volume.object_kind = 'volume'
                    {LIVE_CHAPTERS}
                  ORDER BY volume.tree_order, chapter.tree_order"
            ),
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(crate::read_error)?;
    let titles = storyos_core::chapter_titles(rows.iter().map(|row| row.get(/*idx*/ 1)));
    Ok((rows.iter().map(|row| row.get(/*idx*/ 0)).zip(titles)).collect())
}

/// Reads the id and the character count of each removed Chapter. It has no place in the book, and so no address.
pub(crate) async fn read_removed_chapters(
    client: &impl GenericClient,
    scope: &ProjectScope,
) -> Result<BTreeMap<String, u64>, ProjectReadError> {
    let removed = "AND EXISTS (
                  SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                   WHERE removal.owner_user_id = chapter.owner_user_id
                     AND removal.project_id = chapter.project_id
                     AND removal.chapter_id = chapter.manuscript_object_id
                )";
    let chapters = read_chapters(client, scope, removed, Some(&[])).await?;
    Ok((chapters.into_iter())
        .map(|chapter| (chapter.entry.chapter_id, chapter.entry.length))
        .collect())
}

/// Reads each Chapter of `condition`, with the stored title and the address 0. Only the whole list of the live
/// Chapters gives the address and the shown title, so `read_listed_chapters` sets them.
///
/// The database counts the characters of the two forms that the store writes: a versioned payload
/// whose Blocks are the members of the Revision, and the raw text of one Block. The count is the
/// count of `count_stored_texts`. For each other form the statement gives the text, and the reader
/// counts it. Each `OFFSET 0` makes the database decode and parse a text one time and not three.
async fn read_chapters(
    client: &impl GenericClient,
    scope: &ProjectScope,
    condition: &str,
    texts_of: Option<&[&str]>,
) -> Result<Vec<ListedChapter>, ProjectReadError> {
    #[cfg(test)]
    crate::manuscript_block::revision_member_read_sql_statement_count::increment();
    let sql = format!(
        "SELECT live.volume_id, live.chapter_id, live.volume_title, live.title, live.revision_id,
                counted.characters,
                CASE WHEN named.text OR counted.characters IS NULL THEN live.stored END,
                CASE WHEN named.text OR counted.characters IS NULL THEN live.member_ids END,
                CASE WHEN counted.old_form THEN char_length(live.stored)::bigint ELSE 0 END
           FROM ({CHAPTER_BLOCKS_SELECT_FROM_WHERE} {condition} OFFSET 0
                ) AS live(volume_id, chapter_id, stored, member_ids, volume_title, title,
                          revision_id, volume_order, chapter_order)
          CROSS JOIN LATERAL (
            SELECT $3::text[] IS NULL OR live.chapter_id = ANY($3::text[]) AS text) AS named
          CROSS JOIN LATERAL (
            SELECT CASE
              WHEN ltrim(live.stored, E' \\t\\n\\r') NOT LIKE '{{%'
              THEN CASE cardinality(live.member_ids) WHEN 1 THEN char_length(live.stored)
                   ELSE 0 END
              ELSE (
                SELECT sum(char_length(block.value->>'text'))
                  FROM (SELECT CASE WHEN pg_input_is_valid(live.stored, 'jsonb')
                                    THEN live.stored::jsonb END AS payload OFFSET 0) AS parsed
                 CROSS JOIN LATERAL jsonb_array_elements(
                   CASE WHEN parsed.payload @> $4::text::jsonb
                         AND jsonb_typeof(parsed.payload->'blocks') = 'array'
                        THEN parsed.payload->'blocks' END) WITH ORDINALITY AS block(value, place)
                HAVING array_agg(block.value->>'manuscript_block_id' ORDER BY block.place)
                       = live.member_ids)
              END::bigint AS characters,
              ltrim(live.stored, E' \\t\\n\\r') NOT LIKE '{{%'
                AND cardinality(live.member_ids) <> 1 AS old_form OFFSET 0) AS counted
          ORDER BY live.volume_order, live.chapter_order"
    );
    let format = serde_json::json!({
        "format": storyos_core::VERSIONED_PAYLOAD_FORMAT,
        "schema_version": storyos_core::MANUSCRIPT_SCHEMA_VERSION,
        "coordinate_version": storyos_core::COORDINATE_VERSION,
    });
    let rows = client
        .query(
            &sql,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &texts_of,
                &format.to_string(),
            ],
        )
        .await
        .map_err(crate::read_error)?;
    let mut last_volume = None;
    let mut volume_order = 0_u64;
    rows.iter()
        .map(|row| {
            let volume_id: &str = row.get(/*idx*/ 0);
            if last_volume != Some(volume_id) {
                volume_order += 1;
                last_volume = Some(volume_id);
            }
            let stored: Option<String> = row.get(/*idx*/ 6);
            let blocks = stored
                .as_deref()
                .zip(row.get::<_, Option<Vec<String>>>(/*idx*/ 7))
                .map(|(stored, ids)| blocks_from_stored_payload(stored, &ids))
                .unwrap_or_default();
            let length = (row.get::<_, Option<i64>>(/*idx*/ 5))
                .map_or_else(|| character_count(&blocks), i64::unsigned_abs);
            Ok(ListedChapter {
                entry: ChapterListEntry {
                    volume_order,
                    volume_title: row.get(/*idx*/ 2),
                    chapter_id: row.get(/*idx*/ 1),
                    address: 0,
                    title: row.get(/*idx*/ 3),
                    length,
                },
                head_revision_id: row.get(/*idx*/ 4),
                old_form: stored.filter(|_| blocks.is_empty()),
                old_form_length: row.get::<_, i64>(/*idx*/ 8).unsigned_abs(),
                blocks,
            })
        })
        .collect()
}

fn character_count(blocks: &[ManuscriptBlock]) -> u64 {
    count_stored_texts(blocks.iter().map(|block| block.text.as_str())).character_count
}

#[cfg(test)]
#[path = "listed_chapters_tests.rs"]
mod tests;
