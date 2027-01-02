//! The query `getSubrun` and the wire shapes of the reads of the Subruns of a Run (ADR 0103).

use storyos_core::{StopReason, SubrunState, SubrunStep};

use super::create_agent_run::agent_run_read_error;
use super::*;

pub(super) async fn get_subrun(
    State(state): State<Arc<ServerState>>,
    Path((project_id, subrun_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<contracts::GetSubrunResponse>, ApiError> {
    read_subrun(&state, &headers, &project_id, &subrun_id)
        .await
        .map(Json)
}

/// The admission and the answer of the Subrun read. The Run Watch calls it for each Subrun that
/// works before each event.
pub(super) async fn read_subrun(
    state: &ServerState,
    headers: &HeaderMap,
    project_id: &str,
    subrun_id: &str,
) -> Result<contracts::GetSubrunResponse, ApiError> {
    let scope = authenticate_scope(
        state,
        headers,
        project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    valid_uuid(subrun_id)?;
    let reader = project_reader(state).await?;
    // Each identity that is not a Subrun of a Run of the author of the Project answers as an
    // AgentRun that does not exist.
    let Some(record) = reader
        .read_subrun(&scope, subrun_id)
        .await
        .map_err(agent_run_read_error)?
    else {
        return Err(resource_unavailable());
    };
    Ok(contracts::GetSubrunResponse {
        schema_id: contracts::GET_SUBRUN_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        subrun_id: subrun_id.to_owned(),
        title: record.title,
        brief: record.brief,
        state: subrun_state(record.state),
        stop_reason: record.stop_reason.map(stop_reason),
        step_count: record.step_count,
        steps: record.steps.into_iter().map(subrun_step).collect(),
        answer: record.answer,
    })
}

pub(super) fn subrun_state(state: SubrunState) -> contracts::SubrunStateInspect {
    match state {
        SubrunState::Working => contracts::SubrunStateInspect::Working,
        SubrunState::Completed => contracts::SubrunStateInspect::Completed,
        SubrunState::NoResult => contracts::SubrunStateInspect::NoResult,
        SubrunState::Stopped => contracts::SubrunStateInspect::Stopped,
    }
}

/// The wire form of the cause of a Run of the author or of a Subrun.
pub(super) fn stop_reason(reason: StopReason) -> contracts::StopReasonInspect {
    match reason {
        StopReason::NotSent => contracts::StopReasonInspect::NotSent,
        StopReason::NoCompleteAnswer => contracts::StopReasonInspect::NoCompleteAnswer,
        StopReason::DestinationRefused => contracts::StopReasonInspect::DestinationRefused,
        StopReason::OutputLimit => contracts::StopReasonInspect::OutputLimit,
        StopReason::StepLimit => contracts::StopReasonInspect::StepLimit,
        StopReason::NoText => contracts::StopReasonInspect::NoText,
        StopReason::TooLong => contracts::StopReasonInspect::TooLong,
    }
}

fn subrun_step(step: SubrunStep) -> contracts::SubrunStepInspect {
    match step {
        SubrunStep::Text { text } => contracts::SubrunStepInspect::Text { text },
        SubrunStep::ChapterRead { chapter_id, title } => {
            contracts::SubrunStepInspect::ChapterRead { chapter_id, title }
        }
        SubrunStep::KeywordSearch { query, matches } => {
            contracts::SubrunStepInspect::KeywordSearch { query, matches }
        }
        SubrunStep::HybridSearch { question, passages } => {
            contracts::SubrunStepInspect::HybridSearch { question, passages }
        }
        SubrunStep::MemoryRead { title } => contracts::SubrunStepInspect::MemoryRead { title },
        SubrunStep::MemorySearch { query, entries } => {
            contracts::SubrunStepInspect::MemorySearch { query, entries }
        }
    }
}
