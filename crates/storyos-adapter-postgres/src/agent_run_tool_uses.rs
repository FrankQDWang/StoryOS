//! The Run and Conversation reads share one ordered list of ToolCalls per Run for
//! Tool Uses, Skill Uses, the plan, the Work Notes, and the research calls with an unknown
//! outcome (ADRs 0119, 0089, 0103, 0172, and 0086).

use storyos_application::{
    CallPlace, CreateAgentRunError, PlacedToolUse, PlacedWorkNote, ProjectScope,
};
use storyos_contracts::UnknownResearchCallInspect;
use storyos_core::{
    ResultPart, StoredManuscriptCall, TOOL_USE_REVISIONS, ToolAttemptSettlement, ToolCallClass,
    ToolCallState, tool_call_class,
};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The Tool Use revisions already include `load_skill`.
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

/// The Tool Use of each call of `stored` that gives one, with the place of the call.
pub(crate) fn tool_uses(stored: &[StoredCall]) -> Vec<PlacedToolUse> {
    (stored.iter())
        .filter_map(|call| {
            let manuscript_call = (call.manuscript_call())
                .filter(|call| TOOL_USE_REVISIONS.contains(&call.tool_spec_revision))?;
            Some(PlacedToolUse {
                place: CallPlace {
                    decision_position: call.decision_position,
                    call_position: call.call_position,
                },
                tool_call_id: call.tool_call_id.clone(),
                tool_use: storyos_core::tool_use(&manuscript_call)?,
            })
        })
        .collect()
}

/// The Work Note of each call of `stored` that has one, with the place of the call (ADR 0172).
pub(crate) fn work_notes(stored: &[StoredCall]) -> Vec<PlacedWorkNote> {
    (stored.iter())
        .filter_map(|call| {
            Some(PlacedWorkNote {
                place: CallPlace {
                    decision_position: call.decision_position,
                    call_position: call.call_position,
                },
                tool_call_id: call.tool_call_id.clone(),
                text: call.work_note.clone()?,
            })
        })
        .collect()
}

/// Each call of `stored` with an unknown outcome. Only a research call can have one (ADR 0086).
pub(crate) fn unknown_calls(
    stored: &[StoredCall],
) -> Result<Vec<UnknownResearchCallInspect>, CreateAgentRunError> {
    let settlement = |value: &Option<String>| {
        (value.as_deref())
            .map(|value| {
                ToolAttemptSettlement::parse(value).ok_or_else(|| {
                    agent_run_parse_error(std::io::Error::other(
                        "The ToolCall settlement is damaged",
                    ))
                })
            })
            .transpose()
    };
    (stored.iter())
        .filter(|call| call.state == ToolCallState::Unknown)
        .map(|call| {
            // Only a terminal answer after the fence makes the call partial.
            let class = tool_call_class(
                call.state,
                settlement(&call.settlement)?,
                settlement(&call.late_settlement)?,
            );
            // StoryOS dispatched the call, so it has a ToolSpec.
            let revision = (call.tool_spec_revision.as_deref())
                .ok_or_else(crate::agent_run_tool_call::damaged_call)?;
            Ok(UnknownResearchCallInspect {
                tool_call_id: call.tool_call_id.clone(),
                decision_id: call.decision_id.clone(),
                call: crate::agent_run_tool_call::call_inspect(
                    revision,
                    &call.arguments,
                    call.state,
                )?,
                late_result: class == Some(ToolCallClass::Partial),
            })
        })
        .collect()
}

pub(crate) fn plan(stored: &[StoredCall]) -> Option<Vec<storyos_core::PlanStep>> {
    let calls: Vec<storyos_core::StoredPlanCall<'_>> = stored
        .iter()
        .filter(|call| call.is_of(storyos_core::UPDATE_PLAN_TOOL_SPEC.revision))
        .map(|call| storyos_core::StoredPlanCall {
            state: call.state,
            arguments: &call.arguments,
        })
        .collect();
    storyos_core::run_plan(&calls)
}

pub(crate) struct StoredCall {
    pub(crate) tool_call_id: String,
    pub(crate) decision_id: String,
    /// The RunStep of the call and its position in the RunStep.
    pub(crate) decision_position: u64,
    pub(crate) call_position: u64,
    /// `None` for a refused call whose name is no Tool of the Run.
    pub(crate) tool_spec_revision: Option<String>,
    pub(crate) state: ToolCallState,
    /// The settlement of the Destination Attempt of a call with an unknown outcome, and of its
    /// late observation.
    pub(crate) settlement: Option<String>,
    pub(crate) late_settlement: Option<String>,
    /// The arguments of a dispatched, settled, or unknown call of an asked revision whose arguments
    /// `storyos_core::reads_arguments` names, else `null`: no rule reads the arguments of another
    /// call.
    pub(crate) arguments: serde_json::Value,
    /// The part of the stored result that `storyos_core::result_part` names for the revision.
    pub(crate) result_text: Option<String>,
    /// The entry that a settled `read_memory_entry` call gave (ADR 0131).
    pub(crate) memory_entry_id: Option<String>,
    /// The text of the response, at its first call: a Work Note (ADR 0172), or the final answer.
    pub(crate) work_note: Option<String>,
    /// The search results of a settled `web_search` call, from its Source Snapshots.
    pub(crate) web_sources: Vec<storyos_core::WebSource>,
}

impl StoredCall {
    /// Whether the call is of the ToolSpec `revision`.
    pub(crate) fn is_of(&self, revision: &str) -> bool {
        self.tool_spec_revision.as_deref() == Some(revision)
    }

    /// The call as the Tool Use rule reads it, or `None` for a call with no ToolSpec.
    pub(crate) fn manuscript_call(&self) -> Option<StoredManuscriptCall<'_>> {
        Some(StoredManuscriptCall {
            tool_spec_revision: self.tool_spec_revision.as_deref()?,
            state: self.state,
            arguments: &self.arguments,
            result_text: self.result_text.as_deref(),
            memory_entry_id: self.memory_entry_id.as_deref(),
            web_sources: &self.web_sources,
        })
    }
}

/// The stored ToolCalls of the Run `run_id` with a ToolSpec revision in `revisions`, and each call
/// with a Work Note, in the order of their RunSteps and calls. Only a call of a Run of the author
/// has a Work Note (ADR 0172), so a Subrun gets only the calls of `revisions`. Each result is only
/// its part that the rules read, and only a dispatched, settled, or unknown call of `revisions`
/// whose arguments a rule reads has its arguments.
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
    let with_arguments: Vec<&str> = (revisions.iter().copied())
        .filter(|revision| storyos_core::reads_arguments(revision))
        .collect();
    let rows = client
        .query(
            "SELECT call.tool_spec_revision, call.state,
                    CASE WHEN call.tool_spec_revision = ANY($8::text[])
                          AND call.state IN ('dispatched', 'settled', 'unknown')
                         THEN call.arguments::text END,
                    CASE WHEN call.tool_spec_revision = ANY($5::text[]) THEN call.result_text
                         WHEN call.tool_spec_revision = ANY($6::text[])
                         THEN substring(call.result_text FROM '^[^\\n]*(?:\\n[^\\n]*)?') END,
                    call.decision_position::text AS run_step, call.call_position::text AS place,
                    read.memory_entry_id::text, call.tool_call_id::text, call.work_note,
                    CASE WHEN call.tool_spec_revision = $7 THEN
                      (SELECT jsonb_agg(jsonb_build_array(source.locator, source.title)
                                        ORDER BY source.entry_position)
                         FROM storyos.source_snapshots AS source
                        WHERE (source.owner_user_id, source.project_id, source.tool_call_id) =
                              (call.owner_user_id, call.project_id, call.tool_call_id))::text END,
                    call.decision_id::text,
                    CASE WHEN call.state = 'unknown'
                         THEN call.attempt -> 'destination_attempt' ->> 'settlement' END,
                    CASE WHEN call.state = 'unknown'
                         THEN call.attempt -> 'late_observation' ->> 'settlement' END
               FROM storyos.tool_calls AS call
               LEFT JOIN storyos.memory_entry_reads AS read
                 ON (read.owner_user_id, read.project_id, read.tool_call_id) =
                    (call.owner_user_id, call.project_id, call.tool_call_id)
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid
                AND (call.tool_spec_revision = ANY($4::text[])
                     OR call.work_note IS NOT NULL)
              ORDER BY call.decision_position, call.call_position",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &revisions,
                &part(ResultPart::Whole),
                &part(ResultPart::Head),
                &storyos_core::WEB_SEARCH_TOOL_SPEC.revision,
                &with_arguments,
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
            tool_call_id: row.get(/*idx*/ 7),
            decision_position: (row.get::<_, &str>(/*idx*/ 4).parse())
                .map_err(agent_run_parse_error)?,
            call_position: (row.get::<_, &str>(/*idx*/ 5).parse())
                .map_err(agent_run_parse_error)?,
            tool_spec_revision: row.get(/*idx*/ 0),
            state,
            arguments: (row.get::<_, Option<&str>>(/*idx*/ 2))
                .map(serde_json::from_str)
                .transpose()
                .map_err(agent_run_parse_error)?
                .unwrap_or_default(),
            result_text: row.get(/*idx*/ 3),
            memory_entry_id: row.get(/*idx*/ 6),
            work_note: row.get(/*idx*/ 8),
            web_sources: web_sources(row.get(/*idx*/ 9))?,
            decision_id: row.get(/*idx*/ 10),
            settlement: row.get(/*idx*/ 11),
            late_settlement: row.get(/*idx*/ 12),
        });
    }
    Ok(stored)
}

/// The search results of the JSON list of `[locator, title]` pairs of a statement, or none.
fn web_sources(list: Option<&str>) -> Result<Vec<storyos_core::WebSource>, CreateAgentRunError> {
    let pairs: Vec<(String, Option<String>)> = match list {
        Some(list) => serde_json::from_str(list).map_err(agent_run_parse_error)?,
        None => Vec::new(),
    };
    Ok(pairs
        .into_iter()
        .map(|(url, title)| storyos_core::WebSource { url, title })
        .collect())
}

#[cfg(test)]
#[path = "agent_run_tool_uses_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_run_plan_tests.rs"]
mod plan_tests;
