//! The earlier author messages of the later request of one compaction (ADR 0093).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{
    CurrentPassageAssemblyRecord, EarlierAuthorMessage, EarlierAuthorMessageSource,
};

use super::{CompactionState, complete_unavailable, unavailable};

/// The messages of the author in each earlier turn on the path that ends at the claimed Run
/// (ADR 0137) that a later request sends, oldest first. The prior response chain has the turns
/// that it answered, and its first request has the turns before them, so these messages are the
/// messages that the summary covers.
pub(super) async fn load(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Vec<EarlierAuthorMessage>, CompleteAgentRunError> {
    let rows = client
        .query(
            concat!(
                "SELECT ",
                crate::create_agent_run::earlier_turns::ended_run_facts!("earlier"),
                ", earlier.run_id::text, message.message_id, message.text
               FROM storyos.agent_runs AS run
               JOIN ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                " AS path ON path.depth > 0
               JOIN storyos.agent_runs AS earlier
                 ON (earlier.owner_user_id, earlier.project_id, earlier.run_id) =
                    (run.owner_user_id, run.project_id, path.run_id)
              CROSS JOIN LATERAL (",
                crate::create_agent_run::earlier_turns::turn_author_messages!("earlier"),
                "
              ) AS message
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid
              ORDER BY path.depth DESC, message.position"
            ),
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let mut messages = Vec::new();
    for row in &rows {
        let sent = crate::create_agent_run::earlier_turns::sent_status(row);
        if sent.map_err(complete_unavailable)?.is_some() {
            messages.push(EarlierAuthorMessage {
                source: EarlierAuthorMessageSource {
                    run_id: row.get(/*idx*/ 3),
                    message_id: row.get(/*idx*/ 4),
                },
                text: row.get(/*idx*/ 5),
            });
        }
    }
    Ok(messages)
}

/// Records on the staged compaction each earlier author message that the later request `later`
/// sends.
pub(super) async fn record(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    staged: &CompactionState,
    later: &CurrentPassageAssemblyRecord,
) -> Result<(), CompleteAgentRunError> {
    let kept: Vec<&str> = later
        .operation_requirement
        .earlier_author_messages
        .iter()
        .flatten()
        .map(|source| source.message_id.as_str())
        .collect();
    let updated = client
        .execute(
            "UPDATE storyos.active_context_compactions
                SET kept_author_message_ids = $4::text::jsonb
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND compaction_id = $3::text::uuid AND install_state = 'staged'",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &staged.compaction_id,
                &serde_json::json!(kept).to_string(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    if updated != 1 {
        return Err(unavailable("The staged compaction is missing"));
    }
    Ok(())
}
