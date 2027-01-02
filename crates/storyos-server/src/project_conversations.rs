use axum::extract::Query;
use storyos_application::{
    list_project_conversations as list_conversations,
    read_project_conversation as read_conversation, wire_agent_run_status,
};

use super::*;

pub(super) async fn list_project_conversations(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<contracts::ListProjectConversationsResponse>, ApiError> {
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    let reader = project_reader(&state).await?;
    let Some(list) = list_conversations(&reader, &scope)
        .await
        .map_err(service_unavailable)?
    else {
        return Err(resource_unavailable());
    };
    Ok(Json(contracts::ListProjectConversationsResponse {
        schema_id: contracts::LIST_PROJECT_CONVERSATIONS_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        completeness: list.completeness,
        conversations: list
            .items
            .into_iter()
            .map(|item| contracts::ProjectConversationEntry {
                conversation_id: item.conversation_id,
                label: item.label,
                first_run_created_at: item.first_run_created_at,
                newest_run_created_at: item.newest_run_created_at,
                newest_run_status: wire_agent_run_status(item.newest_run_status),
                branched_from: item.branched_from.map(branch_point),
            })
            .collect(),
    }))
}

pub(super) async fn get_project_conversation(
    State(state): State<Arc<ServerState>>,
    Path((project_id, conversation_id)): Path<(String, String)>,
    Query(query): Query<contracts::GetProjectConversationRequest>,
    headers: HeaderMap,
) -> Result<Json<contracts::GetProjectConversationResponse>, ApiError> {
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    // The read gives each identity to PostgreSQL and back to the caller in the canonical form, as
    // the command does: PostgreSQL does not read each form that `Uuid` reads (`urn:uuid:`).
    let conversation_id = canonical_uuid(&conversation_id)?;
    let through_run_id = query
        .through_run_id
        .as_deref()
        .map(canonical_uuid)
        .transpose()?;
    let reader = project_reader(&state).await?;
    let Some(read) =
        read_conversation(&reader, &scope, &conversation_id, through_run_id.as_deref())
            .await
            .map_err(service_unavailable)?
    else {
        return Err(resource_unavailable());
    };
    let correlation_id = Uuid::now_v7().to_string();
    Ok(Json(contracts::GetProjectConversationResponse {
        schema_id: contracts::GET_PROJECT_CONVERSATION_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: correlation_id.clone(),
        project_scope: contract_scope(&scope),
        conversation_id,
        completeness: read.completeness,
        runs: read.runs.into_iter().map(conversation_run).collect(),
        newest_run: super::create_agent_run::agent_run_response(
            &scope,
            read.newest_run,
            correlation_id,
        ),
        branched_from: read.branched_from.map(branch_point),
    }))
}

fn branch_point(
    point: storyos_application::ConversationBranchPoint,
) -> contracts::ConversationBranchPoint {
    contracts::ConversationBranchPoint {
        conversation_id: point.conversation_id,
        run_id: point.run_id,
    }
}

/// The wire form of one Run of the Conversation read: the shown data of the Run as the Run read
/// gives it, and no context (ADR 0115).
fn conversation_run(
    run: storyos_application::ProjectConversationRunItem,
) -> contracts::ProjectConversationRun {
    let shown = run.shown;
    contracts::ProjectConversationRun {
        run_id: run.run_id,
        conversation_id: run.conversation_id,
        versions: (!run.versions.is_empty()).then_some(run.versions),
        author_message: run.author_message,
        chapter_id: run.chapter_id,
        status: wire_agent_run_status(run.status),
        created_at: run.created_at,
        ended_at: shown.ended_at,
        stop_reason: shown.stop_reason.map(super::agent_run_shown::stop_reason),
        decision: super::create_agent_run::inspect_decision(&shown.decision),
        results: shown.results,
        skill_uses: super::agent_run_shown::skill_uses(Some(shown.skill_uses)),
        plan: super::agent_run_shown::plan(shown.plan),
        timeline: super::agent_run_shown::timeline(
            Some(shown.timeline),
            super::agent_run_shown::TimelineRead::ConversationRow,
        ),
        unknown_calls: (!shown.unknown_calls.is_empty()).then_some(shown.unknown_calls),
        unknown_create_successor: super::create_agent_run::inspect_unknown_create_successor(
            shown.unknown_create_successor.as_ref(),
        ),
    }
}

#[cfg(test)]
#[path = "project_conversations_tests.rs"]
mod tests;
