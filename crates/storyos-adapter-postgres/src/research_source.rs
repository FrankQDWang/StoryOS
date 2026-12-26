//! The Source Snapshots and Source Gaps of research ToolCalls (S5-06). The settlement of a
//! ToolCall writes them in its own transaction, so a crash leaves no half-captured result. The
//! store has no update or delete path, and the runtime role has only SELECT and INSERT on both
//! tables. The revisions of one locator in a Project form one lineage. Each revision has its own
//! identity and capture time; no stored or computed rank can change after a read.

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, CreateAgentRunError, ProjectScope,
};
use storyos_contracts::{SourceGapInspect, SourceSnapshotInspect};
use storyos_core::{ResearchCapture, SourceGapReason, SourceKind};
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::agent_run_work::complete_unavailable;
use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// Writes the capture of one settled ToolCall of the claimed Run.
pub(crate) async fn capture(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    tool_call_id: &str,
    capture: &ResearchCapture,
) -> Result<(), CompleteAgentRunError> {
    let owner = claim.project_scope.owner_user_id.as_ref();
    let project = claim.project_scope.project_id.as_ref();
    let int = |value: usize| {
        i32::try_from(value).map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))
    };
    for (position, source) in capture.snapshots.iter().enumerate() {
        client
            .execute(
                "INSERT INTO storyos.source_snapshots
                   (owner_user_id, project_id, source_snapshot_id, run_id, tool_call_id,
                    entry_position, kind, locator, title, published, text, text_bytes,
                    result_offset, content_digest)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
                &[
                    &owner,
                    &project,
                    &Uuid::now_v7().to_string(),
                    &claim.run_id,
                    &tool_call_id,
                    &int(position)?,
                    &source.kind.as_str(),
                    &source.locator,
                    &source.title,
                    &source.published,
                    &source.text,
                    &int(source.text.len())?,
                    &int(source.span.offset)?,
                    &source.digest,
                ],
            )
            .await
            .map_err(complete_unavailable)?;
    }
    for (position, gap) in capture.gaps.iter().enumerate() {
        client
            .execute(
                "INSERT INTO storyos.source_gaps
                   (owner_user_id, project_id, source_gap_id, run_id, tool_call_id, gap_position,
                    locator, reason, result_offset, result_bytes)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid, $6, $7, $8, $9, $10)",
                &[
                    &owner,
                    &project,
                    &Uuid::now_v7().to_string(),
                    &claim.run_id,
                    &tool_call_id,
                    &int(position)?,
                    &gap.locator,
                    &gap.reason.as_str(),
                    &gap.span.map(|span| int(span.offset)).transpose()?,
                    &gap.span.map(|span| int(span.bytes)).transpose()?,
                ],
            )
            .await
            .map_err(complete_unavailable)?;
    }
    Ok(())
}

/// The Snapshot columns of the query responses. Each column is immutable, so a response never
/// changes when a later capture of the same locator commits.
pub(crate) const SNAPSHOT_COLUMNS: &str =
    "snapshot.source_snapshot_id::text, snapshot.tool_call_id::text,
    snapshot.kind, snapshot.locator, snapshot.title, snapshot.published,
    to_char(snapshot.captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
    snapshot.content_digest, snapshot.text_bytes::text, snapshot.result_offset::text";

pub(crate) fn snapshot(
    row: &tokio_postgres::Row,
) -> Result<SourceSnapshotInspect, CreateAgentRunError> {
    let damaged = || agent_run_parse_error(std::io::Error::other("The Source Snapshot is damaged"));
    Ok(SourceSnapshotInspect {
        source_snapshot_id: row.get(/*idx*/ 0),
        tool_call_id: row.get(/*idx*/ 1),
        kind: match SourceKind::parse(row.get(/*idx*/ 2)).ok_or_else(damaged)? {
            SourceKind::SearchResult => storyos_contracts::SourceSnapshotKind::SearchResult,
            SourceKind::Page => storyos_contracts::SourceSnapshotKind::Page,
        },
        locator: row.get(/*idx*/ 3),
        title: row.get(/*idx*/ 4),
        published: row.get(/*idx*/ 5),
        captured_at: row.get(/*idx*/ 6),
        content_digest: row.get(/*idx*/ 7),
        text_bytes: row.get(/*idx*/ 8),
        result_offset: row.get(/*idx*/ 9),
    })
}

/// The Gap columns of the query responses.
pub(crate) const GAP_COLUMNS: &str = "gap.source_gap_id::text, gap.tool_call_id::text,
    gap.locator, gap.reason,
    to_char(gap.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
    gap.result_offset::text, gap.result_bytes::text";

pub(crate) fn gap(row: &tokio_postgres::Row) -> Result<SourceGapInspect, CreateAgentRunError> {
    let reason = SourceGapReason::parse(row.get(/*idx*/ 3))
        .ok_or_else(|| agent_run_parse_error(std::io::Error::other("The Source Gap is damaged")))?;
    Ok(SourceGapInspect {
        source_gap_id: row.get(/*idx*/ 0),
        tool_call_id: row.get(/*idx*/ 1),
        locator: row.get(/*idx*/ 2),
        reason: match reason {
            SourceGapReason::Failed => storyos_contracts::SourceGapReason::Failed,
            SourceGapReason::Empty => storyos_contracts::SourceGapReason::Empty,
            SourceGapReason::Missing => storyos_contracts::SourceGapReason::Missing,
            SourceGapReason::Unattributed => storyos_contracts::SourceGapReason::Unattributed,
        },
        recorded_at: row.get(/*idx*/ 4),
        result_offset: row.get(/*idx*/ 5),
        result_bytes: row.get(/*idx*/ 6),
    })
}

impl PostgresProjectReader {
    /// Runs `body` in one read-only transaction under the exact Project Scope.
    pub(crate) async fn in_read_transaction<T>(
        &self,
        scope: &ProjectScope,
        body: impl AsyncFnOnce(&crate::statement_cache::Client) -> Result<T, CreateAgentRunError>,
    ) -> Result<T, CreateAgentRunError> {
        let client = self
            .connect_challenge()
            .await
            .map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
        client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await
            .map_err(agent_run_database_error)?;
        crate::set_challenge_scope_on_client(&client, scope)
            .await
            .map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
        let result = body(&client).await;
        match &result {
            Ok(_) => client
                .batch_execute("COMMIT")
                .await
                .map_err(agent_run_database_error)?,
            Err(_) => {
                let _rollback = client.batch_execute("ROLLBACK").await;
            }
        }
        result
    }
}

#[cfg(test)]
#[path = "research_source_tests.rs"]
pub(crate) mod tests;
