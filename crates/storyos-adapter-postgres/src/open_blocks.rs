//! The Blocks that a `propose_edit` call can change (ADR 0117): the targets of the request, and
//! each Block of the last Chapter Revision that the Run got of each Chapter. The Run got a Chapter
//! Revision from the Working text of a request or from the result of a manuscript Host Tool.

use std::collections::{BTreeSet, HashMap};

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, CreateAgentRunError, ProjectScope,
};
use storyos_core::{
    CurrentPassageAssemblyRecord, DeclaredLocation, GotChapterBlocks, GotChapters, LastGot,
    NumberedHead, OpenCandidate, ShownChapter, ToolResultText,
};

use crate::agent_run_continued_reads::continued_reads;
use crate::agent_run_work::complete_unavailable;
use crate::create_agent_run::earlier_turns::TurnsBefore;
use crate::listed_chapters::WorkingChapters;

/// Keeps on the Model Attempt of the settled call `tool_call_id` of a manuscript Host Tool the
/// Chapters that its `result` shows, with their revisions, and the Blocks that it found and does not
/// show whole. The record is a fact of the call, and it does not depend on the form of the result text
/// that the model reads. A call with no record is from before the record.
pub(crate) async fn record_shown(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    tool_call_id: &str,
    result: &ToolResultText,
) -> Result<(), CompleteAgentRunError> {
    let shown = serde_json::to_string(&result.shown_chapters).map_err(complete_unavailable)?;
    let unshown = serde_json::to_string(&result.unshown_blocks).map_err(complete_unavailable)?;
    client
        .execute(
            "UPDATE storyos.model_attempts AS attempt
                SET payload = attempt.payload || jsonb_build_object(
                      'shown_chapters', COALESCE(attempt.payload -> 'shown_chapters', '{}'::jsonb)
                        || jsonb_build_object($3::text, $4::text::jsonb),
                      'unshown_blocks', COALESCE(attempt.payload -> 'unshown_blocks', '{}'::jsonb)
                        || jsonb_build_object($3::text, $5::text::jsonb))
               FROM storyos.tool_calls AS call
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.tool_call_id = $3::text::uuid
                AND (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                    (call.owner_user_id, call.project_id, call.model_attempt_id)",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &tool_call_id,
                &shown,
                &unshown,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}

/// What a `propose_edit` call can change.
pub(crate) struct OpenSet {
    pub(crate) locations: Vec<DeclaredLocation>,
    /// The open suggestions, with the text of each one that the Run got last.
    pub(crate) candidates: Vec<OpenCandidate>,
}

/// The open set of a `propose_edit` call of the active decision for the request targets
/// `request` (`storyos_core::open_set`, ADR 0117). Only the Run decides which Blocks are in it. The text of
/// a Block is the last one that the model read, also in an earlier Run whose response the Run continues
/// (ADR 0173).
pub(crate) async fn open_set(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    request: Vec<DeclaredLocation>,
) -> Result<OpenSet, CompleteAgentRunError> {
    let (mut shown, got) = reads(client, claim).await?;
    if got.revisions.is_empty() {
        return Ok(OpenSet {
            locations: request,
            candidates: got.open_candidates,
        });
    }
    shown.retain(|read| got.revisions.contains_key(&read.chapter_id));
    let blocks = last_texts(client, &claim.project_scope, &shown).await?;
    Ok(OpenSet {
        locations: storyos_core::open_set(&request, &blocks, &got),
        candidates: got.open_candidates,
    })
}

/// The text of each Block that the model read last, in the Run or in an earlier Run whose response the Run
/// continues (ADR 0173). It has each Block of each Chapter that the model got, by its identity.
pub(crate) async fn read_block_texts(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<HashMap<String, String>, CompleteAgentRunError> {
    let (shown, _) = reads(client, claim).await?;
    let chapters = last_texts(client, &claim.project_scope, &shown).await?;
    Ok((chapters.into_iter())
        .flat_map(|chapter| chapter.blocks)
        .collect())
}

/// The reads of the earlier Runs and of the Run, oldest first, and what the Run itself got last.
async fn reads(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<(Vec<ShownChapter>, LastGot), CompleteAgentRunError> {
    let (facts, earlier) = tokio::join!(
        got_facts(client, claim),
        continued_reads(
            client,
            &claim.project_scope,
            TurnsBefore::Run(&claim.run_id)
        ),
    );
    let got = storyos_core::last_got(facts?);
    let mut shown = earlier.map_err(complete_unavailable)?;
    shown.extend_from_slice(&got.shown);
    Ok((shown, got))
}

async fn last_texts(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    shown: &[ShownChapter],
) -> Result<Vec<GotChapterBlocks>, CompleteAgentRunError> {
    let revisions: BTreeSet<(&str, &str)> = (storyos_core::latest_reads(shown).iter())
        .map(|read| (read.chapter_id.as_str(), read.revision_id.as_str()))
        .collect();
    let texts = (revision_blocks(client, scope, &revisions).await).map_err(complete_unavailable)?;
    Ok(storyos_core::read_texts(shown, &texts))
}

/// The addresses of the Chapters with a read text that is not the text now
/// (`storyos_core::changed_chapters`): of the reads `own` of the Run, and of the reads `earlier` of the
/// earlier Runs and `own` together. The open Chapter and each Chapter of the Working text of `record` are
/// not in them. An unchanged manuscript costs no load. The own reads are the end of all reads, so one load
/// has each Revision that the two comparisons use.
pub(crate) async fn changed_chapters(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    record: &CurrentPassageAssemblyRecord,
    earlier: &[ShownChapter],
    own: &[ShownChapter],
) -> Result<[Vec<i64>; 2], CreateAgentRunError> {
    let sent = storyos_core::request_chapters(record);
    let open = record.operation_requirement.chapter_id.as_ref();
    let heads: Vec<NumberedHead> = (working.chapters.iter())
        .map(|chapter| NumberedHead {
            address: chapter.entry.address,
            chapter_id: chapter.entry.chapter_id.clone(),
            revision_id: chapter.head_revision_id.clone(),
        })
        .filter(|head| Some(&head.chapter_id) != open)
        .filter(|head| sent.iter().all(|sent| sent.chapter_id != head.chapter_id))
        .collect();
    let all = [earlier, own].concat();
    let compared = storyos_core::compared_revisions(&all, &heads);
    if compared.is_empty() {
        return Ok([Vec::new(), Vec::new()]);
    }
    let texts = (revision_blocks(client, scope, &compared).await)
        .map_err(crate::create_agent_run::agent_run_database_error)?;
    Ok([own, &all].map(|shown| storyos_core::changed_chapters(shown, &heads, &texts)))
}

/// The Blocks of each Chapter Revision of `revisions`, in the order of the Chapters. A Revision with
/// no member row is not in the result.
pub(crate) async fn revision_blocks(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    revisions: &BTreeSet<(&str, &str)>,
) -> Result<Vec<GotChapterBlocks>, tokio_postgres::Error> {
    let (chapters, revisions): (Vec<&str>, Vec<&str>) = revisions.iter().copied().unzip();
    let rows = client
        .query(
            "SELECT revision.manuscript_object_id::text, revision.revision_id::text,
                    membership.block_ids, convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_revisions AS revision
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              CROSS JOIN LATERAL (
                SELECT array_agg(member.manuscript_block_id::text
                                 ORDER BY member.block_order) AS block_ids
                  FROM storyos.manuscript_revision_members AS member
                 WHERE (member.owner_user_id, member.project_id, member.manuscript_object_id,
                        member.revision_id) =
                       (revision.owner_user_id, revision.project_id,
                        revision.manuscript_object_id, revision.revision_id)
              ) AS membership
              WHERE revision.owner_user_id = $1::text::uuid AND revision.project_id = $2::text::uuid
                AND (revision.manuscript_object_id, revision.revision_id) IN (
                      SELECT got.chapter_id::uuid, got.revision_id::uuid
                        FROM unnest($3::text[], $4::text[]) AS got(chapter_id, revision_id))
                AND membership.block_ids IS NOT NULL
              ORDER BY revision.manuscript_object_id",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapters,
                &revisions,
            ],
        )
        .await?;
    let blocks = rows.iter().map(|row| {
        let ids: Vec<String> = row.get(/*idx*/ 2);
        let stored: String = row.get(/*idx*/ 3);
        let blocks = crate::manuscript_block::blocks_from_stored_payload(&stored, &ids);
        GotChapterBlocks {
            chapter_id: row.get(/*idx*/ 0),
            revision_id: row.get(/*idx*/ 1),
            blocks: (blocks.into_iter())
                .map(|block| (block.manuscript_block_id, block.text))
                .collect(),
        }
    });
    Ok(blocks.collect())
}

/// The stored facts of the Run that gave the model Chapter text before the response of its active
/// decision: the Working text of each request, and the result of each settled call of an earlier
/// response that has a record of its shown Chapters.
async fn got_facts(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Vec<GotChapters>, CompleteAgentRunError> {
    let scope: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [
        &claim.project_scope.owner_user_id.as_ref(),
        &claim.project_scope.project_id.as_ref(),
        &claim.run_id.as_str(),
    ];
    let requests = client
        .query(
            "SELECT requirement.decision_position::text, requirement.payload::text
               FROM storyos.operation_requirements AS requirement
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id, run_id)
              WHERE requirement.owner_user_id = $1::text::uuid
                AND requirement.project_id = $2::text::uuid
                AND requirement.run_id = $3::text::uuid
                AND requirement.requirement_role = 'primary'
                AND requirement.decision_position <= run.active_decision_position",
            &scope,
        )
        .await
        .map_err(complete_unavailable)?;
    let results = client
        .query(
            "SELECT call.decision_position::text, call.call_position,
                    (attempt.payload -> 'shown_chapters' -> (call.tool_call_id::text))::text
               FROM storyos.tool_calls AS call
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id, run_id)
               JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                    (call.owner_user_id, call.project_id, call.model_attempt_id)
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.state = 'settled'
                AND call.decision_position < run.active_decision_position
                AND attempt.payload -> 'shown_chapters' ? (call.tool_call_id::text)",
            &scope,
        )
        .await
        .map_err(complete_unavailable)?;
    let position = |text: String| text.parse::<u64>().map_err(complete_unavailable);
    let mut facts = Vec::with_capacity(requests.len() + results.len());
    for row in &requests {
        let payload: serde_json::Value =
            serde_json::from_str(row.get(/*idx*/ 1)).map_err(complete_unavailable)?;
        let record = storyos_core::decode_assembly_record(&payload);
        facts.push(GotChapters::Request {
            decision_position: position(row.get(/*idx*/ 0))?,
            chapters: (record.as_ref())
                .map(storyos_core::request_chapters)
                .unwrap_or_default(),
            limited_blocks: (record.as_ref())
                .map(|record| record.operation_requirement.limited_blocks.clone())
                .unwrap_or_default(),
            open_candidates: record
                .and_then(|record| record.operation_requirement.open_candidates)
                .unwrap_or_default(),
        });
    }
    for row in &results {
        facts.push(GotChapters::ToolResult {
            decision_position: position(row.get(/*idx*/ 0))?,
            call_position: row.get(/*idx*/ 1),
            chapters: serde_json::from_str(row.get(/*idx*/ 2)).map_err(complete_unavailable)?,
        });
    }
    Ok(facts)
}

#[cfg(test)]
#[path = "open_blocks_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "changed_chapters_tests.rs"]
mod changed_chapters_tests;

#[cfg(test)]
#[path = "earlier_run_read_tests.rs"]
mod earlier_run_read_tests;
