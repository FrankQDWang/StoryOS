//! The records of a Subrun (ADR 0103): the Subrun Request, the Subrun row, and the
//! Context Assembly of its RunSteps. A Subrun binds the grant, the use binding, the Model
//! Registration revision, and the Project Instruction revision of its parent Run, and it uses the
//! Memory pin of its parent Run.

use crate::statement_cache::Client;
use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, SubrunWork};
use storyos_core::{
    AgentRunKind, AgentRunStatus, CurrentPassageAssemblyRecord, GivenPlace, ToolIntake,
    ToolResultCandidate,
};
use uuid::Uuid;

use crate::admitted_proposal_target::{active_record, step_scope};
use crate::agent_run_tool_authority::{Resolution, ToolCallRow, damaged, resolve};
use crate::agent_run_work::complete_unavailable;
use crate::insertion_point;
use crate::listed_chapters::{WorkingChapters, read_listed_chapters};
use crate::open_candidates::ReservedBlocks;

/// The columns of the end of the Subrun `subrun`, for `subrun_end`: its status, whether its
/// request was too long, and its final answer text.
macro_rules! subrun_end_columns {
    () => {
        concat!(
            "subrun.status,
         COALESCE(subrun.status = 'refused'
           AND subrun.settlement->>'capability' = 'conversation_too_long', false),
         (SELECT answer.text FROM (",
            $crate::agent_run_final_answer::final_answer_rows!("subrun"),
            ") AS answer LIMIT 1)"
        )
    };
}
pub(crate) use subrun_end_columns;

/// The end of a Subrun from the `subrun_end_columns` of `row` from the column `first`, or `None`
/// when its status is damaged.
pub(crate) fn subrun_end(
    row: &tokio_postgres::Row,
    first: usize,
) -> Option<storyos_core::SubrunEnd<'_>> {
    Some(storyos_core::SubrunEnd {
        status: AgentRunStatus::parse(row.get(first))?,
        too_long: row.get(first + 1),
        final_answer: row.get(first + 2),
    })
}

/// The work of the pending `start_subrun` call `row` of the Run of `claim`, in the transaction
/// with the fence of that Run (ADR 0103). A call with a Subrun Request continues its
/// Subrun while the Subrun works, and it settles with the result of the Subrun after the Subrun
/// ended. A call with no Subrun Request is refused when it breaks a rule, and otherwise it starts
/// its Subrun. `None` means that the call is resolved.
pub(crate) async fn begin(
    client: &Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
) -> Result<Option<SubrunWork>, CompleteAgentRunError> {
    let Ok(ToolIntake::StartSubrun {
        title,
        brief,
        whole_book,
    }) = storyos_core::START_SUBRUN_TOOL_SPEC.intake(&row.arguments)
    else {
        return Err(damaged("The start_subrun ToolCall is damaged"));
    };
    let scope = &claim.project_scope;
    let subrun = client
        .query_opt(
            concat!(
                "SELECT subrun.run_id::text, ",
                subrun_end_columns!(),
                " FROM storyos.subrun_requests AS request
               JOIN storyos.agent_runs AS subrun
                 ON (subrun.owner_user_id, subrun.project_id, subrun.run_id) =
                    (request.owner_user_id, request.project_id, request.subrun_run_id)
              WHERE request.owner_user_id = $1::text::uuid
                AND request.project_id = $2::text::uuid
                AND request.parent_tool_call_id = $3::text::uuid"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &row.tool_call_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    if let Some(subrun) = subrun {
        let end =
            subrun_end(&subrun, 1).ok_or_else(|| damaged("The status of the Subrun is damaged"))?;
        let subrun_claim = ClaimedAgentRun {
            run_id: subrun.get(/*idx*/ 0),
            ..claim.clone()
        };
        let parent = step_scope(client, claim).await?;
        let own = step_scope(client, &subrun_claim).await?;
        let scopes = storyos_core::SubrunScopes {
            parent: parent.as_ref(),
            subrun: own.as_ref(),
        };
        let Some(result) = storyos_core::subrun_result(end, scopes) else {
            return Ok(Some(SubrunWork {
                subrun_run_id: subrun.get(/*idx*/ 0),
            }));
        };
        resolve(client, claim, row, Resolution::settled(&result)).await?;
        return Ok(None);
    }
    let requests: i64 = client
        .query_one(
            "SELECT count(*) FROM storyos.subrun_requests
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND parent_run_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get(/*idx*/ 0);
    let requests = u64::try_from(requests).unwrap_or(u64::MAX);
    if let Some(refusal) = storyos_core::subrun_refusal(&title, &brief, requests) {
        let (state, label, result) = storyos_core::refused_subrun_call(refusal);
        resolve(
            client,
            claim,
            row,
            Resolution::host(state, label, Some(&result)),
        )
        .await?;
        return Ok(None);
    }
    let task = SubrunTask {
        title: &title,
        brief: &brief,
        whole_book,
    };
    let subrun_run_id = start(client, claim, &row.tool_call_id, task).await?;
    Ok(Some(SubrunWork { subrun_run_id }))
}

/// Takes the Subrun of `work` with a new fence and a new lease, in the transaction with the
/// fence of its parent Run. The claim clears the Run Wakeup of the Subrun, as a claim of the
/// Worker does. `None` means that the Subrun does not work: the next ToolCall work of
/// the parent settles its call.
pub(crate) async fn take(
    client: &Client,
    parent: &ClaimedAgentRun,
    work: &SubrunWork,
    lease_seconds: i64,
) -> Result<Option<ClaimedAgentRun>, CompleteAgentRunError> {
    let scope = &parent.project_scope;
    let fence_token = client
        .query_opt(
            "UPDATE storyos.agent_runs AS run
                SET claim_generation = run.claim_generation + 1,
                    fence_token = run.claim_generation + 1,
                    lease_expires_at = clock_timestamp() + ($5::bigint * interval '1 second'),
                    wakeup_pending = false,
                    status = 'claimed'
               FROM storyos.subrun_requests AS request
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.run_id = $4::text::uuid AND run.status IN ('queued', 'claimed')
                AND (request.owner_user_id, request.project_id, request.subrun_run_id,
                     request.parent_run_id) =
                    (run.owner_user_id, run.project_id, run.run_id, $3::text::uuid)
          RETURNING run.fence_token",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &parent.run_id,
                &work.subrun_run_id,
                &lease_seconds,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(fence_token.map(|row| ClaimedAgentRun {
        project_scope: scope.clone(),
        run_id: work.subrun_run_id.clone(),
        fence_token: row.get(/*idx*/ 0),
    }))
}

/// The validated arguments of a `start_subrun` call.
pub(crate) struct SubrunTask<'a> {
    pub(crate) title: &'a str,
    pub(crate) brief: &'a str,
    pub(crate) whole_book: bool,
}

/// Writes the queued Subrun of the call `parent_tool_call_id` of the Run of `parent`, its Subrun
/// Request, and its first RunStep, and gives the identity of the Subrun.
pub(crate) async fn start(
    client: &Client,
    parent: &ClaimedAgentRun,
    parent_tool_call_id: &str,
    SubrunTask {
        title,
        brief,
        whole_book,
    }: SubrunTask<'_>,
) -> Result<String, CompleteAgentRunError> {
    let scope = &parent.project_scope;
    let run_id = Uuid::now_v7().to_string();
    client
        .execute(
            "INSERT INTO storyos.agent_runs
               (owner_user_id, project_id, run_id, project_agent_id, grant_id,
                project_model_use_binding_revision, status, model_registration_revision,
                project_instruction_revision_id, run_kind, reasoning_effort)
             SELECT parent.owner_user_id, parent.project_id, $4::text::uuid,
                    parent.project_agent_id, parent.grant_id,
                    parent.project_model_use_binding_revision, 'queued',
                    parent.model_registration_revision, parent.project_instruction_revision_id,
                    $5, parent.reasoning_effort
               FROM storyos.agent_runs AS parent
              WHERE parent.owner_user_id = $1::text::uuid AND parent.project_id = $2::text::uuid
                AND parent.run_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &parent.run_id,
                &run_id,
                &AgentRunKind::Subrun.name(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    client
        .execute(
            "INSERT INTO storyos.subrun_requests
               (owner_user_id, project_id, subrun_run_id, parent_run_id, parent_tool_call_id,
                title, brief)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6, $7)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &parent.run_id,
                &parent_tool_call_id,
                &title,
                &brief,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let step = running_record(client, parent).await?.operation_requirement;
    let current = step.chapter_id.as_deref().unwrap_or_default();
    let working = WorkingChapters {
        chapters: read_listed_chapters(client, scope, Some(&[current]))
            .await
            .map_err(complete_unavailable)?,
        reserved: ReservedBlocks::default(),
    };
    let place = GivenPlace::StepBefore(step.writing_scope.as_ref());
    let writing_scope =
        insertion_point::writing_scope(client, scope, &working, working.chapter(current), place)
            .await
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let writing_scope = storyos_core::subrun_scope(writing_scope, whole_book);
    let chapters = insertion_point::listed_chapters(&working, writing_scope.as_ref());
    let memory_pin = step.memory_revision;
    let memory_index = match memory_pin {
        Some(revision) => {
            let reader = AgentRunKind::Subrun;
            let read = crate::memory_index::read_memory_index(client, scope, revision, reader)
                .await
                .map_err(CompleteAgentRunError::Unavailable)?;
            crate::memory_index::index_in_scope(read, reader, writing_scope.as_ref())
        }
        None => Vec::new(),
    };
    let instruction = crate::create_agent_run::context::bound_instruction(client, scope, &run_id)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let operation_requirement_id = Uuid::now_v7().to_string();
    let record = storyos_core::assemble_subrun_context(&storyos_core::SubrunAssembly {
        operation_requirement_id: &operation_requirement_id,
        run_id: &run_id,
        owner_user_id: scope.owner_user_id.as_ref(),
        project_id: scope.project_id.as_ref(),
        destination_identity: &step.destination_identity,
        brief,
        writing_scope: writing_scope.as_ref(),
        instruction: instruction.as_ref(),
        chapters: &chapters,
        memory_pin,
        memory_index: &memory_index,
    });
    crate::create_agent_run::context::insert_assembly(
        client, scope, &run_id, /*receipt_id*/ None, "0", &record,
    )
    .await
    .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(run_id)
}

/// The Context Assembly of the current RunStep of `run`.
async fn running_record(
    client: &Client,
    run: &ClaimedAgentRun,
) -> Result<CurrentPassageAssemblyRecord, CompleteAgentRunError> {
    (active_record(client, run).await?)
        .ok_or_else(|| damaged("The Context Assembly of a Run is damaged"))
}

/// Writes the Context Assembly of the next RunStep of a Subrun: the items of the RunStep before
/// and one `tool_result` item for each resolved ToolCall of the Subrun (ADR 0085).
pub(crate) async fn persist_next_step(
    client: &Client,
    claim: &ClaimedAgentRun,
    retained: &CurrentPassageAssemblyRecord,
    next_position: &str,
    candidates: &[ToolResultCandidate<'_>],
) -> Result<(), CompleteAgentRunError> {
    let record =
        storyos_core::next_subrun_context(retained, Uuid::now_v7().to_string(), candidates);
    crate::create_agent_run::context::insert_assembly(
        client,
        &claim.project_scope,
        &claim.run_id,
        /*receipt_id*/ None,
        next_position,
        &record,
    )
    .await
    .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(())
}

#[cfg(test)]
#[path = "subrun_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "subrun_control_tests.rs"]
mod control_tests;

#[cfg(test)]
#[path = "subrun_read_tests.rs"]
mod read_tests;

#[cfg(test)]
#[path = "subrun_scope_tests.rs"]
mod scope_tests;
