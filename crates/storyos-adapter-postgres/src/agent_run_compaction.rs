use storyos_application::{
    ActiveCompactionInspect, ActiveCompactionInstallState, ActiveCompactionKnownInput,
    ActiveCompactionMappingKind, AgentRunContinuationAdmission, ClaimedAgentRun,
    CompleteAgentRunError, CreateAgentRunError, DestinationRequest, DispatchClaim, ProjectScope,
    RequestAttempt,
};

use crate::agent_run_successor::read_error;
use crate::agent_run_work::{RunPhaseRow, complete_unavailable};
use storyos_core::{
    CompactionRecordState, CompactionRequestFacts, CompactionStep, DecisionRequestKind,
    compaction_requested, decision_request_kind, next_compaction_step,
};

pub(crate) enum CompactionAdvance {
    /// Send the summary request.
    Dispatch(Box<DestinationRequest>),
    /// Send the decision request. It is the later request when the summary installed.
    Decide { later_request: bool },
    /// The compaction did not install, and the expected input reaches the window after the
    /// output bound. The AgentRun refuses with `conversation_too_long` before dispatch.
    TooLong,
}

/// Whether the claimed AgentRun compacted at a RunStep before the active RunStep of `run`.
async fn compacted_earlier(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<bool, CompleteAgentRunError> {
    Ok(client
        .query_one(
            "SELECT EXISTS (
               SELECT 1 FROM storyos.context_assembly_manifests
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  AND run_id = $3::text::uuid AND manifest_role = 'compaction'
                  AND decision_position < $4::text::numeric)",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &run.decision_position,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get(/*idx*/ 0))
}

/// Advances the compaction of the active RunStep of the claimed AgentRun before its decision
/// request. Each RunStep position has at most one compaction (ADR 0093).
pub(crate) async fn advance_active_compaction(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<CompactionAdvance, CompleteAgentRunError> {
    let staged = load_compaction_state(client, claim, &run.decision_position).await?;
    let summary = summary::load_summary_attempt(client, claim, &run.decision_position).await?;
    let record = match (
        staged.as_ref().map(|state| state.install_state.as_str()),
        &summary,
    ) {
        (Some("staged"), _) if run.later_request => CompactionRecordState::Accepted,
        (Some("staged"), _) => CompactionRecordState::Staged,
        (Some("installed"), _) => CompactionRecordState::Installed,
        (Some("refused"), _) => CompactionRecordState::Refused,
        (Some(_), _) => return Err(unavailable("The compaction state is unknown")),
        (None, Some(_)) => CompactionRecordState::SummaryClaimed,
        (None, None) => CompactionRecordState::Absent,
    };
    let chain = match record {
        CompactionRecordState::Absent => summary::prior_chain(client, claim, run).await?,
        _ => None,
    };
    // The compaction facts and the check of a full input with no prior response need the texts.
    let target_texts = match record {
        CompactionRecordState::Absent => declared_target_texts(client, claim, run).await?,
        _ => Vec::new(),
    };
    if record == CompactionRecordState::Absent
        && chain.is_none()
        && full_input_too_long(client, claim, run, &target_texts).await?
    {
        return Ok(CompactionAdvance::TooLong);
    }
    let earlier = match chain {
        Some(_) => compacted_earlier(client, claim, run).await?,
        None => false,
    };
    let requested = chain.as_ref().is_some_and(|chain| {
        compaction_requested(&request_facts(claim, run, chain, &target_texts, earlier))
    });
    let ordinary = CompactionAdvance::Decide {
        later_request: false,
    };
    let advance = match (
        next_compaction_step(requested, chain.is_some(), record),
        staged,
        summary,
        chain,
    ) {
        (CompactionStep::RequestSummary, _, _, Some(chain)) => {
            // A refused summary request leaves the ordinary continuation for the decision request.
            if summary::admitted(client, claim, run).await? {
                summary::commit_assembly(client, claim, run).await?;
                return Ok(CompactionAdvance::Dispatch(Box::new(
                    summary::summary_request(
                        client,
                        claim,
                        run,
                        RequestAttempt::New,
                        Some(chain.reference),
                        Some(&chain.model_attempt_id),
                    )
                    .await?,
                )));
            }
            ordinary
        }
        (CompactionStep::ReobserveSummary, _, Some(summary), _) => {
            let attempt = RequestAttempt::Claimed(DispatchClaim {
                model_attempt_id: summary.model_attempt_id,
            });
            return Ok(CompactionAdvance::Dispatch(Box::new(
                summary::summary_request(
                    client,
                    claim,
                    run,
                    attempt,
                    summary.prior_reference,
                    summary.prior_model_attempt_id.as_deref(),
                )
                .await?,
            )));
        }
        (CompactionStep::InstallOrRefuse, Some(staged), _, _) => {
            match write::install_or_refuse(client, claim, run, &staged).await? {
                write::InstallOutcome::Installed => CompactionAdvance::Decide {
                    later_request: true,
                },
                write::InstallOutcome::Refused => ordinary,
                write::InstallOutcome::TooLong => return Ok(CompactionAdvance::TooLong),
            }
        }
        // The source can become restricted after the install check. Check it again before the
        // later request goes out.
        (CompactionStep::LaterRequest, Some(staged), _, _)
            if record == CompactionRecordState::Accepted =>
        {
            CompactionAdvance::Decide {
                later_request: write::source_still_eligible(client, claim, &staged).await?,
            }
        }
        (CompactionStep::LaterRequest, _, _, _) => CompactionAdvance::Decide {
            later_request: true,
        },
        (CompactionStep::RequestSummary, _, _, None)
        | (CompactionStep::ReobserveSummary, _, None, _)
        | (CompactionStep::InstallOrRefuse, None, _, _)
        | (CompactionStep::OrdinaryRequest, _, _, _) => ordinary,
    };
    let CompactionAdvance::Decide { later_request } = advance else {
        return Ok(advance);
    };
    let started = requested || record != CompactionRecordState::Absent;
    let (chain, target_texts) = if later_request || !started {
        (None, Vec::new())
    } else {
        (
            summary::prior_chain(client, claim, run).await?,
            declared_target_texts(client, claim, run).await?,
        )
    };
    // A compaction that started and did not install can leave no usable prior response. Then the
    // ordinary request sends the full input.
    let full_too_long = match started && !later_request && chain.is_none() {
        true => full_input_too_long(client, claim, run, &target_texts).await?,
        false => false,
    };
    Ok(
        match decision_request_kind(
            later_request,
            started,
            chain
                .as_ref()
                .map(|chain| request_facts(claim, run, chain, &target_texts, earlier))
                .as_ref(),
            full_too_long,
        ) {
            DecisionRequestKind::Later => CompactionAdvance::Decide {
                later_request: true,
            },
            DecisionRequestKind::Ordinary => CompactionAdvance::Decide {
                later_request: false,
            },
            DecisionRequestKind::TooLong => CompactionAdvance::TooLong,
        },
    )
}

/// Whether the decision request of `run`, which continues no prior response, sends a full input
/// that does not fit (ADR 0056, ADR 0102). The full input sends the call of each function output,
/// so the check loads the calls.
async fn full_input_too_long(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    target_texts: &[String],
) -> Result<bool, CompleteAgentRunError> {
    let Some(decision) = run.disclosure_request.as_ref() else {
        return Ok(false);
    };
    let calls = crate::agent_run_output_calls::output_calls(client, claim, decision).await?;
    Ok(storyos_core::full_decision_request_too_long(
        /*prior_response*/ false,
        &run.model_registration_revision,
        &run.budget_bounds,
        decision,
        target_texts,
        &calls,
    ))
}

/// The text of each declared target that the decision request of `run` lists in its section
/// `Target blocks` (`storyos_core::listed_target`).
async fn declared_target_texts(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<Vec<String>, CompleteAgentRunError> {
    let chapter_id = run.chapter()?;
    Ok(
        crate::agent_run_create_dispatch::declared_targets(client, claim, chapter_id)
            .await?
            .into_iter()
            .filter(|target| {
                storyos_core::listed_target(
                    &target.chapter_id,
                    target.kind,
                    target.extent,
                    chapter_id,
                )
            })
            .map(|target| target.block_text)
            .collect(),
    )
}

/// The loaded facts of the decision request of `run` that continues `chain`.
fn request_facts<'a>(
    claim: &ClaimedAgentRun,
    run: &'a RunPhaseRow,
    chain: &'a summary::PriorChain,
    declared_target_texts: &'a [String],
    compacted_earlier: bool,
) -> CompactionRequestFacts<'a> {
    CompactionRequestFacts {
        model_registration_revision: &run.model_registration_revision,
        budget_bounds: &run.budget_bounds,
        author_message: &run.author_message,
        decision: run.disclosure_request.as_ref(),
        declared_target_texts,
        prior_reported_tokens: chain.reported_tokens,
        held_turns: storyos_core::HeldTurns::of_response(&chain.run_id, &claim.run_id),
        prior_decision_id: chain.decision_id.as_deref(),
        prior_input: chain.prior_input,
        prior_response: chain.prior_response,
        earlier_run_outputs: &chain.earlier_run_outputs,
        unexecuted_call_outputs: &chain.unexecuted_call_outputs,
        decision_position: &run.decision_position,
        compacted_earlier,
    }
}

/// Each compaction record of the Run, in RunStep order.
pub(crate) async fn load_compactions(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<ActiveCompactionInspect>, CreateAgentRunError> {
    let rows = client
        .query(
            "SELECT compaction_id::text, install_state, prior_model_attempt_id::text,
                    prior_manifest_id::text, prior_run_step_id::text,
                    producer_model_attempt_id::text, producer_manifest_id::text,
                    producer_invocation_id::text, producer, mapping_kind, mapping_revision,
                    known_inputs::text, output_text, usage_kind, loss_facts::text,
                    refusal_reason, installed_run_step_id::text,
                    installed_model_invocation_id::text, installed_model_attempt_id::text,
                    preserved_item_ids::text, admission::text, stub_tool_call_ids::text,
                    kept_author_message_ids::text
               FROM storyos.active_context_compactions
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
              ORDER BY decision_position",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(read_error)?;
    rows.iter().map(inspect_row).collect()
}

struct CompactionState {
    compaction_id: String,
    install_state: String,
    input_digest: String,
    prior_model_attempt_id: String,
    output_text: String,
}

/// The compaction record of the RunStep at `decision_position` of the claimed AgentRun.
async fn load_compaction_state(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    decision_position: &str,
) -> Result<Option<CompactionState>, CompleteAgentRunError> {
    let row = client
        .query_opt(
            "SELECT compaction_id::text, install_state, input_digest,
                    prior_model_attempt_id::text, output_text
               FROM storyos.active_context_compactions
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND decision_position = $4::text::numeric",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &decision_position,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(row.map(|row| CompactionState {
        compaction_id: row.get(/*idx*/ 0),
        install_state: row.get(/*idx*/ 1),
        input_digest: row.get(/*idx*/ 2),
        prior_model_attempt_id: row.get(/*idx*/ 3),
        output_text: row.get(/*idx*/ 4),
    }))
}

/// The item identifiers of the stored Model Attempt record `payload`, in item order.
pub(crate) fn item_ids(payload: &serde_json::Value) -> Vec<String> {
    crate::model_attempt_items::stored_items(payload)
        // Stored form: the identifiers go into the `jsonb` column `preserved_item_ids`.
        .filter_map(|item| Some(item.item_id?.stored_form().to_owned()))
        .collect()
}

/// The prior decision Attempt of the Conversation that a compaction summarizes, with the Context
/// Assembly Manifest that its request disclosed.
struct ChainSource {
    model_attempt_id: String,
    manifest_id: String,
    payload: serde_json::Value,
    manifest_payload: serde_json::Value,
}

async fn load_chain_source(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    model_attempt_id: &str,
) -> Result<ChainSource, CompleteAgentRunError> {
    let row = client
        .query_opt(
            "SELECT attempt.payload::text, assembly.context_assembly_manifest_id::text,
                    assembly.payload::text
               FROM storyos.model_attempts AS attempt
               JOIN storyos.context_assembly_manifests AS assembly
                 ON (assembly.owner_user_id, assembly.project_id,
                     assembly.destination_context_manifest_id) =
                    (attempt.owner_user_id, attempt.project_id,
                     attempt.destination_context_manifest_id)
              WHERE attempt.owner_user_id = $1::text::uuid
                AND attempt.project_id = $2::text::uuid
                AND attempt.model_attempt_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &model_attempt_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .ok_or_else(|| unavailable("The prior decision Attempt is missing"))?;
    Ok(ChainSource {
        model_attempt_id: model_attempt_id.to_owned(),
        manifest_id: row.get(/*idx*/ 1),
        payload: parse_json(&row.get::<_, String>(/*idx*/ 0))?,
        manifest_payload: parse_json(&row.get::<_, String>(/*idx*/ 2))?,
    })
}

#[path = "agent_run_compaction_write.rs"]
mod write;
pub(crate) use write::{compaction_refused, mark_installed, source_restricted_now};

#[path = "agent_run_compaction_summary.rs"]
pub(crate) mod summary;

#[path = "agent_run_compaction_stubs.rs"]
mod stubs;

#[path = "agent_run_compaction_messages.rs"]
mod messages;

fn inspect_row(row: &tokio_postgres::Row) -> Result<ActiveCompactionInspect, CreateAgentRunError> {
    let known_inputs = parse_json(&row.get::<_, String>(11)).map_err(read_error)?;
    let loss_facts = parse_json(&row.get::<_, String>(14)).map_err(read_error)?;
    let preserved = parse_json(&row.get::<_, String>(19)).map_err(read_error)?;
    let admission = parse_json(&row.get::<_, String>(20)).map_err(read_error)?;
    let stubs = parse_json(&row.get::<_, String>(21)).map_err(read_error)?;
    let kept = parse_json(&row.get::<_, String>(22)).map_err(read_error)?;
    Ok(ActiveCompactionInspect {
        compaction_id: row.get(0),
        install_state: match row.get::<_, String>(1).as_str() {
            "staged" => ActiveCompactionInstallState::Staged,
            "installed" => ActiveCompactionInstallState::Installed,
            "refused" => ActiveCompactionInstallState::Refused,
            _ => {
                return Err(read_error(std::io::Error::other(
                    "The compaction state is unknown",
                )));
            }
        },
        prior_model_attempt_id: row.get(2),
        prior_manifest_id: row.get(3),
        prior_run_step_id: row.get(4),
        producer_model_attempt_id: row.get(5),
        producer_manifest_id: row.get(6),
        producer_invocation_id: row.get(7),
        producer: row.get(8),
        mapping_kind: match row.get::<_, String>(9).as_str() {
            "host_managed" => ActiveCompactionMappingKind::HostManaged,
            "native" => ActiveCompactionMappingKind::Native,
            _ => {
                return Err(read_error(std::io::Error::other(
                    "The compaction mapping is unknown",
                )));
            }
        },
        mapping_revision: row.get(10),
        known_inputs: parse_known_inputs(&known_inputs)?,
        output_text: row.get(12),
        usage_kind: row.get(13),
        loss_facts: string_array(&loss_facts)?,
        refusal_reason: row.get(15),
        installed_run_step_id: row.get(16),
        installed_model_invocation_id: row.get(17),
        installed_model_attempt_id: row.get(18),
        preserved_item_ids: string_array(&preserved)?,
        admission: admission_from_json(&admission)?,
        stub_tool_call_ids: string_array(&stubs)?,
        kept_author_message_ids: string_array(&kept)?,
    })
}

fn parse_known_inputs(
    value: &serde_json::Value,
) -> Result<Vec<ActiveCompactionKnownInput>, CreateAgentRunError> {
    let items = value
        .as_array()
        .ok_or_else(|| read_error(std::io::Error::other("Compaction inputs are damaged")))?;
    items
        .iter()
        .map(
            |item| match item.get("kind").and_then(serde_json::Value::as_str) {
                Some("model_attempt") => Ok(ActiveCompactionKnownInput::ModelAttempt {
                    id: json_string(item, "id").map_err(read_error)?,
                }),
                Some("manifest") => Ok(ActiveCompactionKnownInput::Manifest {
                    id: json_string(item, "id").map_err(read_error)?,
                }),
                Some("projection") => Ok(ActiveCompactionKnownInput::Projection {
                    source_class: json_string(item, "source_class").map_err(read_error)?,
                    source_version: json_string(item, "source_version").map_err(read_error)?,
                }),
                _ => Err(read_error(std::io::Error::other(
                    "A compaction input kind is unknown",
                ))),
            },
        )
        .collect()
}

fn string_array(value: &serde_json::Value) -> Result<Vec<String>, CreateAgentRunError> {
    value
        .as_array()
        .ok_or_else(|| read_error(std::io::Error::other("A compaction list is damaged")))?
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::to_owned)
                .ok_or_else(|| read_error(std::io::Error::other("A compaction list is damaged")))
        })
        .collect()
}

fn admission_from_json(
    value: &serde_json::Value,
) -> Result<AgentRunContinuationAdmission, CreateAgentRunError> {
    Ok(AgentRunContinuationAdmission {
        processing_destination_identity: json_string(value, "processing_destination_identity")
            .map_err(read_error)?,
        evidence_revision: json_string(value, "evidence_revision").map_err(read_error)?,
        model_registration_revision: json_string(value, "model_registration_revision")
            .map_err(read_error)?,
        adapter_mapping: json_string(value, "adapter_mapping").map_err(read_error)?,
        project_model_use_binding_revision: json_string(
            value,
            "project_model_use_binding_revision",
        )
        .map_err(read_error)?,
        external_compatibility_decision: json_string(value, "external_compatibility_decision")
            .map_err(read_error)?,
    })
}

fn json_string(value: &serde_json::Value, field: &str) -> Result<String, CompleteAgentRunError> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| unavailable("A compaction field is missing"))
}

fn parse_json(value: &str) -> Result<serde_json::Value, CompleteAgentRunError> {
    serde_json::from_str(value).map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))
}

fn unavailable(message: &str) -> CompleteAgentRunError {
    CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(message)))
}

#[cfg(test)]
#[path = "agent_run_compaction_step_tests.rs"]
mod step_tests;

#[cfg(test)]
#[path = "agent_run_compaction_repeat_tests.rs"]
mod repeat_tests;

#[cfg(test)]
#[path = "agent_run_compaction_stub_tests.rs"]
mod stub_tests;

#[cfg(test)]
#[path = "agent_run_compaction_messages_tests.rs"]
mod messages_tests;

#[cfg(test)]
#[path = "agent_run_compaction_estimate_tests.rs"]
mod estimate_tests;
