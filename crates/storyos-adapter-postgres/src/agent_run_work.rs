use storyos_application::{
    AgentRunWorkStore, ClaimedAgentRun, CommittedCancellation, CompleteAgentRun,
    CompleteAgentRunError, DestinationRequest, DispatchClaim, ProjectId, ProjectReadError,
    ProjectScope, RequestAttempt, UserId,
};
use storyos_core::{
    AgentRunKind, AgentRunStatus, AssistanceAvailability, AttemptPhase, BudgetBounds,
    CreateAdmission as CoreCreateAdmission, CreateAdmissionFacts, ModelAdapter, RouteFacts,
    RunWorkFacts, RunWorkPhase, RuntimeQualification, run_work_phase,
};

use crate::agent_run_compaction::CompactionAdvance;
use crate::agent_run_create_dispatch::PriorContext;
use crate::model_attempt_record::ModelAttemptRecord;

use super::*;
use crate::update_project_assistance::read_assistance_record;

impl AgentRunWorkStore for PostgresProjectReader {
    async fn claim_next_agent_run(
        &self,
        adapters: &[ModelAdapter],
    ) -> Result<Option<ClaimedAgentRun>, ProjectReadError> {
        self.require_release1_storage_activation_proof()
            .await
            .map_err(ProjectReadError::unavailable)?;
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        crate::export_work::set_worker_scope(&transaction).await?;
        let lease_seconds = i64::try_from(self.readable_export_lease_ttl.as_secs())
            .map_err(ProjectReadError::unavailable)?;
        let model_kinds = adapters
            .iter()
            .map(|adapter| adapter.kind())
            .collect::<Vec<_>>();
        let claimed = claim_agent_run_row(&transaction, lease_seconds, &model_kinds).await?;
        if let Some(claim) = &claimed {
            end_subrun_claims(&transaction, claim).await?;
        }
        transaction.commit().await.map_err(read_error)?;
        Ok(claimed)
    }
}

/// A new claim of a parent Run moves the fence of each of its claimed Subruns in its Project scope.
/// Thus the Subrun work of an earlier claim of the parent stops (ADR 0103).
async fn end_subrun_claims(
    transaction: &crate::statement_cache::Transaction<'_>,
    claim: &ClaimedAgentRun,
) -> Result<(), ProjectReadError> {
    let scope = &claim.project_scope;
    transaction
        .execute(
            "SELECT set_config('storyos.scope_mode', '', true),
                    set_config('storyos.user_id', $1, true),
                    set_config('storyos.owner_user_id', $1, true),
                    set_config('storyos.project_id', $2, true)",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(read_error)?;
    transaction
        .execute(
            "UPDATE storyos.agent_runs AS subrun
                SET claim_generation = subrun.claim_generation + 1,
                    fence_token = subrun.claim_generation + 1
               FROM storyos.subrun_requests AS request
              WHERE request.parent_run_id = $1::text::uuid
                AND subrun.run_id = request.subrun_run_id AND subrun.status = 'claimed'",
            &[&claim.run_id],
        )
        .await
        .map(|_| ())
        .map_err(read_error)
}

pub(crate) enum WorkPhase {
    Done(CompleteAgentRun),
    Hold(&'static str),
    Dispatch(Box<DestinationRequest>),
    Abort(CommittedCancellation),
    /// The durable Decision has unresolved ToolCalls for the Tool Gateway.
    ToolCalls,
    /// A background Run is between two RunSteps at this position, before the request of the
    /// next RunStep. It gives its claim back when a Run of the author is queued.
    BetweenSteps(u64),
}

/// Claims the next AgentRun whose Model Registration binds one of `model_kinds`. The Worker claims
/// only a Run of a dispatched kind or a cancelled Run with a wake-up, and a Run of the author
/// before background work, so ordinary writing does not wait for a capture (ADR 0094).
async fn claim_agent_run_row(
    transaction: &crate::statement_cache::Transaction<'_>,
    lease_seconds: i64,
    model_kinds: &[&str],
) -> Result<Option<ClaimedAgentRun>, ProjectReadError> {
    let run_kinds = AgentRunKind::DISPATCHED.map(AgentRunKind::name);
    let claimed = transaction
        .query_opt(
            "WITH next_work AS (
               SELECT run.owner_user_id, run.project_id, run.run_id
                 FROM storyos.agent_runs AS run
                 JOIN storyos.model_registration_revisions AS registration
                   ON registration.model_registration_revision = run.model_registration_revision
                WHERE registration.model_kind = ANY($2::text[])
                  -- The Worker selects a cancelled Subrun only for the duties of a cancelled
                  -- Run (ADR 0103).
                  AND (run.run_kind = ANY($3::text[]) OR run.status = 'cancelled')
                  AND (run.status = 'queued'
                   OR (
                     run.status = 'claimed'
                     AND run.claim_generation > 0
                     AND run.lease_expires_at IS NOT NULL
                     AND run.lease_expires_at <= clock_timestamp()
                   )
                   OR (
                     run.status = 'cancelled'
                     AND run.wakeup_pending
                     AND (run.lease_expires_at IS NULL
                          OR run.lease_expires_at <= clock_timestamp())
                   ))
                ORDER BY run.status = 'cancelled', run.run_kind <> $4, run.run_id
                FOR UPDATE OF run SKIP LOCKED
                LIMIT 1
             )
             UPDATE storyos.agent_runs AS run
                SET claim_generation = run.claim_generation + 1,
                    fence_token = run.claim_generation + 1,
                    lease_expires_at = clock_timestamp()
                      + ($1::bigint * interval '1 second'),
                    wakeup_pending = run.status = 'cancelled' AND run.wakeup_pending,
                    status = CASE WHEN run.status = 'cancelled' THEN 'cancelled' ELSE 'claimed' END
               FROM next_work
              WHERE run.owner_user_id = next_work.owner_user_id
                AND run.project_id = next_work.project_id
                AND run.run_id = next_work.run_id
          RETURNING run.owner_user_id::text,
                    run.project_id::text,
                    run.run_id::text,
                    run.fence_token",
            &[
                &lease_seconds,
                &model_kinds,
                &run_kinds.as_slice(),
                &AgentRunKind::Author.name(),
            ],
        )
        .await
        .map_err(read_error)?;
    Ok(claimed.map(|row| ClaimedAgentRun {
        project_scope: ProjectScope::new(
            UserId::new(row.get::<_, String>(0)),
            ProjectId::new(row.get::<_, String>(1)),
        ),
        run_id: row.get(2),
        fence_token: row.get(3),
    }))
}

pub(crate) struct RunPhaseRow {
    pub status: String,
    pub kind: AgentRunKind,
    /// The current author message. A background Run has none, so it is empty.
    pub author_message: String,
    /// The Chapter and the Project Conversation of a Run of the author. A background Run has
    /// neither (ADR 0094).
    pub chapter_id: Option<String>,
    pub conversation_id: Option<String>,
    pub sufficiency: String,
    pub assembly_manifest_id: String,
    pub destination_manifest_id: Option<String>,
    pub attempt_id: Option<String>,
    pub decision_id: Option<String>,
    pub continuation_id: Option<String>,
    pub attempt_payload: Option<String>,
    pub decision_position: String,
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

impl RunPhaseRow {
    /// The Chapter of a Run of the author. No step of background work reads it.
    pub(crate) fn chapter(&self) -> Result<&str, CompleteAgentRunError> {
        self.chapter_id
            .as_deref()
            .ok_or_else(|| author_only("The Chapter"))
    }

    /// The Project Conversation of a Run of the author. No step of background work reads it.
    pub(crate) fn conversation(&self) -> Result<&str, CompleteAgentRunError> {
        self.conversation_id
            .as_deref()
            .ok_or_else(|| author_only("The Project Conversation"))
    }

    /// A requeued Run has given back this claim, like a settled Run.
    pub(crate) fn settled(&self) -> bool {
        matches!(
            self.status.as_str(),
            "queued" | "completed" | "waiting" | "refused" | "paused" | "cancelled"
        )
    }
}

/// Locks the fenced AgentRun row with its active decision Context Assembly and Model Attempt.
/// When a compaction committed the Context Assembly of the later request, that one is active.
/// The claim of a Subrun is valid only while the claim of its parent Run has its lease. Thus a
/// pause, a cancellation, or a lost lease of the parent stops the Subrun work, and the stopped
/// work records no response. A cancelled Subrun keeps its claim for the duties of a cancelled Run
/// (ADR 0103).
pub(crate) async fn load_run_phase(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<RunPhaseRow, CompleteAgentRunError> {
    let Some(row) = client
        .query_opt(
            // The current author message is the one `author_instruction` item that is not an
            // earlier author message of a later request (ADR 0093) and not a message of
            // an earlier turn (ADR 0102).
            "SELECT run.status, COALESCE((SELECT item->>'content' FROM jsonb_array_elements(assembly.payload->'selected') AS item WHERE item->>'source_class'='author_instruction'
                      AND NOT COALESCE(assembly.payload #> '{operation_requirement,earlier_author_messages}', '[]') @> jsonb_build_array(jsonb_build_object('message_id', item->'source_version'))
                      AND NOT COALESCE(assembly.payload #> '{operation_requirement,earlier_turns,sources}', '[]') @> jsonb_build_array(jsonb_build_object('message_id', item->'source_version'))),run.author_message,'') AS author_message,
                    run.run_kind,
                    run.chapter_id::text AS chapter_id, run.conversation_id::text AS conversation_id,
                    assembly.sufficiency, assembly.context_assembly_manifest_id::text AS assembly_manifest_id,
                    assembly.destination_context_manifest_id::text AS destination_manifest_id,
                    attempt.model_attempt_id::text AS attempt_id, attempt.decision_id::text AS decision_id,
                    attempt.continuation_binding_id::text AS continuation_id,
                    attempt.payload::text AS attempt_payload,
                    run.active_decision_position::text AS decision_position,
                    assembly.payload::text AS assembly_payload,
                    run.model_registration_revision::text AS model_registration_revision,
                    run.project_model_use_binding_revision::text AS binding_revision,
                    EXISTS (
                      SELECT 1
                        FROM storyos.model_registration_revisions AS registration
                        JOIN storyos.model_registration_heads AS head
                          ON head.model_kind = registration.model_kind
                       WHERE registration.model_registration_revision =
                               run.model_registration_revision
                         AND head.model_registration_revision = run.model_registration_revision
                    ) AS registration_current,
                    binding.budget_bounds,
                    run.owner_user_id::text AS owner_user_id, run.project_id::text AS project_id,
                    destination_grant.grant_id::text AS grant_id, destination_grant.grant_scope,
                    destination_grant.processing_destination_identity::text AS grant_identity,
                    binding.processing_destination_identity::text AS binding_identity,
                    assembly.manifest_role = 'later_request' AS later_request
               FROM storyos.agent_runs AS run
               LEFT JOIN storyos.project_external_use_binding_revisions AS binding
                 ON (binding.owner_user_id, binding.project_id,
                     binding.project_model_use_binding_revision) =
                    (run.owner_user_id, run.project_id, run.project_model_use_binding_revision)
               LEFT JOIN storyos.project_destination_grants AS destination_grant
                 ON (destination_grant.owner_user_id, destination_grant.project_id,
                     destination_grant.grant_id) =
                    (run.owner_user_id, run.project_id, run.grant_id)
                AND destination_grant.grant_id = binding.grant_id
               JOIN LATERAL (
                 SELECT * FROM storyos.context_assembly_manifests AS active
                  WHERE (active.owner_user_id, active.project_id, active.run_id) =
                        (run.owner_user_id, run.project_id, run.run_id)
                    AND active.manifest_role IN ('decision', 'later_request')
                    AND active.decision_position = run.active_decision_position
                    AND NOT (active.manifest_role = 'later_request' AND EXISTS (
                      SELECT 1 FROM storyos.active_context_compactions AS refused
                       WHERE (refused.owner_user_id, refused.project_id, refused.run_id) =
                             (run.owner_user_id, run.project_id, run.run_id)
                         AND refused.decision_position = run.active_decision_position
                         AND refused.install_state = 'refused'))
                  ORDER BY active.manifest_role = 'later_request' DESC
                  LIMIT 1
               ) AS assembly ON true
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision' AND attempt.decision_position=run.active_decision_position
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid
                AND run.fence_token = $4
                AND (run.run_kind <> 'subrun' OR run.status = 'cancelled' OR EXISTS (
                  SELECT 1 FROM storyos.subrun_requests AS request
                    JOIN storyos.agent_runs AS parent
                      ON (parent.owner_user_id, parent.project_id, parent.run_id) =
                         (request.owner_user_id, request.project_id, request.parent_run_id)
                   WHERE (request.owner_user_id, request.project_id, request.subrun_run_id) =
                         (run.owner_user_id, run.project_id, run.run_id)
                     AND parent.status = 'claimed'
                     AND parent.lease_expires_at > clock_timestamp()))
              FOR UPDATE OF run",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &claim.fence_token,
            ],
        )
        .await
        .map_err(complete_unavailable)?
    else {
        return Err(CompleteAgentRunError::StaleFence);
    };
    let assembly_payload: String = row.get("assembly_payload");
    Ok(RunPhaseRow {
        status: row.get("status"),
        kind: AgentRunKind::parse(row.get("run_kind")).ok_or_else(|| {
            CompleteAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The Run kind is unknown",
            )))
        })?,
        author_message: row.get("author_message"),
        chapter_id: row.get("chapter_id"),
        conversation_id: row.get("conversation_id"),
        sufficiency: row.get("sufficiency"),
        assembly_manifest_id: row.get("assembly_manifest_id"),
        destination_manifest_id: row.get("destination_manifest_id"),
        attempt_id: row.get("attempt_id"),
        decision_id: row.get("decision_id"),
        continuation_id: row.get("continuation_id"),
        attempt_payload: row.get("attempt_payload"),
        decision_position: row.get("decision_position"),
        model_registration_revision: row.get("model_registration_revision"),
        binding_revision: row.get("binding_revision"),
        registration_current: row.get("registration_current"),
        budget_bounds: row.get("budget_bounds"),
        owner_user_id: row.get("owner_user_id"),
        project_id: row.get("project_id"),
        grant_id: row.get("grant_id"),
        grant_scope: row.get("grant_scope"),
        grant_identity: row.get("grant_identity"),
        binding_identity: row.get("binding_identity"),
        later_request: row.get("later_request"),
        disclosure_request: serde_json::from_str(&assembly_payload)
            .ok()
            .as_ref()
            .and_then(storyos_core::decode_assembly_record),
        assembly_payload,
    })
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

/// Settles one work phase of the claimed Run. `checked_step`: the RunStep position at which the
/// claim already checked the queue of the author.
pub(crate) async fn settle_one_phase(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    lease_seconds: i64,
    checked_step: Option<u64>,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let run = load_run_phase(client, claim).await?;
    let attempt = ModelAttemptRecord::decode(run.attempt_payload.as_deref())
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let phase = match run_work_phase(&work_facts(&run, &attempt, checked_step)?) {
        RunWorkPhase::Cancelled(duties) => {
            return crate::agent_run_recovery::settle_cancelled(
                client,
                claim,
                &run,
                &attempt.payload,
                duties,
            )
            .await;
        }
        RunWorkPhase::Settled => return Ok(WorkPhase::Done(CompleteAgentRun::AlreadySettled)),
        RunWorkPhase::BetweenSteps(position) => return Ok(WorkPhase::BetweenSteps(position)),
        RunWorkPhase::BeforeRequest => {
            return before_request(client, claim, run, lease_seconds).await;
        }
        RunWorkPhase::Attempt(phase) => phase,
    };
    let assistance = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let assembly: serde_json::Value = serde_json::from_str(&run.assembly_payload)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    match phase {
        AttemptPhase::DestinationManifestMissing => {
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
                &attempt.payload,
                subjects,
                assistance.as_ref(),
            )
            .await
        }
        AttemptPhase::ClaimedCreate => {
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
            crate::agent_run_tool_dispatch::advance(client, claim, &run).await
        }
        AttemptPhase::BindContinuation => {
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
        AttemptPhase::Complete => complete(client, claim).await,
    }
}

/// The facts of the row of `run` and of its stored Model Attempt record that select its phase.
fn work_facts(
    run: &RunPhaseRow,
    attempt: &ModelAttemptRecord,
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
        destination_manifest: run.destination_manifest_id.is_some(),
        decision: run.decision_id.is_some(),
        continuation_binding: run.continuation_id.is_some(),
        record: attempt.facts,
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

/// The work before the request of a RunStep with no Attempt. Each step reads or writes the
/// database, and the next step reads its result.
async fn before_request(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: RunPhaseRow,
    lease_seconds: i64,
) -> Result<WorkPhase, CompleteAgentRunError> {
    if crate::agent_run_steering::advance_before_request(
        client,
        claim,
        &run.decision_position,
        lease_seconds,
    )
    .await?
    {
        return Ok(WorkPhase::Hold("steering"));
    }
    let assistance = read_assistance_record(client, &claim.project_scope)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    // Compaction occurs before the decision request of each RunStep of the AgentRun, when
    // the mapping of the pinned Registration compacts (ADR 0055, ADR 0093).
    let compacted = if run
        .kind
        .compacts_before_decision(&run.model_registration_revision)
    {
        match crate::agent_run_compaction::advance_active_compaction(client, claim, &run).await? {
            CompactionAdvance::Dispatch(request) => return Ok(WorkPhase::Dispatch(request)),
            CompactionAdvance::TooLong => {
                update_run(
                    client,
                    claim,
                    "refused",
                    Some(&serde_json::json!({
                        "kind": "execution_refused",
                        "capability": "conversation_too_long"
                    })),
                    /*clear_lease*/ true,
                )
                .await?;
                return Ok(WorkPhase::Done(CompleteAgentRun::Settled));
            }
            CompactionAdvance::Decide { later_request } => later_request,
        }
    } else {
        false
    };
    // An install commits the Context Assembly of the later request, and a refusal after it
    // leaves the decision Context Assembly. Read the active one again.
    let run = if compacted != run.later_request {
        load_run_phase(client, claim).await?
    } else {
        run
    };
    // The check below and the request read the calls of the function outputs of one load. A
    // request of a Run of the author loads them after its admission.
    let calls = match (run.disclosure_request.as_ref()).filter(|_| run.kind.checks_full_request()) {
        Some(record) => {
            Some(crate::agent_run_output_calls::output_calls(client, claim, record).await?)
        }
        None => None,
    };
    // A background Run does not compact, so its full request must fit (ADR 0056).
    if let (Some(record), Some(calls)) = (run.disclosure_request.as_ref(), calls.as_deref())
        && run.kind.full_request_too_long(
            &run.model_registration_revision,
            &run.budget_bounds,
            record,
            calls,
        )
    {
        let refusal = serde_json::json!({
            "kind": "execution_refused",
            "capability": "conversation_too_long"
        });
        update_run(
            client,
            claim,
            "refused",
            Some(&refusal),
            /*clear_lease*/ true,
        )
        .await?;
        return Ok(WorkPhase::Done(CompleteAgentRun::Settled));
    }
    let record: serde_json::Value = serde_json::from_str(&run.assembly_payload)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(
        match admit_create(client, claim, &run, assistance.as_ref()).await? {
            CreateAdmission::Settled => WorkPhase::Done(CompleteAgentRun::Settled),
            CreateAdmission::Dispatch { rebuild, .. } => {
                WorkPhase::Dispatch(Box::new(DestinationRequest::Create(
                    crate::agent_run_create_dispatch::create_request(
                        client,
                        claim,
                        &run,
                        &record,
                        RequestAttempt::New,
                        match rebuild {
                            _ if run.later_request => PriorContext::Summary,
                            Some(_) => PriorContext::Rebuild,
                            None => PriorContext::Continue,
                        },
                        calls,
                    )
                    .await?,
                )))
            }
        },
    )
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
    // A capture or a pass that the Run ends before an output call settled gets its outcome in the
    // same transaction (ADR 0094, ADR 0101). A stale fence changes nothing.
    if updated == 1 {
        let end = storyos_core::CaptureRunEnd::Status { status, reason };
        crate::memory_capture::settle_end(client, claim, end).await?;
        crate::memory_consolidation::settle_end(client, claim, end).await?;
        crate::intent_pass::settle_end(client, claim, end).await?;
        if status == "completed" {
            crate::memory_work_schedule::mark_conversation_due(client, claim).await?;
            crate::chapter_capture_schedule::release_held(client, claim).await?;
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
