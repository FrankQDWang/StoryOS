//! The Blocks that a `propose_edit` call can change (ADR 0117): the targets of the request, and
//! each Block of the last Chapter Revision that the Run got of each Chapter. The Run got a Chapter
//! Revision from the Working text of a request or from the result of a manuscript Host Tool.

use std::collections::BTreeMap;

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{
    ContextSourceClass, DeclaredLocation, DeclaredTargetKind, ShownChapter, decode_assembly_record,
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

/// The open set of a `propose_edit` call of the active decision: the targets `request` of the
/// request, and then each Block of the last Chapter Revision that the Run got of each Chapter. A
/// Block of such a Chapter is a Chapter block with that revision as its base, and it replaces a
/// Chapter block target of the same Chapter. A pending candidate and a joinable block stay as the
/// request declares them (ADR 0062, ADR 0071).
pub(crate) async fn open_locations(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    request: Vec<DeclaredLocation>,
) -> Result<Vec<DeclaredLocation>, CompleteAgentRunError> {
    let got = got_revisions(client, claim).await?;
    if got.is_empty() {
        return Ok(request);
    }
    let (chapters, revisions): (Vec<&str>, Vec<&str>) = got
        .iter()
        .map(|(chapter, revision)| (chapter.as_str(), revision.as_str()))
        .unzip();
    let rows = client
        .query(
            "SELECT member.manuscript_object_id::text,
                    array_agg(member.manuscript_block_id::text ORDER BY member.block_order)
               FROM storyos.manuscript_revision_members AS member
              WHERE member.owner_user_id = $1::text::uuid AND member.project_id = $2::text::uuid
                AND (member.manuscript_object_id, member.revision_id) IN (
                      SELECT got.chapter_id::uuid, got.revision_id::uuid
                        FROM unnest($3::text[], $4::text[]) AS got(chapter_id, revision_id))
              GROUP BY member.manuscript_object_id",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &chapters,
                &revisions,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let blocks: BTreeMap<String, Vec<String>> = rows
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect();
    let mut open: Vec<DeclaredLocation> = (request.into_iter())
        .filter(|target| {
            target.kind != DeclaredTargetKind::ChapterBlock || !got.contains_key(&target.chapter_id)
        })
        .collect();
    for (chapter_id, revision_id) in &got {
        for block_id in blocks.get(chapter_id).into_iter().flatten() {
            let known = |target: &DeclaredLocation| {
                target.chapter_id == *chapter_id && target.block_id == *block_id
            };
            if !open.iter().any(known) {
                open.push(DeclaredLocation {
                    chapter_id: chapter_id.clone(),
                    block_id: block_id.clone(),
                    base_revision_id: revision_id.clone(),
                    kind: DeclaredTargetKind::ChapterBlock,
                });
            }
        }
    }
    Ok(open)
}

/// The last Chapter Revision that the Run got of each Chapter before the response of its active
/// decision. A request at the decision position `q` gives its Working text before the response
/// at `q`. A settled call of the response at `p` gives its result after that response, in call
/// order, and the next request reads the Chapters again after it.
async fn got_revisions(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<BTreeMap<String, String>, CompleteAgentRunError> {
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
    // The order key: the decision position, then a request before the results of its response,
    // then the call position.
    let mut got: BTreeMap<String, ((u64, u8, i32), String)> = BTreeMap::new();
    let mut add = |chapter_id: String, revision_id: String, key: (u64, u8, i32)| {
        let entry = got.entry(chapter_id).or_insert((key, revision_id.clone()));
        if key >= entry.0 {
            *entry = (key, revision_id);
        }
    };
    for row in &requests {
        let key = (position(row.get(/*idx*/ 0))?, 0, 0);
        let payload: serde_json::Value =
            serde_json::from_str(row.get(/*idx*/ 1)).map_err(complete_unavailable)?;
        for (chapter_id, revision_id) in request_revisions(&payload) {
            add(chapter_id, revision_id, key);
        }
    }
    for row in &results {
        let key = (position(row.get(/*idx*/ 0))?, 1, row.get(/*idx*/ 1));
        let shown: Vec<ShownChapter> =
            serde_json::from_str(row.get(/*idx*/ 2)).map_err(complete_unavailable)?;
        for chapter in shown {
            add(chapter.chapter_id, chapter.revision_id, key);
        }
    }
    Ok(got
        .into_iter()
        .map(|(chapter_id, (_, revision_id))| (chapter_id, revision_id))
        .collect())
}

/// Each Chapter whose revision the Working text of the request record `payload` gives, with that
/// revision. A Chapter of the record is in the Working text when its revision is the version of
/// a selected Working Target source.
fn request_revisions(payload: &serde_json::Value) -> Vec<(String, String)> {
    let Some(record) = decode_assembly_record(payload) else {
        return Vec::new();
    };
    let selected = |revision_id: &str| {
        record.selected.iter().any(|source| {
            source.source_class == ContextSourceClass::WorkingTarget
                && source.source_version == revision_id
        })
    };
    let requirement = &record.operation_requirement;
    let chapters: Vec<(String, String)> = match &requirement.passage_targets {
        Some(targets) => (targets.iter())
            .map(|target| {
                let revision_id = target.base_authoritative_revision_id.clone();
                (target.chapter_id.clone(), revision_id)
            })
            .collect(),
        None => requirement
            .chapter_id
            .clone()
            .zip(requirement.chapter_revision_id.clone())
            .into_iter()
            .collect(),
    };
    (chapters.into_iter())
        .filter(|(_, revision_id)| selected(revision_id))
        .collect()
}

#[cfg(test)]
#[path = "open_blocks_tests.rs"]
mod tests;
