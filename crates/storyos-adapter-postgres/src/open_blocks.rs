//! The Blocks that a `propose_edit` call can change (ADR 0117): the targets of the request, and
//! each Block of the last Chapter Revision that the Run got of each Chapter. The Run got a Chapter
//! Revision from the Working text of a request or from the result of a manuscript Host Tool.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{
    DeclaredLocation, GotChapter, GotChapterBlocks, GotChapters, OpenCandidate, ShownChapter,
};

use crate::agent_run_work::complete_unavailable;

/// Keeps on the Model Attempt of the call `tool_call_id` the Chapters that its result `shown`
/// shows, with their revisions. The record is a fact of the call, and it does not depend on the
/// form of the result text that the model reads.
pub(crate) async fn record_shown(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    tool_call_id: &str,
    shown: &[ShownChapter],
) -> Result<(), CompleteAgentRunError> {
    if shown.is_empty() {
        return Ok(());
    }
    let shown = serde_json::to_string(shown).map_err(complete_unavailable)?;
    client
        .execute(
            "UPDATE storyos.model_attempts AS attempt
                SET payload = jsonb_set(attempt.payload, '{shown_chapters}',
                      COALESCE(attempt.payload -> 'shown_chapters', '{}'::jsonb)
                        || jsonb_build_object($3::text, $4::text::jsonb))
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
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}

/// What a `propose_edit` call can change.
pub(crate) struct OpenSet {
    pub(crate) locations: Vec<DeclaredLocation>,
    /// The open suggestions, with the text of each one that the Run read last.
    pub(crate) candidates: Vec<OpenCandidate>,
}

/// The open set of a `propose_edit` call of the active decision for the request targets
/// `request` (`storyos_core::open_set`, ADR 0117).
pub(crate) async fn open_set(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    request: Vec<DeclaredLocation>,
) -> Result<OpenSet, CompleteAgentRunError> {
    let record = crate::admitted_proposal_target::active_record(client, claim).await?;
    // The first item for a Block is the last read of it.
    let mut candidates: Vec<OpenCandidate> = Vec::new();
    let got = storyos_core::last_got_chapters(got_facts(client, claim).await?);
    candidates.extend(got.values().flat_map(|got| got.open_candidates.clone()));
    candidates.extend(
        record
            .and_then(|it| it.operation_requirement.open_candidates)
            .into_iter()
            .flatten(),
    );
    if got.is_empty() {
        return Ok(OpenSet {
            locations: request,
            candidates,
        });
    }
    let (chapters, revisions): (Vec<&str>, Vec<&str>) = got
        .iter()
        .map(|(chapter, got)| (chapter.as_str(), got.revision_id.as_str()))
        .unzip();
    let rows = client
        .query(
            "SELECT member.manuscript_object_id::text, member.revision_id::text,
                    array_agg(member.manuscript_block_id::text ORDER BY member.block_order)
               FROM storyos.manuscript_revision_members AS member
              WHERE member.owner_user_id = $1::text::uuid AND member.project_id = $2::text::uuid
                AND (member.manuscript_object_id, member.revision_id) IN (
                      SELECT got.chapter_id::uuid, got.revision_id::uuid
                        FROM unnest($3::text[], $4::text[]) AS got(chapter_id, revision_id))
              GROUP BY member.manuscript_object_id, member.revision_id
              ORDER BY member.manuscript_object_id",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &chapters,
                &revisions,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let blocks: Vec<GotChapterBlocks> = (rows.iter())
        .map(|row| {
            let chapter_id: String = row.get(/*idx*/ 0);
            let GotChapter {
                open_candidates, ..
            } = got.get(&chapter_id).cloned().unwrap_or_default();
            GotChapterBlocks {
                chapter_id,
                revision_id: row.get(/*idx*/ 1),
                block_ids: row.get(/*idx*/ 2),
                open_candidates,
            }
        })
        .collect();
    Ok(OpenSet {
        locations: storyos_core::open_set(&request, &blocks),
        candidates,
    })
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
        facts.push(GotChapters::Request {
            decision_position: position(row.get(/*idx*/ 0))?,
            chapters: (storyos_core::decode_assembly_record(&payload))
                .map(|record| storyos_core::request_chapters(&record))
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
