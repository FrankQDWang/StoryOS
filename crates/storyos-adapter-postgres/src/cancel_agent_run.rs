use std::time::SystemTime;
use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    CancelAgentRunApplied, CancelAgentRunError, CancelAgentRunInput, CancelAgentRunSettlement,
    ProjectCommandEnvelope, ProjectCommandError, ProjectScope,
};
use storyos_core::classify_cancel_agent_run;

use crate::PostgresProjectReader;
use crate::agent_run_control::{FencedStatus, LockedAgentRun, fence_agent_runs, lock_agent_run};
use crate::agent_run_successor::prohibit_automatic_successor;
use crate::agent_run_tool_authority::{ToolCallRow, unresolved_with_subruns};
use crate::agent_run_tool_recovery::fence_on_cancel;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, Admission, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectActionClass, ProjectCommand,
    ReceiptHeads, ReplayEffect, ZeroReceipt, settle_project_command, unavailable,
};
use crate::memory_work_due::{empty_conversations, set_empty_due};

/// Each Subrun of the Run `run_id` that works by the rule of Core (`subrun_works`), with the fence
/// generation that the cancellation gives.
async fn working_subruns(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<(String, u64)>, ProjectCommandError> {
    let rows = client
        .query(
            "SELECT subrun.run_id::text, subrun.status, subrun.fence_token + 1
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
            let fence = u64::try_from(row.get::<_, i64>(/*idx*/ 2)).map_err(unavailable)?;
            working.push((row.get(/*idx*/ 0), fence));
        }
    }
    Ok(working)
}

/// The facts of a cancellation. The sequence reads them together, in this order.
pub(crate) struct CancelReads {
    run: LockedAgentRun,
    subruns: Vec<(String, u64)>,
    /// The unresolved ToolCalls of the Run and of its Subruns, each with its Run.
    tool_calls: Vec<(String, ToolCallRow)>,
    /// The Conversation of the Run when its empty due time can become due, and the time of the read.
    due: Option<(Vec<String>, SystemTime)>,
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
    type Plan = CancelReads;
    type Settlement = CancelAgentRunSettlement;
    type Reads = CancelReads;
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, CancelAgentRunError> {
        let scope = &envelope.project_scope;
        let (run, subruns, tool_calls, due) = tokio::join!(
            biased;
            lock_agent_run(client, scope, &self.run_id),
            working_subruns(client, scope, &self.run_id),
            unresolved_with_subruns(client, scope, &self.run_id),
            empty_conversations(client, scope, Some(&self.run_id)),
        );
        Ok(CancelReads {
            run: run?,
            subruns: subruns?,
            tool_calls: tool_calls.map_err(unavailable)?,
            due: due.map_err(unavailable)?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        reads: CancelReads,
    ) -> Result<Classification<Self>, CancelAgentRunError> {
        let outcome = classify_cancel_agent_run(reads.run.lifecycle);
        Ok(Classification {
            outcome: outcome.map_applied(|()| ((), reads)),
            admission: Admission::Project(ProjectActionClass::AgentRunControl),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
            zero_rows: None,
        })
    }

    /// Fences the Run and each Subrun of the Run that did not end, and does the steps of a cancelled
    /// Run: no automatic successor, the fence of each ToolCall that did not end, and the due time of
    /// the empty row of its Conversation. Only an in-flight Model Attempt sets the wakeup, so a new
    /// Worker claim sends its one Abort (ADR 0039, ADR 0103).
    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        reads: CancelReads,
        _applied: (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let fence_generation = reads.run.next_fence;
        let write = ActivityWrite {
            activity: serde_json::json!({
                "run_id": self.run_id,
                "fence_generation": fence_generation.to_string(),
            }),
            effect: CancelAgentRunApplied {
                run_id: self.run_id.clone(),
                fence_generation,
            },
        };
        let mut runs = reads.subruns;
        runs.insert(0, (reads.run.run_id, fence_generation));
        let (tool_calls, due) = (reads.tool_calls, reads.due);
        Ok(CommandWrite::with_rows(
            write,
            move |_: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let ids: Vec<&str> = runs.iter().map(|(run_id, _)| run_id.as_str()).collect();
                    let (fenced, prohibited, settled, due) = tokio::join!(
                        biased;
                        fence_agent_runs(client, scope, &ids, FencedStatus::Cancelled),
                        prohibit_automatic_successor(client, scope, &ids),
                        fence_on_cancel(client, scope, &runs, &tool_calls),
                        async {
                            let Some((conversations, now)) = &due else {
                                return Ok(());
                            };
                            let due_at = storyos_core::conversation_capture_due(*now);
                            set_empty_due(client, scope, conversations, due_at).await
                        },
                    );
                    fenced?;
                    prohibited.map_err(unavailable)?;
                    settled.map_err(unavailable)?;
                    due.map_err(unavailable)
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<CancelAgentRunApplied, ReplayFault> {
        Ok(CancelAgentRunApplied {
            run_id: replay.activity_uuid("run_id")?,
            fence_generation: replay.activity_u64("fence_generation")?,
        })
    }
}
