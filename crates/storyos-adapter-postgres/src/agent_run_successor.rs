use storyos_application::{
    ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError, CreateRequest, ModelUsage,
    ProjectAssistanceRecord, ProjectScope, RetrieveRequest, UnknownCreateSuccessorDisposition,
    UnknownCreateSuccessorInspect,
};
use storyos_core::{
    AssistanceAvailability, BudgetBounds, LookupUnavailable, ModelAdapter, SuccessorAllowance,
    SuccessorConditions, SuccessorEffect, SuccessorLookup, SuccessorPauseReason,
    UnknownCreateSuccessorDecision, UnknownCreateSuccessorFacts, decide_unknown_create_successor,
    route_successor_conditions, scripted_successor_conditions, unknown_create_script,
};
use uuid::Uuid;

use crate::agent_run_work::{RunPhaseRow, complete_unavailable, update_run};
use crate::model_attempt_items::StoredRole;

/// The error of a successor record with no text in a required field.
const INCOMPLETE: &str = "The successor record is incomplete";

pub(crate) struct SuccessorOrigin<'a> {
    pub predecessor_attempt_id: &'a str,
    pub model_invocation_id: &'a str,
}

#[expect(
    clippy::large_enum_variant,
    reason = "a Run prepares one request at a time, so the size of a Create costs nothing"
)]
pub(crate) enum SuccessorWork {
    Done(CompleteAgentRun),
    Hold(&'static str),
    Create(CreateRequest),
    Retrieve(RetrieveRequest),
    /// The successor Decision supplied ToolCalls for the Tool Gateway.
    ToolCalls,
}

pub(crate) struct SuccessorSelection {
    pub payload: serde_json::Value,
    pub continuation_binding_id: Option<String>,
}

/// The Host gates of the successor of one unknown create. The fake profile scripts them by the
/// author message. A real route derives them from the pinned use binding, the committed items,
/// and the ToolCalls of the Run whose effect is unresolved. An unknown Registration has none.
pub(crate) fn conditions(
    run: &RunPhaseRow,
    payload: &serde_json::Value,
    unresolved_tool_call: bool,
) -> Option<SuccessorConditions> {
    match storyos_core::model_registration(&run.model_registration_revision)
        .map(|registration| registration.adapter)
    {
        Some(ModelAdapter::VolcengineAgentPlanResponses) => {
            // A committed Tool item is a Tool effect, and so is a ToolCall
            // whose effect no evidence settled (ADR 0033). The adapter maps each native item that
            // is not a message or a reasoning item to a Tool item.
            let effect = unresolved_tool_call || tool_item(payload);
            Some(route_successor_conditions(
                BudgetBounds::parse(&run.budget_bounds).unwrap_or(BudgetBounds::Unqualified),
                if effect {
                    SuccessorEffect::Unresolved
                } else {
                    SuccessorEffect::None
                },
            ))
        }
        Some(ModelAdapter::HostFake) => {
            scripted_successor_conditions(unknown_create_script(fake_script(run)))
        }
        None => None,
    }
}

/// Whether the stored Model Attempt record `payload` has a committed Tool item.
pub(crate) fn tool_item(payload: &serde_json::Value) -> bool {
    crate::model_attempt_items::stored_items(payload)
        .any(|item| item.role == Some(StoredRole::Known(storyos_core::StreamItemRole::Tool)))
}

/// The fake profile scripts a successor by the author message. A capture has no author message,
/// so a `SCRIPT:successor-` line of its input scripts it, as `SCRIPT:capture` lines script its
/// calls.
fn fake_script(run: &RunPhaseRow) -> &str {
    run.disclosure_request
        .iter()
        .flat_map(|record| &record.selected)
        .filter(|item| item.source_class == storyos_core::ContextSourceClass::MemoryCaptureInput)
        .flat_map(|item| item.content.lines())
        .find(|line| line.starts_with("SCRIPT:successor-"))
        .unwrap_or(&run.author_message)
}

/// The successor marker of one unknown create, with the lookup its reference allows.
pub(crate) fn prepare_subject(
    conditions: Option<SuccessorConditions>,
    origin: &SuccessorOrigin<'_>,
    lookup: SuccessorLookup,
) -> Option<serde_json::Value> {
    let conditions = conditions?;
    let lookup_reason = match lookup {
        SuccessorLookup::StillUnknown => serde_json::Value::Null,
        SuccessorLookup::Unavailable { reason } => serde_json::json!(reason.label()),
    };
    Some(serde_json::json!({
        "recovery_id": Uuid::now_v7().to_string(),
        "decided": false,
        "lookup_unavailable_reason": lookup_reason,
        "same_request": conditions.same_request,
        "same_route": conditions.same_route,
        "current_authority": conditions.current_authority,
        "budget_covers_both": conditions.budget_covers_both,
        "effect": effect_label(conditions.effect),
        "context_changed": conditions.context_changed,
        "late_result_checked": false,
        "allowance_consumed": false,
        "predecessor_fenced": false,
        "disposition": serde_json::Value::Null,
        "pause_reason": serde_json::Value::Null,
        "successor_model_attempt_id": serde_json::Value::Null,
        "successor_manifest_id": serde_json::Value::Null,
        "successor_decision_id": serde_json::Value::Null,
        "dispatch_prohibited": false,
        "late_evidence_applied": false,
        "predecessor_model_attempt_id": origin.predecessor_attempt_id,
        "model_invocation_id": origin.model_invocation_id,
        "predecessor_usage_kind": "unknown",
        "predecessor_reservation_released": false,
        "successor_settles_predecessor": false,
        "supplies_tool_call": false,
        "advances_predecessor_continuation": false,
        "reuses_changed_context": false
    }))
}

pub(crate) async fn advance(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    assistance: Option<&ProjectAssistanceRecord>,
) -> Result<SuccessorWork, CompleteAgentRunError> {
    let mut row = load_decision(client, claim).await?;
    let Some(mut marker) = row.payload.get("unknown_create_successor").cloned() else {
        return Err(complete_unavailable(std::io::Error::other(
            "The unknown-create successor subject is missing",
        )));
    };
    if flag(&marker, "dispatch_prohibited") {
        return Ok(SuccessorWork::Done(CompleteAgentRun::AlreadySettled));
    }
    let successor_id = text(&marker, "successor_model_attempt_id").map(str::to_owned);
    let route_admitted =
        storyos_core::admit_route(&crate::agent_run_work::route_facts(run, assistance)).is_ok();
    let decision = decide_unknown_create_successor(&facts_from(
        &marker,
        &row.status,
        successor_id.as_deref(),
        assistance.filter(|_| route_admitted),
    ));
    match decision {
        UnknownCreateSuccessorDecision::AlreadyDispatched => {
            crate::agent_run_successor_dispatch::finish_dispatched(
                client, claim, run, &row, &marker,
            )
            .await
        }
        UnknownCreateSuccessorDecision::ProhibitedByCancellation => {
            let consumed = flag(&marker, "allowance_consumed");
            let fenced = flag(&marker, "predecessor_fenced");
            seal(
                &mut marker,
                "prohibited",
                /*pause_reason*/ None,
                consumed,
                fenced,
            );
            marker["dispatch_prohibited"] = serde_json::json!(true);
            row.payload["unknown_create_successor"] = marker;
            write_decision_payload(client, claim, &row.attempt_id, &row.payload).await?;
            Ok(SuccessorWork::Done(CompleteAgentRun::Settled))
        }
        UnknownCreateSuccessorDecision::Pause { reason } => {
            pause(client, claim, &mut row, marker, reason).await?;
            Ok(SuccessorWork::Done(CompleteAgentRun::Settled))
        }
        UnknownCreateSuccessorDecision::FenceAndDispatch => {
            seal(
                &mut marker,
                "fenced",
                /*pause_reason*/ None,
                /*allowance_consumed*/ true,
                /*predecessor_fenced*/ true,
            );
            row.payload["unknown_create_successor"] = marker;
            row.payload["reservation"] =
                serde_json::json!({"kind": "worst_case", "released": false});
            row.payload["usage"] = serde_json::json!({"kind": "unknown"});
            write_decision_payload(client, claim, &row.attempt_id, &row.payload).await?;
            Ok(SuccessorWork::Hold("successor_fence"))
        }
        UnknownCreateSuccessorDecision::ResumePendingDispatch => Ok(SuccessorWork::Create(
            crate::agent_run_successor_dispatch::successor_request(client, claim, run).await?,
        )),
    }
}

/// Pauses the successor recovery and the Run. A pause after the fence keeps the spent allowance
/// and never resets it.
pub(crate) async fn pause(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &mut DecisionRow,
    mut marker: serde_json::Value,
    reason: SuccessorPauseReason,
) -> Result<(), CompleteAgentRunError> {
    let consumed = flag(&marker, "allowance_consumed");
    let fenced = flag(&marker, "predecessor_fenced");
    seal(
        &mut marker,
        "paused",
        Some(reason.label()),
        consumed,
        fenced,
    );
    row.payload["unknown_create_successor"] = marker;
    write_decision_payload(client, claim, &row.attempt_id, &row.payload).await?;
    update_run(
        client,
        claim,
        "paused",
        Some(&serde_json::json!({
            "kind": "unknown_create_successor",
            "reason": reason.label()
        })),
        /*clear_lease*/ true,
    )
    .await
}

/// Seals the successor marker of the last unknown create of each Run of `runs`, so that no automatic
/// successor starts. A marker with a successor, and one whose Attempt has its Decision, stay.
pub(crate) async fn prohibit_automatic_successor(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    runs: &[&str],
) -> Result<(), CompleteAgentRunError> {
    let mut sealed = serde_json::json!({ "dispatch_prohibited": true });
    seal(
        &mut sealed,
        "prohibited",
        /*pause_reason*/ None,
        /*allowance_consumed*/ false,
        /*predecessor_fenced*/ false,
    );
    client
        .execute(
            // The marker keeps its two facts of the allowance and of the predecessor.
            "UPDATE storyos.model_attempts AS attempt
                SET payload = jsonb_set(attempt.payload, '{unknown_create_successor}',
                      $4::text::jsonb || (attempt.payload->'unknown_create_successor')
                        || ($4::text::jsonb - '{allowance_consumed,predecessor_fenced}'::text[]))
               FROM (SELECT DISTINCT ON (run_id) model_attempt_id
                       FROM storyos.model_attempts
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND run_id = ANY($3::text[]::uuid[]) AND attempt_role = 'decision'
                        AND payload ? 'unknown_create_successor'
                      ORDER BY run_id, decision_position DESC) AS latest
              WHERE attempt.owner_user_id = $1::text::uuid AND attempt.project_id = $2::text::uuid
                AND attempt.model_attempt_id = latest.model_attempt_id
                AND attempt.decision_id IS NULL
                AND attempt.payload->'unknown_create_successor'->>'successor_model_attempt_id'
                    IS NULL",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &runs,
                &sealed.to_string(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}

pub(crate) async fn load_unknown_create_successor(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<UnknownCreateSuccessorInspect>, storyos_application::CreateAgentRunError> {
    let Some((marker, holds_pause)) = &decision_marker(client, scope, run_id).await? else {
        return Ok(None);
    };
    if !flag(marker, "decided") {
        return Ok(None);
    }
    let successor_model_attempt_id = text(marker, "successor_model_attempt_id").map(str::to_owned);
    let prohibited =
        flag(marker, "dispatch_prohibited") || text(marker, "disposition") == Some("prohibited");
    let disposition = if prohibited {
        UnknownCreateSuccessorDisposition::Prohibited
    } else if successor_model_attempt_id.is_some()
        || text(marker, "disposition") == Some("dispatched")
    {
        UnknownCreateSuccessorDisposition::Dispatched
    } else if text(marker, "disposition") == Some("paused") {
        UnknownCreateSuccessorDisposition::Paused
    } else {
        UnknownCreateSuccessorDisposition::Fenced
    };
    Ok(Some(UnknownCreateSuccessorInspect {
        recovery_id: required_text(marker, "recovery_id", INCOMPLETE).map_err(read_error)?,
        disposition,
        pause_reason: text(marker, "pause_reason")
            .filter(|_| *holds_pause)
            .map(str::to_owned),
        lookup_unavailable_reason: text(marker, "lookup_unavailable_reason").map(str::to_owned),
        predecessor_model_attempt_id: required_text(
            marker,
            "predecessor_model_attempt_id",
            INCOMPLETE,
        )
        .map_err(read_error)?,
        successor_model_attempt_id,
        model_invocation_id: required_text(marker, "model_invocation_id", INCOMPLETE)
            .map_err(read_error)?,
        predecessor_fenced: flag(marker, "predecessor_fenced"),
        allowance_consumed: flag(marker, "allowance_consumed"),
        predecessor_usage_kind: text(marker, "predecessor_usage_kind")
            .unwrap_or("unknown")
            .to_owned(),
        predecessor_reservation_released: flag(marker, "predecessor_reservation_released"),
        successor_settles_predecessor: flag(marker, "successor_settles_predecessor"),
        supplies_tool_call: flag(marker, "supplies_tool_call"),
        advances_predecessor_continuation: flag(marker, "advances_predecessor_continuation"),
        reuses_changed_context: flag(marker, "reuses_changed_context"),
    }))
}

/// The selected successor at the shown position, without `evidence` or `wire.serialized_payload`.
pub(crate) async fn load_successor_selection(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
) -> Result<Option<SuccessorSelection>, storyos_application::CreateAgentRunError> {
    let Some(row) = client
        .query_opt(
            "SELECT continuation_binding_id::text, (payload - 'evidence' #- '{wire,serialized_payload}')::text
               FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND attempt_role = 'successor' AND decision_position = $4::text::numeric",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &decision_position,
            ],
        )
        .await
        .map_err(read_error)?
    else {
        return Ok(None);
    };
    let payload: serde_json::Value =
        serde_json::from_str(&row.get::<_, String>(1)).map_err(read_error)?;
    let selected = payload
        .pointer("/decision/selected")
        .and_then(serde_json::Value::as_bool)
        == Some(true);
    if !selected {
        return Ok(None);
    }
    Ok(Some(SuccessorSelection {
        payload,
        continuation_binding_id: row.get(0),
    }))
}

pub(crate) struct DecisionRow {
    status: String,
    pub attempt_id: String,
    pub invocation_id: String,
    /// The Project Conversation of the attempt. An attempt of background work has none.
    pub conversation_id: Option<String>,
    pub payload: serde_json::Value,
}

/// Applies a late complete predecessor result as evidence. Only known usage releases the
/// worst-case reservation.
pub(crate) fn apply_late(
    marker: &mut serde_json::Value,
    payload: &mut serde_json::Value,
    usage: ModelUsage,
    report: &str,
) {
    let released = !matches!(usage, ModelUsage::Unknown);
    payload["usage"] = crate::agent_run_observation::encode_usage(usage);
    payload["reservation"] = serde_json::json!({"kind": "worst_case", "released": released});
    let attempt_id = text(marker, "predecessor_model_attempt_id").unwrap_or("");
    if let Some(evidence) = payload
        .get_mut("evidence")
        .and_then(|value| value.as_array_mut())
    {
        evidence.push(serde_json::json!({
            "kind": "provider_report",
            "attempt_id": attempt_id,
            "availability": "current",
            "report": report
        }));
    }
    marker["late_evidence_applied"] = serde_json::json!(true);
    marker["predecessor_usage_kind"] = payload["usage"]["kind"].clone();
    marker["predecessor_reservation_released"] = serde_json::json!(released);
    marker["successor_settles_predecessor"] = serde_json::json!(false);
}

pub(crate) async fn load_decision(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<DecisionRow, CompleteAgentRunError> {
    let row = client
        .query_one(
            "SELECT run.status, attempt.model_attempt_id::text, attempt.model_invocation_id::text,
                    attempt.conversation_id::text, attempt.payload::text
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision'
                AND attempt.decision_position = run.active_decision_position
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(DecisionRow {
        status: row.get(0),
        attempt_id: row.get(1),
        invocation_id: row.get(2),
        conversation_id: row.get(3),
        payload: serde_json::from_str(&row.get::<_, String>(4)).map_err(complete_unavailable)?,
    })
}

/// The successor marker of the last unknown create of the Run, and whether the Run holds the pause
/// of its recovery: a steering input that starts the Run again ends that pause.
async fn decision_marker(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<(serde_json::Value, bool)>, storyos_application::CreateAgentRunError> {
    let Some(row) = client
        .query_opt(
            "SELECT (payload -> 'unknown_create_successor')::text,
                    COALESCE((SELECT run.settlement->>'kind' = 'unknown_create_successor'
                                FROM storyos.agent_runs AS run
                               WHERE run.owner_user_id = $1::text::uuid
                                 AND run.project_id = $2::text::uuid
                                 AND run.run_id = $3::text::uuid), false)
               FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND attempt_role = 'decision'
                AND payload ? 'unknown_create_successor'
              ORDER BY decision_position DESC LIMIT 1",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(read_error)?
    else {
        return Ok(None);
    };
    let marker = serde_json::from_str(&row.get::<_, String>(0)).map_err(read_error)?;
    Ok(Some((marker, row.get(/*idx*/ 1))))
}

pub(crate) async fn write_decision_payload(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    attempt_id: &str,
    payload: &serde_json::Value,
) -> Result<(), CompleteAgentRunError> {
    let updated = client
        .execute(
            "UPDATE storyos.model_attempts
                SET payload = $4::text::jsonb
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid
                AND attempt_role = 'decision' AND decision_id IS NULL",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &attempt_id,
                &payload.to_string(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    if updated != 1 {
        return Err(complete_unavailable(std::io::Error::other(
            "The predecessor Attempt could not record the successor fence",
        )));
    }
    Ok(())
}

fn facts_from(
    marker: &serde_json::Value,
    status: &str,
    successor_id: Option<&str>,
    assistance: Option<&ProjectAssistanceRecord>,
) -> UnknownCreateSuccessorFacts {
    let allowance = if successor_id.is_some() {
        SuccessorAllowance::Dispatched
    } else if flag(marker, "allowance_consumed") {
        SuccessorAllowance::ConsumedPendingDispatch
    } else {
        SuccessorAllowance::Available
    };
    let admitted = matches!(
        assistance.map(|record| record.availability),
        Some(AssistanceAvailability::Available)
    );
    UnknownCreateSuccessorFacts {
        lookup: match text(marker, "lookup_unavailable_reason") {
            Some("missing_reference") => SuccessorLookup::Unavailable {
                reason: LookupUnavailable::MissingReference,
            },
            Some("unsupported_retrieval") => SuccessorLookup::Unavailable {
                reason: LookupUnavailable::UnsupportedRetrieval,
            },
            _ => SuccessorLookup::StillUnknown,
        },
        same_request: flag(marker, "same_request"),
        same_route: flag(marker, "same_route"),
        current_authority: flag(marker, "current_authority") && admitted,
        budget_covers_both: flag(marker, "budget_covers_both"),
        effect: match text(marker, "effect") {
            Some("none") => SuccessorEffect::None,
            Some("unresolved") => SuccessorEffect::Unresolved,
            _ => SuccessorEffect::AbsentUnsupported,
        },
        cancelled: status == "cancelled",
        allowance,
        context_changed: marker
            .get("context_changed")
            .and_then(serde_json::Value::as_bool)
            != Some(false),
    }
}

pub(crate) fn seal(
    marker: &mut serde_json::Value,
    disposition: &str,
    pause_reason: Option<&str>,
    allowance_consumed: bool,
    predecessor_fenced: bool,
) {
    marker["decided"] = serde_json::json!(true);
    marker["disposition"] = serde_json::json!(disposition);
    marker["pause_reason"] = match pause_reason {
        Some(reason) => serde_json::json!(reason),
        None => serde_json::Value::Null,
    };
    marker["allowance_consumed"] = serde_json::json!(allowance_consumed);
    marker["predecessor_fenced"] = serde_json::json!(predecessor_fenced);
    marker["successor_settles_predecessor"] = serde_json::json!(false);
    marker["supplies_tool_call"] = serde_json::json!(false);
    marker["advances_predecessor_continuation"] = serde_json::json!(false);
    marker["reuses_changed_context"] = serde_json::json!(false);
}

fn effect_label(effect: SuccessorEffect) -> &'static str {
    match effect {
        SuccessorEffect::None => "none",
        SuccessorEffect::Unresolved => "unresolved",
        SuccessorEffect::AbsentUnsupported => "absent_unsupported",
    }
}

pub(crate) fn text<'a>(value: &'a serde_json::Value, field: &str) -> Option<&'a str> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
}

/// The error of a read of the stored work of a Run that the store cannot do.
pub(crate) fn read_error(
    error: impl std::error::Error + Send + Sync + 'static,
) -> storyos_application::CreateAgentRunError {
    storyos_application::CreateAgentRunError::Unavailable(Box::new(error))
}

/// The text of `field`. A missing or empty text is the error `incomplete`.
pub(crate) fn required_text(
    value: &serde_json::Value,
    field: &str,
    incomplete: &'static str,
) -> Result<String, std::io::Error> {
    text(value, field)
        .map(str::to_owned)
        .ok_or_else(|| std::io::Error::other(incomplete))
}

pub(crate) fn flag(value: &serde_json::Value, field: &str) -> bool {
    value
        .get(field)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

#[cfg(test)]
#[path = "agent_run_successor_tests.rs"]
mod tests;
