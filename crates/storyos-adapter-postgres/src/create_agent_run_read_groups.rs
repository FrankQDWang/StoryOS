//! The two groups of reads of one Run read after the Run row (#2117). The reads of a group go
//! together, so the group waits one time. The first group has each read that needs only the Run
//! ID or the Run row. The second group has each read that needs an answer of the first group.
//! Each group takes the result of each read in the order of its statements through
//! `own_failure`, so the read gives the error of the step that failed and not `25P02` of a
//! statement after it.

use storyos_application::{
    ActiveCompactionInspect, AgentRunContext, AgentRunDecisionInspect, AgentRunReadSelection,
    AgentRunSteeringInspect, CreateAgentRunError, OriginalResultRetrievalInspect, ProjectScope,
    ReferenceRecoveryInspect, SubrunEntry, UnknownCreateSuccessorInspect,
};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{AgentRunStatus, ManuscriptUse, PlanStep, RunPreview, SkillUse};

use crate::agent_run_results::CallResult;
use crate::agent_run_successor::SuccessorSelection;
use crate::create_agent_run::own_failure;
use crate::statement_cache::Client;

/// The answers of the first group.
pub(super) struct RunReads {
    pub(super) steering_inputs: Vec<AgentRunSteeringInspect>,
    pub(super) context: AgentRunContext,
    pub(super) compactions: Vec<ActiveCompactionInspect>,
    pub(super) reference_recovery: Option<ReferenceRecoveryInspect>,
    pub(super) original_result_retrieval: Option<OriginalResultRetrievalInspect>,
    pub(super) unknown_create_successor: Option<UnknownCreateSuccessorInspect>,
    pub(super) successor: Option<SuccessorSelection>,
    /// `None` for the read of one Model Attempt.
    pub(super) current: Option<CurrentReads>,
}

/// The answers of the first group that only the read of the current Run takes.
pub(super) struct CurrentReads {
    pub(super) counted_answer: Option<tokio_postgres::Row>,
    pub(super) call_results: Vec<CallResult>,
    pub(super) skill_uses: Vec<SkillUse>,
    pub(super) manuscript_uses: Vec<ManuscriptUse>,
    pub(super) plan: Option<Vec<PlanStep>>,
    pub(super) subruns: Option<Vec<SubrunEntry>>,
    pub(super) run_preview: Option<RunPreviewInspect>,
    pub(super) last_proposed_edit: Option<tokio_postgres::Row>,
    pub(super) research_artifacts: Vec<tokio_postgres::Row>,
}

/// The first group: each read of the Run `run_id` that needs only the Run ID or the
/// `decision_position` and the `status` of the Run row.
pub(super) async fn run_reads(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
    status: AgentRunStatus,
    selection: &AgentRunReadSelection,
) -> Result<RunReads, CreateAgentRunError> {
    let current = async {
        match selection {
            AgentRunReadSelection::ModelAttempt(_) => Ok(None),
            AgentRunReadSelection::Current => {
                current_reads(client, scope, run_id, decision_position, status)
                    .await
                    .map(Some)
            }
        }
    };
    let (
        steering_inputs,
        context,
        compactions,
        reference_recovery,
        original_result_retrieval,
        unknown_create_successor,
        successor,
        current,
    ) = tokio::join!(biased;
        crate::agent_run_steering::inspect(client, scope, run_id),
        super::assembled::load_assembled_context(client, scope, run_id, decision_position),
        crate::agent_run_compaction::load_compactions(client, scope, run_id),
        crate::agent_run_expiry::load_reference_recovery(client, scope, run_id),
        crate::agent_run_retrieval::load_original_result_retrieval(client, scope, run_id),
        crate::agent_run_successor::load_unknown_create_successor(client, scope, run_id),
        crate::agent_run_successor::load_successor_selection(
            client,
            scope,
            run_id,
            decision_position,
        ),
        current,
    );
    let steering_inputs = own_failure(steering_inputs)?;
    let context = own_failure(context)?;
    let compactions = own_failure(compactions)?;
    let reference_recovery = own_failure(reference_recovery)?;
    let original_result_retrieval = own_failure(original_result_retrieval)?;
    let unknown_create_successor = own_failure(unknown_create_successor)?;
    let successor = own_failure(successor)?;
    let current = own_failure(current)?;
    Ok(RunReads {
        steering_inputs: steering_inputs?,
        context: context?,
        compactions: compactions?,
        reference_recovery: reference_recovery?,
        original_result_retrieval: original_result_retrieval?,
        unknown_create_successor: unknown_create_successor?,
        successor: successor?,
        current: current?,
    })
}

async fn current_reads(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
    status: AgentRunStatus,
) -> Result<CurrentReads, CreateAgentRunError> {
    let run_preview = async {
        match RunPreview::shown_for(status) {
            true => crate::agent_run_preview::load(client, scope, run_id, decision_position).await,
            false => Ok(None),
        }
    };
    let (
        counted_answer,
        call_results,
        skill_uses,
        manuscript_uses,
        plan,
        subruns,
        run_preview,
        last_proposed_edit,
        research_artifacts,
    ) = tokio::join!(biased;
        crate::agent_run_final_answer::counted_answer(client, scope, run_id),
        crate::agent_run_results::call_results(client, scope, run_id),
        crate::agent_run_skill_uses::load(client, scope, run_id),
        crate::agent_run_manuscript_uses::load(client, scope, run_id),
        crate::agent_run_manuscript_uses::load_plan(client, scope, run_id),
        crate::subrun_read::load_entries(client, scope, run_id),
        run_preview,
        crate::agent_run_propose_edit::last_proposed_edit(client, scope, run_id),
        crate::research_artifact_decision::research_artifacts(client, scope, run_id),
    );
    let counted_answer = own_failure(counted_answer)?;
    let call_results = own_failure(call_results)?;
    let skill_uses = own_failure(skill_uses)?;
    let manuscript_uses = own_failure(manuscript_uses)?;
    let plan = own_failure(plan)?;
    let subruns = own_failure(subruns)?;
    let run_preview = own_failure(run_preview)?;
    let last_proposed_edit = own_failure(last_proposed_edit)?;
    let research_artifacts = own_failure(research_artifacts)?;
    Ok(CurrentReads {
        counted_answer: counted_answer?,
        call_results: call_results?,
        skill_uses: skill_uses?,
        manuscript_uses: manuscript_uses?,
        plan: plan?,
        subruns: subruns?,
        run_preview: run_preview?,
        last_proposed_edit: last_proposed_edit?,
        research_artifacts: research_artifacts?,
    })
}

/// The second group: the current availability of the working text and of the selection
/// references of `context`, the current state of each Proposal location of `call_results` and of
/// `decision`, and the calls of a tool request `decision`.
pub(super) async fn answer_reads(
    client: &Client,
    scope: &ProjectScope,
    context: &mut AgentRunContext,
    call_results: &mut [CallResult],
    decision: &mut AgentRunDecisionInspect,
) -> Result<(), CreateAgentRunError> {
    let (availability, call_results, decision) = tokio::join!(biased;
        super::assembled::current_availability(client, scope, context),
        crate::agent_run_results::hydrate(client, scope, call_results),
        // A prose change decision has locations and a tool request decision has calls, so only
        // one of the two sends a read.
        async {
            crate::prose_change_location_read::hydrate_locations(client, scope, decision).await?;
            crate::agent_run_tool_call::hydrate_calls(client, scope, decision).await
        },
    );
    let availability = own_failure(availability)?;
    let call_results = own_failure(call_results)?;
    let decision = own_failure(decision)?;
    availability?;
    call_results?;
    decision
}
