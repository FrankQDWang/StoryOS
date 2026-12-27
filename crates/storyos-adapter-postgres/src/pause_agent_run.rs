use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    PauseAgentRunApplied, PauseAgentRunError, PauseAgentRunInput, PauseAgentRunSettlement,
    ProjectCommandEnvelope, ProjectCommandError,
};
use storyos_core::classify_pause_agent_run;

use crate::PostgresProjectReader;
use crate::agent_run_control::{FencedStatus, LockedAgentRun, fence_agent_runs, lock_agent_run};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, Admission, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectActionClass, ProjectCommand,
    ReceiptHeads, ReplayEffect, ZeroReceipt, settle_project_command,
};

impl PostgresProjectReader {
    /// Settles one pauseAgentRun. A missing AgentRun is a refusal before Admission.
    pub async fn pause_agent_run(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &PauseAgentRunInput,
    ) -> Result<PauseAgentRunSettlement, PauseAgentRunError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for PauseAgentRunInput {
    const SPEC: CommandSpec<PauseAgentRunError> = CommandSpec {
        kind: CommandKind::PauseAgentRun,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "agent_run_paused",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = PauseAgentRunError;
    type Profile = ActivityOnly;
    type Applied = ();
    /// The new fence generation of the Run.
    type Plan = u64;
    type Settlement = PauseAgentRunSettlement;
    type Reads = LockedAgentRun;
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<LockedAgentRun, PauseAgentRunError> {
        lock_agent_run(client, &envelope.project_scope, &self.run_id).await
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        run: LockedAgentRun,
    ) -> Result<Classification<Self>, PauseAgentRunError> {
        let outcome = classify_pause_agent_run(run.lifecycle);
        Ok(Classification {
            outcome: outcome.map_applied(|()| ((), run.next_fence)),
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
        let write = ActivityWrite {
            activity: serde_json::json!({
                "run_id": self.run_id,
                "fence_generation": fence_generation.to_string(),
            }),
            effect: PauseAgentRunApplied {
                run_id: self.run_id.clone(),
                fence_generation,
            },
        };
        Ok(CommandWrite::with_rows(
            write,
            |input: &Self, client, envelope| {
                Box::pin(async move {
                    let (scope, run) = (&envelope.project_scope, input.run_id.as_str());
                    fence_agent_runs(client, scope, &[run], FencedStatus::Paused).await
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<PauseAgentRunApplied, ReplayFault> {
        Ok(PauseAgentRunApplied {
            run_id: replay.activity_uuid("run_id")?,
            fence_generation: replay.activity_u64("fence_generation")?,
        })
    }
}
