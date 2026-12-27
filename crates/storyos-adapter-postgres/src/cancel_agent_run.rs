use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    CancelAgentRunApplied, CancelAgentRunError, CancelAgentRunInput, CancelAgentRunSettlement,
    ProjectCommandEnvelope, ProjectCommandError, ProjectScope,
};
use storyos_core::{TransitionOutcome, classify_cancel_agent_run};

use crate::PostgresProjectReader;
use crate::agent_run_control::{FencedStatus, LockedAgentRun, fence_agent_runs, lock_agent_run};
use crate::agent_run_successor::prohibit_automatic_successor;
use crate::agent_run_tool_recovery::fence_on_cancel;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, Admission, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectActionClass, ProjectCommand,
    ReceiptHeads, ReplayEffect, ZeroReceipt, settle_project_command, unavailable,
};
use crate::memory_work_due::{AuthorRunEnd, mark_conversation_due};

/// Each Subrun of the Run `run_id` that works by the rule of Core (`subrun_works`).
async fn working_subruns(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<String>, ProjectCommandError> {
    let rows = client
        .query(
            "SELECT subrun.run_id::text, subrun.status
               FROM storyos.subrun_requests AS request
               JOIN storyos.agent_runs AS subrun
                 ON (subrun.owner_user_id, subrun.project_id, subrun.run_id) =
                    (request.owner_user_id, request.project_id, request.subrun_run_id)
              WHERE request.owner_user_id = $1::text::uuid
                AND request.project_id = $2::text::uuid
                AND request.parent_run_id = $3::text::uuid
              ORDER BY subrun.run_id
                FOR UPDATE OF subrun",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    let mut working = Vec::new();
    for row in rows {
        let status = storyos_core::AgentRunStatus::parse(row.get(/*idx*/ 1))
            .ok_or_else(|| unavailable(std::io::Error::other("The Subrun status is damaged")))?;
        if storyos_core::subrun_works(status) {
            working.push(row.get(/*idx*/ 0));
        }
    }
    Ok(working)
}

impl PostgresProjectReader {
    /// Settles one cancelAgentRun. A missing AgentRun is a refusal before Admission.
    pub async fn cancel_agent_run(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CancelAgentRunInput,
    ) -> Result<CancelAgentRunSettlement, CancelAgentRunError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for CancelAgentRunInput {
    const SPEC: CommandSpec<CancelAgentRunError> = CommandSpec {
        kind: CommandKind::CancelAgentRun,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "agent_run_cancelled",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = CancelAgentRunError;
    type Profile = ActivityOnly;
    type Applied = ();
    /// The new fence generation of the Run.
    type Plan = u64;
    type Settlement = CancelAgentRunSettlement;
    /// The Run, and its Subruns that work.
    type Reads = (LockedAgentRun, Vec<String>);
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, CancelAgentRunError> {
        let scope = &envelope.project_scope;
        let (run, subruns) = tokio::join!(
            biased;
            lock_agent_run(client, scope, &self.run_id),
            working_subruns(client, scope, &self.run_id),
        );
        Ok((run?, subruns?))
    }

    /// An applied cancellation fences the Run and each Subrun of the Run that did not end, and does
    /// the steps of a cancelled Run: no automatic successor, the fence of each ToolCall that did not
    /// end, and the due time of the empty row of its Conversation. Only an in-flight Model Attempt
    /// sets the wakeup, so a new Worker claim sends its one Abort (ADR 0039, ADR 0103).
    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        (run, mut runs): Self::Reads,
    ) -> Result<Classification<Self>, CancelAgentRunError> {
        let (scope, run_id) = (&envelope.project_scope, &self.run_id);
        let outcome = classify_cancel_agent_run(run.lifecycle);
        let mut fence_generation = 0;
        if let TransitionOutcome::Applied(()) = outcome {
            runs.insert(0, run_id.clone());
            let (fenced, successors, tool_calls, due) = tokio::join!(
                biased;
                fence_agent_runs(client, scope, run_id, &runs[1..], FencedStatus::Cancelled),
                prohibit_automatic_successor(client, scope, &runs),
                fence_on_cancel(client, scope, &runs),
                mark_conversation_due(client, scope, run_id, AuthorRunEnd::NotCompleted),
            );
            fence_generation = fenced?;
            successors.map_err(unavailable)?;
            tool_calls.map_err(unavailable)?;
            due.map_err(unavailable)?;
        }
        Ok(Classification {
            outcome: outcome.map_applied(|()| ((), fence_generation)),
            admission: Admission::Project(ProjectActionClass::AgentRunControl),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
            zero_rows: None,
        })
    }

    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        fence_generation: u64,
        _applied: (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        Ok(CommandWrite::new(ActivityWrite {
            activity: serde_json::json!({
                "run_id": self.run_id,
                "fence_generation": fence_generation.to_string(),
            }),
            effect: CancelAgentRunApplied {
                run_id: self.run_id.clone(),
                fence_generation,
            },
        }))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<CancelAgentRunApplied, ReplayFault> {
        Ok(CancelAgentRunApplied {
            run_id: replay.activity_uuid("run_id")?,
            fence_generation: replay.activity_u64("fence_generation")?,
        })
    }
}
