//! The work before the request of a RunStep with no Model Attempt.

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRun, CompleteAgentRunError, DestinationRequest, RequestAttempt,
};

use crate::agent_run_compaction::CompactionAdvance;
use crate::agent_run_create_dispatch::PriorContext;
use crate::agent_run_work::{
    CreateAdmission, RunPhaseRow, WorkPhase, admit_create, load_run_phase, update_run,
};
use crate::update_project_assistance::read_assistance_record;

/// The work before the request of a RunStep with no Attempt. Each step reads or writes the
/// database, and the next step reads its result.
pub(crate) async fn before_request(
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
