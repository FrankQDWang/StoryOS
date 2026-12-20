//! The Tool Uses of a Run, for the Run read (ADR 0119). This module reads the stored ToolCalls
//! of the Run, and the Core rule `tool_uses` decides the entries. It also reads the stored
//! `update_plan` calls, and the Core rule `run_plan` decides the plan (ADR 0103).

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{ResultPart, StoredManuscriptCall, TOOL_USE_REVISIONS, ToolCallState, ToolUse};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The Run and Conversation reads share one ordered list per Run. The Tool Use revisions
/// already include `load_skill`, which also supplies the Skill Uses.
pub(crate) async fn shown_calls(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<StoredCall>, CreateAgentRunError> {
    let revisions = [
        TOOL_USE_REVISIONS.as_slice(),
        &[storyos_core::UPDATE_PLAN_TOOL_SPEC.revision],
    ]
    .concat();
    stored_calls(client, scope, run_id, &revisions).await
}

pub(crate) fn tool_uses(stored: &[StoredCall]) -> Vec<ToolUse> {
    let calls: Vec<StoredManuscriptCall<'_>> = stored
        .iter()
        .filter(|call| TOOL_USE_REVISIONS.contains(&call.tool_spec_revision.as_str()))
        .map(|call| StoredManuscriptCall {
            tool_spec_revision: &call.tool_spec_revision,
            state: call.state,
            arguments: &call.arguments,
            result_text: call.result_text.as_deref(),
            memory_entry_id: call.memory_entry_id.as_deref(),
        })
        .collect();
    storyos_core::tool_uses(&calls)
}

/// The plan of the Run from its stored `update_plan` calls (ADR 0103).
pub(crate) fn plan(stored: &[StoredCall]) -> Option<Vec<storyos_core::PlanStep>> {
    let calls: Vec<storyos_core::StoredPlanCall<'_>> = stored
        .iter()
        .filter(|call| call.tool_spec_revision == storyos_core::UPDATE_PLAN_TOOL_SPEC.revision)
        .map(|call| storyos_core::StoredPlanCall {
            state: call.state,
            arguments: &call.arguments,
        })
        .collect();
    storyos_core::run_plan(&calls)
}

/// One stored ToolCall of a Run, for a read of the Tool uses of the Run.
pub(crate) struct StoredCall {
    /// The RunStep of the call and its position in the RunStep.
    pub(crate) decision_position: u64,
    pub(crate) call_position: u64,
    pub(crate) tool_spec_revision: String,
    pub(crate) state: ToolCallState,
    pub(crate) arguments: serde_json::Value,
    /// The part of the stored result that `storyos_core::result_part` names for the revision.
    pub(crate) result_text: Option<String>,
    /// The entry that a settled `read_memory_entry` call gave (ADR 0131).
    pub(crate) memory_entry_id: Option<String>,
}

/// The stored ToolCalls of the Run `run_id` with a ToolSpec revision in `revisions`, in the
/// order of their RunSteps and calls. Each result is only its part that the rules read.
pub(crate) async fn stored_calls(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    revisions: &[&str],
) -> Result<Vec<StoredCall>, CreateAgentRunError> {
    let part = |kind| -> Vec<&str> {
        (revisions.iter().copied())
            .filter(|revision| storyos_core::result_part(revision) == kind)
            .collect()
    };
    let rows = client
        .query(
            "SELECT call.tool_spec_revision, call.state, call.arguments::text,
                    CASE WHEN call.tool_spec_revision = ANY($5::text[]) THEN call.result_text
                         WHEN call.tool_spec_revision = ANY($6::text[])
                         THEN substring(call.result_text FROM '^[^\\n]*(?:\\n[^\\n]*)?') END,
                    call.decision_position::text AS run_step, call.call_position::text AS place,
                    read.memory_entry_id::text
               FROM storyos.tool_calls AS call
               LEFT JOIN storyos.memory_entry_reads AS read
                 ON (read.owner_user_id, read.project_id, read.tool_call_id) =
                    (call.owner_user_id, call.project_id, call.tool_call_id)
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.tool_spec_revision = ANY($4::text[])
              ORDER BY call.decision_position, call.call_position",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &revisions,
                &part(ResultPart::Whole),
                &part(ResultPart::Head),
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let mut stored = Vec::with_capacity(rows.len());
    for row in &rows {
        let state = ToolCallState::parse(row.get(/*idx*/ 1)).ok_or_else(|| {
            CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The ToolCall state is unknown",
            )))
        })?;
        stored.push(StoredCall {
            decision_position: (row.get::<_, &str>(/*idx*/ 4).parse())
                .map_err(agent_run_parse_error)?,
            call_position: (row.get::<_, &str>(/*idx*/ 5).parse())
                .map_err(agent_run_parse_error)?,
            tool_spec_revision: row.get(/*idx*/ 0),
            state,
            arguments: serde_json::from_str(row.get(/*idx*/ 2)).map_err(agent_run_parse_error)?,
            result_text: row.get(/*idx*/ 3),
            memory_entry_id: row.get(/*idx*/ 6),
        });
    }
    Ok(stored)
}

#[cfg(test)]
#[path = "agent_run_tool_uses_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_run_plan_tests.rs"]
mod plan_tests;
