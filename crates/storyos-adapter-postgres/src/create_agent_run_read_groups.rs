//! The two groups of reads of one Run read after the Run row (#2117). The Conversation read uses
//! the reads of the shown data of each Run (ADR 0115). The reads of a group go together, so the
//! group waits one time. The first group has each read that needs only the Run
//! ID or the Run row. The second group has each read that needs an answer of the first group.
//! Each group takes the result of each read in the order of its statements through
//! `own_failure`, so the read gives the error of the step that failed and not `25P02` of a
//! statement after it.

use storyos_application::{
    ActiveCompactionInspect, AgentRunContext, AgentRunDecisionInspect, AgentRunReadSelection,
    AgentRunSteeringInspect, CreateAgentRunError, OriginalResultRetrievalInspect,
    PlacedSteeringInput, PlacedSubrun, PlacedToolUse, ProjectScope, ReferenceRecoveryInspect,
    RunTimelineItem, UnknownCreateSuccessorInspect,
};
use storyos_contracts::{AgentRunResultInspect, UnknownResearchCallInspect};
use storyos_core::{AgentRunStatus, PlanStep, RunPreview, SkillUse};

use crate::agent_run_results::CallResult;
use crate::agent_run_successor::SuccessorSelection;
use crate::agent_run_texts::RunTexts;
use crate::create_agent_run::own_failure;
use crate::statement_cache::Client;

/// The answers of the first group.
pub(super) struct RunReads {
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
    /// The Steering Inputs of the Run, for its Run Timeline.
    pub(super) steering_inputs: Vec<AgentRunSteeringInspect>,
    pub(super) shown: ShownReads,
    /// The stored parts of the Run Preview: the read gives it beside its final Decision.
    pub(super) run_preview: Option<crate::agent_run_preview::LoadedPreview>,
}

/// The answers of the reads of a Run that give the data that the panel shows for an exchange,
/// with the steering inputs and the unknown-create successor (ADR 0115). The Run read and the
/// Conversation read take them.
pub(super) struct ShownReads {
    pub(super) counted_answer: Option<tokio_postgres::Row>,
    pub(super) call_results: Vec<CallResult>,
    pub(super) skill_uses: Vec<SkillUse>,
    pub(super) texts: RunTexts,
    pub(super) tool_uses: Vec<PlacedToolUse>,
    pub(super) unknown_calls: Vec<UnknownResearchCallInspect>,
    pub(super) plan: Option<Vec<PlanStep>>,
    pub(super) subruns: Vec<PlacedSubrun>,
    pub(super) last_proposed_edit: Option<tokio_postgres::Row>,
    pub(super) research_artifacts: Vec<tokio_postgres::Row>,
}

/// The shown data of a Run before the second group: the public decision, the final answer, and
/// the call results.
pub(super) struct Shown {
    pub(super) decision: AgentRunDecisionInspect,
    pub(super) answer: Option<AgentRunResultInspect>,
    pub(super) call_results: Vec<CallResult>,
    pub(super) skill_uses: Vec<SkillUse>,
    pub(super) texts: RunTexts,
    pub(super) tool_uses: Vec<PlacedToolUse>,
    pub(super) unknown_calls: Vec<UnknownResearchCallInspect>,
    pub(super) plan: Option<Vec<PlanStep>>,
    pub(super) subruns: Vec<PlacedSubrun>,
}

/// The Run Timeline of `texts`, `tool_uses`, `subruns`, and the Steering Inputs
/// `inputs`. The Run read and the Conversation read give it.
pub(super) fn timeline(
    texts: &RunTexts,
    tool_uses: &[PlacedToolUse],
    subruns: &[PlacedSubrun],
    inputs: &[AgentRunSteeringInspect],
) -> Result<Vec<RunTimelineItem>, CreateAgentRunError> {
    let inputs = (inputs.iter())
        .map(|input| {
            Ok(PlacedSteeringInput {
                input_position: input
                    .input_position
                    .parse()
                    .map_err(super::agent_run_parse_error)?,
                input: input.clone(),
            })
        })
        .collect::<Result<Vec<_>, CreateAgentRunError>>()?;
    Ok(storyos_application::run_timeline(
        &texts.notes,
        &texts.kept,
        tool_uses,
        subruns,
        &inputs,
    ))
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
        context,
        compactions,
        reference_recovery,
        original_result_retrieval,
        unknown_create_successor,
        successor,
        current,
    ) = tokio::join!(biased;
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
    let context = own_failure(context)?;
    let compactions = own_failure(compactions)?;
    let reference_recovery = own_failure(reference_recovery)?;
    let original_result_retrieval = own_failure(original_result_retrieval)?;
    let unknown_create_successor = own_failure(unknown_create_successor)?;
    let successor = own_failure(successor)?;
    let current = own_failure(current)?;
    Ok(RunReads {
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
    let (steering_inputs, shown, run_preview) = tokio::join!(biased;
        crate::agent_run_steering::inspect(client, scope, run_id),
        shown_reads(client, scope, run_id, status, decision_position),
        run_preview,
    );
    let steering_inputs = own_failure(steering_inputs)?;
    let shown = own_failure(shown)?;
    let run_preview = own_failure(run_preview)?;
    Ok(CurrentReads {
        steering_inputs: steering_inputs?,
        shown: shown?,
        run_preview: run_preview?,
    })
}

/// The reads of the shown data of the Run `run_id` with its `status` and its active
/// `decision_position`. They go together.
pub(super) async fn shown_reads(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    status: AgentRunStatus,
    decision_position: &str,
) -> Result<ShownReads, CreateAgentRunError> {
    let previewed = RunPreview::shown_for(status).then_some(decision_position);
    let (
        counted_answer,
        call_results,
        selection,
        calls,
        texts,
        subruns,
        last_proposed_edit,
        research_artifacts,
    ) = tokio::join!(biased;
        crate::agent_run_final_answer::counted_answer(client, scope, run_id),
        crate::agent_run_results::call_results(client, scope, run_id),
        crate::agent_run_skill_uses::selection(client, scope, run_id),
        crate::agent_run_tool_uses::shown_calls(client, scope, run_id),
        crate::agent_run_texts::load(client, scope, run_id, previewed),
        crate::subrun_read::load_entries(client, scope, run_id),
        crate::agent_run_propose_edit::last_proposed_edit(client, scope, run_id),
        crate::research_artifact_decision::research_artifacts(client, scope, run_id),
    );
    let counted_answer = own_failure(counted_answer)?;
    let call_results = own_failure(call_results)?;
    let selection = own_failure(selection)?;
    let calls = own_failure(calls)?;
    let texts = own_failure(texts)?;
    let subruns = own_failure(subruns)?;
    let last_proposed_edit = own_failure(last_proposed_edit)?;
    let research_artifacts = own_failure(research_artifacts)?;
    let counted_answer = counted_answer?;
    let call_results = call_results?;
    let selection = selection?;
    let calls = calls?;
    let subruns = subruns?;
    Ok(ShownReads {
        counted_answer,
        call_results,
        skill_uses: crate::agent_run_skill_uses::skill_uses(&selection, &calls),
        texts: texts?,
        tool_uses: crate::agent_run_tool_uses::tool_uses(&calls),
        unknown_calls: crate::agent_run_tool_uses::unknown_calls(&calls)?,
        plan: crate::agent_run_tool_uses::plan(&calls),
        subruns,
        last_proposed_edit: last_proposed_edit?,
        research_artifacts: research_artifacts?,
    })
}

/// The shown data of a Run of `status` from `reads`. `decision` is the decision of the head
/// read or of the successor selection, `answer_binding` is its continuation binding, and
/// `decision_position` is the active RunStep.
pub(super) fn shown(
    reads: ShownReads,
    status: AgentRunStatus,
    decision_position: &str,
    mut decision: AgentRunDecisionInspect,
    answer_binding: Option<String>,
) -> Result<Shown, CreateAgentRunError> {
    crate::agent_run_final_answer::public_decision(
        reads.counted_answer.as_ref(),
        answer_binding,
        &mut decision,
    );
    let answer = crate::agent_run_results::answer(status, &decision);
    let mut call_results = reads.call_results;
    let mut texts = reads.texts;
    if answer.is_some() {
        let active: u64 = decision_position
            .parse()
            .map_err(crate::create_agent_run::agent_run_parse_error)?;
        texts.kept.retain(|text| text.decision_position != active);
    }
    if let Some(row) = reads.counted_answer.as_ref() {
        let position = storyos_core::RunCallPosition {
            decision_position: row.get(/*idx*/ 3),
            call_position: row.get(/*idx*/ 4),
        };
        let decision_id: String = row.get(/*idx*/ 0);
        call_results.extend(crate::agent_run_memory_uses::memory_uses(
            &decision_id,
            position,
            row.get(/*idx*/ 5),
        )?);
    }
    crate::agent_run_propose_edit::public_decision(
        reads.last_proposed_edit.as_ref(),
        &mut decision,
    )?;
    crate::research_artifact_decision::derive(&reads.research_artifacts, &mut decision)?;
    Ok(Shown {
        decision,
        answer,
        call_results,
        skill_uses: reads.skill_uses,
        texts,
        tool_uses: reads.tool_uses,
        unknown_calls: reads.unknown_calls,
        plan: reads.plan,
        subruns: reads.subruns,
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
    let (availability, shown) = tokio::join!(biased;
        super::assembled::current_availability(client, scope, context),
        shown_answer_reads(client, scope, call_results, decision),
    );
    let availability = own_failure(availability)?;
    let shown = own_failure(shown)?;
    availability?;
    shown
}

/// The reads of the second group for the shown data: the current state of each Proposal location
/// of `call_results` and of `decision`, and the calls of a tool request `decision`.
pub(super) async fn shown_answer_reads(
    client: &Client,
    scope: &ProjectScope,
    call_results: &mut [CallResult],
    decision: &mut AgentRunDecisionInspect,
) -> Result<(), CreateAgentRunError> {
    let (call_results, decision) = tokio::join!(biased;
        crate::agent_run_results::hydrate(client, scope, call_results),
        // A prose change decision has locations and a tool request decision has calls, so only
        // one of the two sends a read.
        async {
            crate::prose_change_location_read::hydrate_locations(client, scope, decision).await?;
            crate::agent_run_tool_call::hydrate_calls(client, scope, decision).await
        },
    );
    let call_results = own_failure(call_results)?;
    let decision = own_failure(decision)?;
    call_results?;
    decision
}
