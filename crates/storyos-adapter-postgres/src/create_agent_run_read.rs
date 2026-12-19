use storyos_application::{
    AgentRunDecisionInspect, AgentRunEvidence, AgentRunModelInspect, AgentRunRecord,
    AgentRunStreamItem, CreateAgentRunError, EvidenceAvailability, ProjectCommandError,
    ProjectScope,
};
use storyos_core::{AgentRunKind, AgentRunStatus, ConversationAdmission};

use crate::command_sequence::unavailable;
use crate::model_attempt_items::{ItemText, StoredRole, StoredState};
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
                    -- Only the read of one Model Attempt takes the evidence (ADR 0113).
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
                -- A background Run is not a Run of the author (ADR 0094).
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
            items: payload.as_ref().map(run_read_items).unwrap_or_default(),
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
    let adapter = storyos_core::ModelAdapter::parse(row.get(/*idx*/ 17)).ok_or_else(|| {
        CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "The Model Registration adapter is damaged",
        )))
    })?;
    let decision_position = row.get::<_, String>(/*idx*/ 16);
    let reads =
        // The group futures are large, so they live on the heap (#2117).
        Box::pin(super::read_groups::run_reads(
            client,
            scope,
            run_id,
            &decision_position,
            status,
            selection,
        ))
        .await?;
    let mut record = AgentRunRecord {
        adapter,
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
        steering_inputs: reads.steering_inputs,
        context: storyos_application::AgentRunContext {
            joinable_block_ids: payload
                .as_ref()
                .and_then(|value| value.pointer("/wire/joinable_block_ids"))
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default(),
            ..reads.context
        },
        decision: inspect_decision(
            requested_attempt
                .is_none()
                .then_some(settlement.as_ref())
                .flatten(),
            payload.as_ref().and_then(|value| value.get("decision")),
            row.get::<_, Option<String>>(12),
        ),
        results: None,
        skill_uses: None,
        tool_uses: None,
        plan: None,
        subruns: None,
        run_preview: None,
        model,
        compactions: reads.compactions,
        reference_recovery: reads.reference_recovery,
        original_result_retrieval: reads.original_result_retrieval,
        unknown_create_successor: reads.unknown_create_successor,
    };
    let mut answer_binding = row.get::<_, Option<String>>(12);
    if let Some(selection) = reads.successor
        && let Some(model) = record.model.as_mut()
    {
        answer_binding.clone_from(&selection.continuation_binding_id);
        record.decision = inspect_decision(
            /*settlement*/ None,
            selection.payload.get("decision"),
            selection.continuation_binding_id,
        );
        model.items = run_read_items(&selection.payload);
        model.usage_kind = selection
            .payload
            .pointer("/usage/kind")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("unknown")
            .to_owned();
    }
    let mut call_results = Vec::new();
    let mut answer = None;
    if let Some(current) = reads.current {
        let shown = super::read_groups::shown(
            current.shown,
            status,
            std::mem::replace(&mut record.decision, AgentRunDecisionInspect::Absent),
            answer_binding,
        )?;
        record.decision = shown.decision;
        answer = shown.answer;
        call_results = shown.call_results;
        record.skill_uses = Some(shown.skill_uses);
        record.tool_uses = Some(shown.tool_uses);
        record.plan = shown.plan;
        record.subruns = shown.subruns;
        record.run_preview = current.run_preview;
    }
    Box::pin(super::read_groups::answer_reads(
        client,
        scope,
        &mut record.context,
        &mut call_results,
        &mut record.decision,
    ))
    .await?;
    if requested_attempt.is_none() {
        record.results = Some(storyos_core::run_results(call_results, answer));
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

/// The decision of a Run from its settlement, or from the `decision` of a Model Attempt payload.
pub(super) fn inspect_decision(
    settlement: Option<&serde_json::Value>,
    decision: Option<&serde_json::Value>,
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
    let Some(decision) = decision else {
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

/// The items of the stored Model Attempt record `payload`, as the Run read gives them: each text
/// of the model as the model gave it.
pub(crate) fn run_read_items(payload: &serde_json::Value) -> Vec<AgentRunStreamItem> {
    crate::model_attempt_items::stored_items(payload)
        .map(|item| {
            let text = |field: Option<ItemText>| field.map(|text| text.original().into_owned());
            let state = item
                .state
                .as_ref()
                .map_or("", StoredState::stored_form)
                .to_owned();
            AgentRunStreamItem {
                // Stored form, so that it agrees with `preserved_item_ids` of the same answer.
                item_id: item
                    .item_id
                    .as_ref()
                    .map_or("", ItemText::stored_form)
                    .to_owned(),
                role: item
                    .role
                    .as_ref()
                    .map_or("", StoredRole::stored_form)
                    .to_owned(),
                phase: item
                    .phase
                    .as_ref()
                    .map_or(state.as_str(), StoredState::stored_form)
                    .to_owned(),
                state,
                text: text(item.text),
                summary: text(item.summary),
                call_id: text(item.call_id),
                arguments: text(item.arguments),
                refusal: text(item.refusal),
            }
        })
        .collect()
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

/// The admission of the Conversation of a new Run. An existing Conversation with a live Run is
/// busy. The order of `run_id` in a Conversation is the order of admission (ADR 0137): when a Run
/// of the Conversation or the named Run before the new Run has a `run_id` that is not below the
/// new `run_id`, the Conversation is busy too, and the author sends the message again with a new
/// Run identity. The admission holds the lock of the Project, so no other admission comes between.
pub(super) async fn conversation_admission(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: Option<&str>,
    run_id: &str,
    run_before: Option<&str>,
) -> Result<ConversationAdmission, ProjectCommandError> {
    let row = client
        .query_one(
            "SELECT EXISTS (
                      SELECT 1 FROM storyos.project_conversations AS conversation
                       WHERE conversation.owner_user_id = $1::text::uuid
                         AND conversation.project_id = $2::text::uuid
                         AND conversation.conversation_id = $3::text::uuid),
                    EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS run
                       WHERE (run.owner_user_id, run.project_id, run.conversation_id) =
                             ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                         AND run.status IN ('queued', 'claimed', 'waiting', 'paused')),
                    NOT EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS later
                       WHERE (later.owner_user_id, later.project_id, later.conversation_id) =
                             ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                         AND later.run_id >= $4::text::uuid)
                    AND ($5::text IS NULL OR $5::text::uuid < $4::text::uuid)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
                &run_id,
                &run_before,
            ],
        )
        .await
        .map_err(unavailable)?;
    let (exists, live, ordered): (bool, bool, bool) = (row.get(0), row.get(1), row.get(2));
    Ok(match (conversation_id, exists) {
        (None, _) if ordered => ConversationAdmission::New,
        (Some(_), false) => ConversationAdmission::ExistingMissing,
        (Some(_), true) if ordered && !live => ConversationAdmission::ExistingIdle,
        _ => ConversationAdmission::ExistingBusy,
    })
}

/// The Skill requirements of each Run on the path that ends at the Run that the new Run comes
/// after (ADR 0137), oldest Run first, from the Operation Requirement of its first RunStep (ADR
/// 0089). That Run is the named Run of `place`, or the newest author Run of the Project
/// Conversation. Each Run of the table passed Admission. A message that `createAgentRun` refused
/// before Admission has no Run.
pub(super) async fn earlier_skill_requirements(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: Option<&str>,
    place: &storyos_application::RunPlace,
) -> Result<Vec<Vec<storyos_core::SkillRequirement>>, ProjectCommandError> {
    let (named, run_before, _) = crate::agent_run_path::place_columns(place);
    let rows = client
        .query(
            concat!(
                "SELECT (manifest.payload #> '{operation_requirement,skill_requirements}')::text
               FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    crate::agent_run_path::placed_run_before!(
                        "$1::text::uuid",
                        "$2::text::uuid",
                        "$3::text::uuid",
                        "$4",
                        "$5::text::uuid"
                    )
                ),
                " AS path
               JOIN storyos.context_assembly_manifests AS manifest
                 ON (manifest.owner_user_id, manifest.project_id, manifest.run_id) =
                    ($1::text::uuid, $2::text::uuid, path.run_id)
                AND manifest.manifest_role = 'decision' AND manifest.decision_position = 0
              WHERE manifest.payload #> '{operation_requirement,skill_requirements}' IS NOT NULL
              ORDER BY path.depth DESC"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
                &named,
                &run_before,
            ],
        )
        .await
        .map_err(unavailable)?;
    rows.iter()
        .map(|row| serde_json::from_str(row.get::<_, &str>(/*idx*/ 0)).map_err(unavailable))
        .collect()
}
