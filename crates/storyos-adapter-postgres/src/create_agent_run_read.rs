use storyos_application::{
    AgentRunDecisionInspect, AgentRunEvidence, AgentRunModelInspect, AgentRunRecord,
    AgentRunStreamItem, CreateAgentRunError, EvidenceAvailability, ProjectCommandError,
    ProjectScope,
};
use storyos_core::{AgentRunKind, AgentRunStatus, ConversationAdmission, RunPreview};

use crate::command_sequence::unavailable;
use crate::statement_cache::Client;

use super::{agent_run_database_error, agent_run_parse_error};

pub(super) async fn load_agent_run(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    selection: &storyos_application::AgentRunReadSelection,
) -> Result<Option<AgentRunRecord>, CreateAgentRunError> {
    let requested_attempt = match selection {
        storyos_application::AgentRunReadSelection::Current => None,
        storyos_application::AgentRunReadSelection::ModelAttempt(id) => Some(id),
    };
    let row = client
        .query_opt(
            "SELECT run.project_agent_id::text, run.conversation_id::text,
                    run.memory_settings_revision::text, run.run_id::text, run.status,
                    run.settlement::text,
                    attempt.model_attempt_id::text, attempt.destination_attempt_id::text,
                    attempt.outbound_disclosure_event_id::text,
                    attempt.model_invocation_id::text, attempt.dispatch_state,
                    attempt.decision_id::text, attempt.continuation_binding_id::text,
                    -- Only the read of one Model Attempt takes the evidence (ADR 0113 section 1).
                    (CASE WHEN $4::text IS NULL THEN attempt.payload - 'evidence'
                          ELSE attempt.payload END)::text,
                    settings.use_enabled, settings.contribution_enabled, COALESCE(attempt.decision_position,run.active_decision_position)::text,
                    registration.model_kind
               FROM storyos.agent_runs AS run
               JOIN storyos.model_registration_revisions AS registration
                 ON registration.model_registration_revision = run.model_registration_revision
               LEFT JOIN storyos.conversation_memory_settings AS settings
                 ON (settings.owner_user_id, settings.project_id, settings.conversation_id,
                     settings.memory_settings_revision) =
                    (run.owner_user_id, run.project_id, run.conversation_id,
                     run.memory_settings_revision)
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision'
                AND (($4::text IS NULL AND attempt.decision_position=run.active_decision_position) OR attempt.model_attempt_id=$4::text::uuid)
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid
                -- A background Run is not a Run of the author (ADR 0094 section 5).
                AND run.run_kind = $5",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &requested_attempt,
                &AgentRunKind::Author.name(),
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    if requested_attempt.is_some() && row.get::<_, Option<String>>(6).is_none() {
        return Ok(None);
    }
    let status = parse_run_status(&row.get::<_, String>(4))?;
    let settlement = row
        .get::<_, Option<String>>(5)
        .as_deref()
        .and_then(|value| serde_json::from_str(value).ok());
    let payload = row
        .get::<_, Option<String>>(13)
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(agent_run_parse_error)?;
    let continuation = payload
        .as_ref()
        .and_then(crate::agent_run_continuation::parse_wire);
    let model = match row.get::<_, Option<String>>(6) {
        Some(model_attempt_id) => Some(AgentRunModelInspect {
            model_attempt_id,
            destination_attempt_id: row.get(7),
            outbound_disclosure_event_id: row.get(8),
            model_invocation_id: row.get(9),
            dispatch_state: row.get(10),
            prior_continuation_binding_id: continuation
                .as_ref()
                .and_then(|wire| wire.prior_binding_id.clone()),
            known_prior_continuation_binding_id: continuation
                .as_ref()
                .and_then(|wire| wire.known_prior_binding_id.clone()),
            input_mapping: continuation
                .as_ref()
                .map(|wire| crate::agent_run_continuation::inspect_mapping(wire.mapping))
                .unwrap_or(storyos_application::AgentRunInputMapping::None),
            admission: continuation
                .as_ref()
                .map(|wire| crate::agent_run_continuation::inspect_admission(&wire.admission))
                .unwrap_or_else(crate::agent_run_continuation::default_inspect_admission),
            evidence: match requested_attempt {
                None => None,
                Some(_) => Some(
                    payload
                        .as_ref()
                        .and_then(|value: &serde_json::Value| value.get("evidence"))
                        .and_then(serde_json::Value::as_array)
                        .map(Vec::as_slice)
                        .map(parse_evidence)
                        .transpose()?
                        .unwrap_or_default(),
                ),
            },
            items: payload
                .as_ref()
                .and_then(|value: &serde_json::Value| value.get("items"))
                .and_then(serde_json::Value::as_array)
                .map(Vec::as_slice)
                .map(parse_items)
                .unwrap_or_default(),
            usage_kind: payload
                .as_ref()
                .and_then(|value| value.pointer("/usage/kind"))
                .and_then(serde_json::Value::as_str)
                .unwrap_or("unknown")
                .to_owned(),
            cache: payload
                .as_ref()
                .and_then(crate::provider_evidence::decode_cache),
        }),
        None => None,
    };
    let mut record = AgentRunRecord {
        adapter: storyos_core::ModelAdapter::parse(row.get(/*idx*/ 17)).ok_or_else(|| {
            CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The Model Registration adapter is damaged",
            )))
        })?,
        project_agent_id: row.get(0),
        conversation_id: row.get(1),
        memory_settings_revision: row.get(2),
        captured_memory_settings: row
            .get::<_, Option<bool>>(14)
            .zip(row.get::<_, Option<bool>>(15))
            .map(|(use_enabled, contribution_enabled)| {
                storyos_application::CapturedMemorySettings {
                    use_enabled,
                    contribution_enabled,
                }
            }),
        run_id: row.get(3),
        status,
        steering_inputs: crate::agent_run_steering::inspect(client, scope, run_id).await?,
        context: storyos_application::AgentRunContext {
            joinable_block_ids: payload
                .as_ref()
                .and_then(|value| value.pointer("/wire/joinable_block_ids"))
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default(),
            ..super::assembled::load_assembled_context(
                client,
                scope,
                run_id,
                &row.get::<_, String>(/*idx*/ 16),
            )
            .await?
        },
        decision: inspect_decision(
            requested_attempt
                .is_none()
                .then_some(settlement.as_ref())
                .flatten(),
            payload.as_ref(),
            row.get::<_, Option<String>>(12),
        ),
        results: None,
        skill_uses: None,
        manuscript_uses: None,
        plan: None,
        subruns: None,
        run_preview: None,
        model,
        compactions: crate::agent_run_compaction::load_compactions(client, scope, run_id).await?,
        reference_recovery: crate::agent_run_expiry::load_reference_recovery(client, scope, run_id)
            .await?,
        original_result_retrieval: crate::agent_run_retrieval::load_original_result_retrieval(
            client, scope, run_id,
        )
        .await?,
        unknown_create_successor: crate::agent_run_successor::load_unknown_create_successor(
            client, scope, run_id,
        )
        .await?,
    };
    let mut answer_binding = row.get::<_, Option<String>>(12);
    if let Some(selection) = crate::agent_run_successor::load_successor_selection(
        client,
        scope,
        run_id,
        &row.get::<_, String>(16),
    )
    .await?
        && let Some(model) = record.model.as_mut()
    {
        answer_binding.clone_from(&selection.continuation_binding_id);
        record.decision = inspect_decision(
            /*settlement*/ None,
            Some(&selection.payload),
            selection.continuation_binding_id,
        );
        model.items = selection
            .payload
            .get("items")
            .and_then(serde_json::Value::as_array)
            .map(Vec::as_slice)
            .map(parse_items)
            .unwrap_or_default();
        model.usage_kind = selection
            .payload
            .pointer("/usage/kind")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("unknown")
            .to_owned();
    }
    if requested_attempt.is_none() {
        crate::agent_run_final_answer::public_decision(
            client,
            scope,
            run_id,
            answer_binding,
            &mut record.decision,
        )
        .await?;
        record.results = Some(
            crate::agent_run_results::load(client, scope, run_id, status, &record.decision).await?,
        );
        record.skill_uses = Some(crate::agent_run_skill_uses::load(client, scope, run_id).await?);
        record.manuscript_uses =
            Some(crate::agent_run_manuscript_uses::load(client, scope, run_id).await?);
        record.plan = crate::agent_run_manuscript_uses::load_plan(client, scope, run_id).await?;
        record.subruns = crate::subrun_read::load_entries(client, scope, run_id).await?;
        if RunPreview::shown_for(status) {
            record.run_preview =
                crate::agent_run_preview::load(client, scope, run_id, &row.get::<_, String>(16))
                    .await?;
        }
        crate::agent_run_propose_edit::public_decision(client, scope, run_id, &mut record.decision)
            .await?;
    }
    crate::prose_change_location_read::hydrate_locations(client, scope, &mut record.decision)
        .await?;
    crate::agent_run_tool_call::hydrate_calls(client, scope, &mut record.decision).await?;
    if requested_attempt.is_none() {
        crate::research_artifact_decision::derive(client, scope, run_id, &mut record.decision)
            .await?;
    }
    Ok(Some(record))
}

fn parse_run_status(status: &str) -> Result<AgentRunStatus, CreateAgentRunError> {
    AgentRunStatus::parse(status).ok_or_else(|| {
        CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "The AgentRun status is unknown",
        )))
    })
}

fn inspect_decision(
    settlement: Option<&serde_json::Value>,
    payload: Option<&serde_json::Value>,
    continuation_binding_id: Option<String>,
) -> AgentRunDecisionInspect {
    if let Some(capability) = settlement
        .and_then(|value| value.get("capability"))
        .and_then(serde_json::Value::as_str)
    {
        return AgentRunDecisionInspect::ExecutionRefused {
            capability: capability.to_owned(),
        };
    }
    let Some(decision) = payload.and_then(|value| value.get("decision")) else {
        return AgentRunDecisionInspect::Absent;
    };
    if decision.is_null() {
        return AgentRunDecisionInspect::Absent;
    }
    let selected = decision
        .get("selected")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if !selected {
        return AgentRunDecisionInspect::Absent;
    }
    let decision_id = decision
        .get("decision_id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_owned();
    match decision.get("kind").and_then(serde_json::Value::as_str) {
        Some("advisory") => AgentRunDecisionInspect::Advisory {
            decision_id,
            selected,
            text: decision
                .get("text")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            continuation_binding_id,
        },
        // The read fills the calls from the ToolCall rows.
        Some("tool_request") => AgentRunDecisionInspect::ToolRequest {
            decision_id,
            calls: Vec::new(),
        },
        _ => AgentRunDecisionInspect::Absent,
    }
}

fn parse_evidence(
    values: &[serde_json::Value],
) -> Result<Vec<AgentRunEvidence>, CreateAgentRunError> {
    values
        .iter()
        .map(|value| {
            let kind = value.get("kind").and_then(serde_json::Value::as_str);
            let attempt_id = required_string(value, "attempt_id")?;
            let availability = match value
                .get("availability")
                .and_then(serde_json::Value::as_str)
            {
                Some("current") => EvidenceAvailability::Current,
                Some("unknown") => EvidenceAvailability::Unknown,
                _ => {
                    return Err(CreateAgentRunError::Unavailable(Box::new(
                        std::io::Error::other("Attempt evidence availability is unknown"),
                    )));
                }
            };
            Ok(match kind {
                Some("sent_content") => AgentRunEvidence::SentContent {
                    attempt_id,
                    availability,
                    content: required_string(value, "content")?,
                },
                Some("stored_reference") => AgentRunEvidence::StoredReference {
                    attempt_id,
                    availability,
                    reference_id: required_string(value, "reference_id")?,
                },
                Some("provider_report") => AgentRunEvidence::ProviderReport {
                    attempt_id,
                    availability,
                    report: required_string(value, "report")?,
                },
                Some("provider_opaque") => AgentRunEvidence::ProviderOpaque {
                    attempt_id,
                    availability,
                    unknown_facts: value
                        .get("unknown_facts")
                        .and_then(serde_json::Value::as_array)
                        .map(|facts| {
                            facts
                                .iter()
                                .filter_map(serde_json::Value::as_str)
                                .map(str::to_owned)
                                .collect()
                        })
                        .unwrap_or_default(),
                },
                _ => {
                    return Err(CreateAgentRunError::Unavailable(Box::new(
                        std::io::Error::other("Attempt evidence kind is unknown"),
                    )));
                }
            })
        })
        .collect()
}

fn parse_items(values: &[serde_json::Value]) -> Vec<AgentRunStreamItem> {
    values
        .iter()
        .map(|value| {
            let state = value
                .get("state")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned();
            AgentRunStreamItem {
                item_id: value
                    .get("item_id")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                role: value
                    .get("role")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                phase: value
                    .get("phase")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(&state)
                    .to_owned(),
                state,
                text: optional_string(value, "text"),
                summary: optional_string(value, "summary"),
                call_id: optional_string(value, "call_id"),
                arguments: optional_string(value, "arguments"),
                refusal: optional_string(value, "refusal"),
            }
        })
        .collect()
}

fn optional_string(value: &serde_json::Value, field: &str) -> Option<String> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
}

fn required_string(value: &serde_json::Value, field: &str) -> Result<String, CreateAgentRunError> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| {
            CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "Attempt evidence is damaged",
            )))
        })
}

pub(super) async fn conversation_admission(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
) -> Result<ConversationAdmission, ProjectCommandError> {
    let row = client
        .query_opt(
            "SELECT EXISTS (
                      SELECT 1
                        FROM storyos.agent_runs AS run
                       WHERE run.owner_user_id = conversation.owner_user_id
                         AND run.project_id = conversation.project_id
                         AND run.conversation_id = conversation.conversation_id
                         AND run.status IN ('queued', 'claimed', 'waiting', 'paused'))
               FROM storyos.project_conversations AS conversation
              WHERE conversation.owner_user_id = $1::text::uuid
                AND conversation.project_id = $2::text::uuid
                AND conversation.conversation_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(match row.map(|row| row.get::<_, bool>(/*idx*/ 0)) {
        None => ConversationAdmission::ExistingMissing,
        Some(true) => ConversationAdmission::ExistingBusy,
        Some(false) => ConversationAdmission::ExistingIdle,
    })
}

/// The Skill requirements of each earlier Run of the Project Conversation, oldest Run first, from
/// the Operation Requirement of its first RunStep (ADR 0089 section 5). Each Run of the table
/// passed Admission. A message that `createAgentRun` refused before Admission has no Run.
pub(super) async fn earlier_skill_requirements(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
) -> Result<Vec<Vec<storyos_core::SkillRequirement>>, ProjectCommandError> {
    let rows = client
        .query(
            "SELECT (manifest.payload #> '{operation_requirement,skill_requirements}')::text
               FROM storyos.agent_runs AS run
               JOIN storyos.context_assembly_manifests AS manifest
                 ON (manifest.owner_user_id, manifest.project_id, manifest.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND manifest.manifest_role = 'decision' AND manifest.decision_position = 0
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.conversation_id = $3::text::uuid
                AND manifest.payload #> '{operation_requirement,skill_requirements}' IS NOT NULL
              ORDER BY run.run_id",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    rows.iter()
        .map(|row| serde_json::from_str(row.get::<_, &str>(/*idx*/ 0)).map_err(unavailable))
        .collect()
}
