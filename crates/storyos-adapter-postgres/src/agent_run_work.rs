use storyos_application::{
    ClaimedAgentRun, CommittedCancellation, CompleteAgentRun, CompleteAgentRunError,
    DestinationRequest, DispatchClaim, RequestAttempt,
};
use storyos_core::{
    AgentRunKind, AgentRunStatus, AssistanceAvailability, AttemptPhase, AttemptRecordFacts,
    BudgetBounds, CreateAdmission as CoreCreateAdmission, CreateAdmissionFacts, RouteFacts,
    RunWorkFacts, RunWorkPhase, RuntimeQualification, run_work_phase,
};

use crate::agent_run_create_dispatch::PriorContext;
use crate::model_attempt_record::ModelAttemptRecord;

use crate::update_project_assistance::read_assistance_record;

#[path = "agent_run_phase_lock.rs"]
mod phase_lock;
pub(crate) use phase_lock::{load_run_phase, lock_run};

pub(crate) enum WorkPhase {
    Done(CompleteAgentRun),
    Hold(&'static str),
    Dispatch(Box<DestinationRequest>),
    Abort(CommittedCancellation),
    /// The durable Decision has unresolved ToolCalls for the Tool Gateway.
    ToolCalls,
    /// This background Run has no Attempt at this position. It can give its claim back
    /// before a new request, also at position zero.
    BetweenSteps(u64),
}

/// A locked Run without its stored records.
pub(crate) struct LockedRun {
    pub status: String,
    pub kind: AgentRunKind,
    /// The current author message. A background Run has none, so it is empty.
    pub author_message: String,
    /// The Chapter of a Run of the author. A background Run has none (ADR 0094).
    pub chapter_id: Option<String>,
    pub decision_position: String,
}

/// A locked Run with its active request record and its Attempt payload.
pub(crate) struct RunPhaseRow {
    pub locked: LockedRun,
    /// The Project Conversation of a Run of the author. A background Run has none (ADR 0094).
    pub conversation_id: Option<String>,
    pub sufficiency: String,
    pub assembly_manifest_id: String,
    pub destination_manifest_id: Option<String>,
    pub attempt_id: Option<String>,
    pub decision_id: Option<String>,
    pub continuation_id: Option<String>,
    pub attempt_payload: Option<String>,
    pub assembly_payload: String,
    pub model_registration_revision: String,
    pub binding_revision: String,
    pub registration_current: bool,
    pub budget_bounds: String,
    pub owner_user_id: String,
    pub project_id: String,
    pub grant_id: Option<String>,
    pub grant_scope: Option<String>,
    pub grant_identity: Option<String>,
    pub binding_identity: Option<String>,
    /// Whether the active Context Assembly is the one of the later request of a compaction.
    pub later_request: bool,
    /// The decoded decision Context Assembly, or `None` when it does not decode.
    pub disclosure_request: Option<storyos_core::CurrentPassageAssemblyRecord>,
}

impl std::ops::Deref for RunPhaseRow {
    type Target = LockedRun;

    fn deref(&self) -> &LockedRun {
        &self.locked
    }
}

impl RunPhaseRow {
    /// The Project Conversation of a Run of the author. No step of background work reads it.
    pub(crate) fn conversation(&self) -> Result<&str, CompleteAgentRunError> {
        self.conversation_id
            .as_deref()
            .ok_or_else(|| author_only("The Project Conversation"))
    }
}

impl LockedRun {
    /// The Chapter of a Run of the author. No step of background work reads it.
    pub(crate) fn chapter(&self) -> Result<&str, CompleteAgentRunError> {
        self.chapter_id
            .as_deref()
            .ok_or_else(|| author_only("The Chapter"))
    }

    /// A requeued Run has given back this claim, like a settled Run.
    pub(crate) fn settled(&self) -> bool {
        matches!(
            self.status.as_str(),
            "queued" | "completed" | "waiting" | "refused" | "paused" | "cancelled"
        )
    }
}

pub(crate) enum CreateAdmission {
    Settled,
    /// The request can go out. `exposure_digest` is the digest of the Tool Exposure that this
    /// admission computed with the current authority.
    Dispatch {
        rebuild: Option<Box<crate::agent_run_expiry::RebuildDispatch>>,
        exposure_digest: String,
    },
}

/// The route that `run` pinned, compared with the current assistance record of its Project.
pub(crate) fn route_facts<'a>(
    run: &'a RunPhaseRow,
    assistance: Option<&storyos_application::ProjectAssistanceRecord>,
) -> RouteFacts<'a> {
    RouteFacts {
        model_registration_revision: &run.model_registration_revision,
        binding_current: assistance.is_some_and(|record| {
            record.project_model_use_binding_revision == run.binding_revision
        }),
        registration_current: run.registration_current,
        qualification: assistance.map_or(RuntimeQualification::Pending, |record| {
            record.runtime_qualification
        }),
        budget_bounds: BudgetBounds::parse(&run.budget_bounds).unwrap_or(BudgetBounds::Unqualified),
        grant: grant_facts(run),
    }
}

fn grant_facts(run: &RunPhaseRow) -> storyos_core::GrantFacts<'_> {
    storyos_core::GrantFacts {
        owner_user_id: &run.owner_user_id,
        project_id: &run.project_id,
        grant_scope: run.grant_scope.as_deref(),
        grant_identity: run.grant_identity.as_deref(),
        binding_identity: run.binding_identity.as_deref(),
        request: run.disclosure_request.as_ref(),
    }
}

/// Whether the scope of the grant that `run` pinned covers its disclosure (ADR 0051).
pub(crate) fn grant_admitted(run: &RunPhaseRow) -> bool {
    storyos_core::admit_disclosure(&grant_facts(run)).is_ok()
}

/// Refuses a blocked or capability request before dispatch, or admits one new Model Attempt.
pub(crate) async fn admit_create(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
    assistance: Option<&storyos_application::ProjectAssistanceRecord>,
) -> Result<CreateAdmission, CompleteAgentRunError> {
    let exposure_digest = crate::agent_run_tool_exposure::tool_exposure(client, claim, run)
        .await?
        .digest();
    let rebuild = match crate::agent_run_expiry::plan_expiry_rebuild(
        client,
        claim,
        run,
        assistance,
        &exposure_digest,
    )
    .await?
    {
        crate::agent_run_expiry::ExpiryAdmission::Settled => return Ok(CreateAdmission::Settled),
        crate::agent_run_expiry::ExpiryAdmission::Dispatch(rebuild) => rebuild,
    };
    let admission = storyos_core::admit_create(&CreateAdmissionFacts {
        author_message: &run.author_message,
        context_complete: run.sufficiency == "complete",
        assistance_available: matches!(
            assistance.map(|record| record.availability),
            Some(AssistanceAvailability::Available)
        ),
        route: route_facts(run, assistance),
    });
    let capability = match admission {
        CoreCreateAdmission::Dispatch => {
            return Ok(CreateAdmission::Dispatch {
                rebuild,
                exposure_digest,
            });
        }
        CoreCreateAdmission::Refuse(capability) => capability,
    };
    update_run(
        client,
        claim,
        "refused",
        Some(&serde_json::json!({"kind": "execution_refused", "capability": capability})),
        /*clear_lease*/ true,
    )
    .await?;
    Ok(CreateAdmission::Settled)
}

/// The claimed Run, the decode of its stored Model Attempt record, and its work phase.
pub(crate) struct ClaimedRunPhase {
    run: RunPhaseRow,
    /// The decode of the record. Only a phase that reads the record returns its error, at the
    /// step where it reads the record.
    attempt: Result<ModelAttemptRecord, serde_json::Error>,
    phase: RunWorkPhase,
}

/// Locks the fenced Run and selects its work phase. `checked_step`: the RunStep position at which
/// the claim already checked for work of the author.
pub(crate) async fn load_work_phase(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    checked_step: Option<u64>,
) -> Result<ClaimedRunPhase, CompleteAgentRunError> {
    let run = load_run_phase(client, claim).await?;
    let attempt = ModelAttemptRecord::decode(run.attempt_payload.as_deref());
    let record = ModelAttemptRecord::facts_of(&attempt);
    let phase = run_work_phase(&work_facts(&run, record, checked_step)?);
    Ok(ClaimedRunPhase {
        run,
        attempt,
        phase,
    })
}

/// Settles the work phase of the claimed Run that `load_work_phase` selected in the same
/// transaction.
pub(crate) async fn settle_one_phase(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    lease_seconds: i64,
    selected: ClaimedRunPhase,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let ClaimedRunPhase {
        run,
        attempt,
        phase,
    } = selected;
    let phase = match phase {
        RunWorkPhase::Cancelled(duties) => {
            return crate::agent_run_recovery::settle_cancelled(
                client,
                claim,
                &run,
                &decoded(attempt)?.payload,
                duties,
            )
            .await;
        }
        RunWorkPhase::Settled => return Ok(WorkPhase::Done(CompleteAgentRun::AlreadySettled)),
        RunWorkPhase::BetweenSteps(position) => return Ok(WorkPhase::BetweenSteps(position)),
        RunWorkPhase::BeforeRequest => {
            return crate::agent_run_before_request::before_request(
                client,
                claim,
                run,
                lease_seconds,
            )
            .await;
        }
        RunWorkPhase::Attempt(phase) => phase,
    };
    let assistance = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let assembly: serde_json::Value = serde_json::from_str(&run.assembly_payload)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    match phase {
        AttemptPhase::DestinationContextManifestMissing => {
            Err(CompleteAgentRunError::Unavailable(Box::new(
                std::io::Error::other("The Destination Manifest is missing after dispatch claim"),
            )))
        }
        // A retrieved original result that settled the decision continues like a Create result.
        AttemptPhase::Recovery(subjects) => {
            crate::agent_run_recovery::advance(
                client,
                claim,
                &run,
                &decoded(attempt)?.payload,
                subjects,
                assistance.as_ref(),
            )
            .await
        }
        AttemptPhase::ClaimedCreate => {
            decoded(attempt)?;
            Ok(WorkPhase::Dispatch(Box::new(DestinationRequest::Create(
                crate::agent_run_create_dispatch::create_request(
                    client,
                    claim,
                    &run,
                    &assembly,
                    RequestAttempt::Claimed(DispatchClaim {
                        model_attempt_id: attempt_id(&run)?,
                    }),
                    PriorContext::Continue,
                    /*calls*/ None,
                )
                .await?,
            ))))
        }
        AttemptPhase::ToolCalls => {
            decoded(attempt)?;
            crate::agent_run_tool_dispatch::advance(client, claim, &run).await
        }
        AttemptPhase::BindContinuation => {
            let attempt = decoded(attempt)?;
            crate::agent_run_continuation::bind_produced_continuation(
                client,
                claim,
                &attempt_id(&run)?,
                &attempt.payload,
                &attempt.payload,
            )
            .await?;
            complete(client, claim).await
        }
        AttemptPhase::Complete => {
            decoded(attempt)?;
            complete(client, claim).await
        }
    }
}

/// The decoded record, or its decode error.
fn decoded(
    attempt: Result<ModelAttemptRecord, serde_json::Error>,
) -> Result<ModelAttemptRecord, CompleteAgentRunError> {
    attempt.map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))
}

/// The facts of the row of `run` and of its stored Model Attempt record that select its phase.
fn work_facts(
    run: &RunPhaseRow,
    record: AttemptRecordFacts,
    checked_step: Option<u64>,
) -> Result<RunWorkFacts, CompleteAgentRunError> {
    let unavailable = |message: &'static str| {
        CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(message)))
    };
    Ok(RunWorkFacts {
        status: AgentRunStatus::parse(&run.status)
            .ok_or_else(|| unavailable("The AgentRun status is unknown"))?,
        kind: run.kind,
        // The column has a CHECK for the range of `u64`.
        decision_position: run
            .decision_position
            .parse()
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?,
        checked_step,
        attempt: run.attempt_id.is_some(),
        destination_context_manifest: run.destination_manifest_id.is_some(),
        decision: run.decision_id.is_some(),
        continuation_binding: run.continuation_id.is_some(),
        record,
    })
}

/// The decision Model Attempt of the active RunStep, which a phase of an Attempt has.
fn attempt_id(run: &RunPhaseRow) -> Result<String, CompleteAgentRunError> {
    run.attempt_id.clone().ok_or_else(|| {
        CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "The Model Attempt is missing",
        )))
    })
}

pub(crate) async fn complete(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<WorkPhase, CompleteAgentRunError> {
    update_run(
        client,
        claim,
        "completed",
        /*settlement*/ None,
        /*clear_lease*/ true,
    )
    .await?;
    Ok(WorkPhase::Done(CompleteAgentRun::Settled))
}

pub(crate) async fn update_run(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    status: &str,
    settlement: Option<&serde_json::Value>,
    clear_lease: bool,
) -> Result<(), CompleteAgentRunError> {
    let reason = settlement.and_then(|value| {
        ["capability", "reason"]
            .into_iter()
            .find_map(|key| value.get(key).and_then(serde_json::Value::as_str))
    });
    let text = settlement.map(ToString::to_string);
    let updated = client
        .execute(
            "UPDATE storyos.agent_runs
                SET status = $4::text,
                    settlement = COALESCE($5::text::jsonb, settlement),
                    lease_expires_at = CASE WHEN $6 THEN NULL ELSE lease_expires_at END,
                    wakeup_pending = false
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND fence_token = $7",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &status,
                &text,
                &clear_lease,
                &claim.fence_token,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    // Only a Worker that gives back its claim writes "queued". Its decision
    // transaction released the row lock before this update.
    if status == "queued" && updated == 0 {
        return Err(CompleteAgentRunError::StaleFence);
    }
    // A capture or a pass that the Run ends before an output call settled gets its outcome in the
    // same transaction (ADR 0094, ADR 0101). A stale fence changes nothing.
    if updated == 1 {
        let end = storyos_core::CaptureRunEnd::Status { status, reason };
        crate::memory_capture::settle_end(client, claim, end).await?;
        crate::memory_consolidation::settle_end(client, claim, end).await?;
        crate::intent_pass::settle_end(client, claim, end).await?;
        let scope = &claim.project_scope;
        if status == "completed" {
            crate::memory_work_due::mark_conversation_due(client, scope, &claim.run_id)
                .await
                .map_err(complete_unavailable)?;
            crate::chapter_capture_schedule::release_held(client, claim).await?;
        } else if matches!(status, "failed" | "refused" | "cancelled") {
            crate::memory_work_due::mark_empty_conversation_due(client, scope, &claim.run_id)
                .await
                .map_err(complete_unavailable)?;
        }
    }
    Ok(())
}

pub(crate) async fn hold_if_requested(kind: &str) {
    let key = match kind {
        "decision" => "STORYOS_TEST_FAKE_DECISION_HOLD_PATH",
        "successor_fence" => "STORYOS_TEST_FAKE_SUCCESSOR_FENCE_HOLD_PATH",
        "successor_late" => "STORYOS_TEST_FAKE_SUCCESSOR_LATE_HOLD_PATH",
        _ => return,
    };
    let Ok(path) = std::env::var(key) else {
        return;
    };
    let path = std::path::PathBuf::from(path);
    if !path.exists() {
        return;
    }
    while path.exists() {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
}

/// The error of a read that only a Run of the author has.
fn author_only(fact: &str) -> CompleteAgentRunError {
    CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(format!(
        "{fact} is a fact of a Run of the author"
    ))))
}

/// The error of a step of the work of a Run that the store cannot do.
pub(crate) fn complete_unavailable(
    error: impl std::error::Error + Send + Sync + 'static,
) -> CompleteAgentRunError {
    CompleteAgentRunError::Unavailable(Box::new(error))
}
