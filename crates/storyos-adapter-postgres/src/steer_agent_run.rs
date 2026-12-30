use std::convert::Infallible;
use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunControlRefusal, ProjectCommandEnvelope, ProjectCommandError, RefusableCommandError,
    SteerAgentRunError, SteerAgentRunInput, SteerAgentRunSettlement, SteeringRetained,
};
use storyos_core::{
    CONTEXT_ITEM_TOKEN_LIMIT, SteerAgentRunConflict, SteerAgentRunNoEffect, SteeringReader,
    TransitionOutcome, classify_steer_agent_run,
};

use crate::PostgresProjectReader;
use crate::agent_run_control::{LockedAgentRun, lock_agent_run};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, Admission, AppliedVariant, Classification, CommandResponse,
    CommandSpec, CommandWrite, LockedProject, ProjectActionClass, ProjectCommand, ReceiptHeads,
    ReplayEffect, ZeroReceipt, settle_project_command, unavailable,
};

const ACTIVITY_KIND: &str = "agent_run_steering_retained";

impl PostgresProjectReader {
    /// Settles one steerAgentRun. A missing AgentRun, another conversation, an input above the
    /// Context item bound, and a Run with more than eight references are refusals before
    /// Admission.
    pub async fn steer_agent_run(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &SteerAgentRunInput,
    ) -> Result<SteerAgentRunSettlement, SteerAgentRunError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for SteerAgentRunInput {
    const SPEC: CommandSpec<SteerAgentRunError> = CommandSpec {
        kind: CommandKind::SteerAgentRun,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: ACTIVITY_KIND,
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = SteerAgentRunError;
    type Profile = ActivityOnly;
    type Plan = ();
    type Applied = Infallible;
    type Settlement = SteerAgentRunSettlement;
    type Reads = SteeringReads;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<SteeringReads, SteerAgentRunError> {
        let (run, retained, references) = tokio::join!(
            biased;
            lock_agent_run(client, &envelope.project_scope, &self.run_id),
            retained_inputs(client, envelope, &self.run_id),
            async {
                match &self.selection_references {
                    Some(added) => run_references(client, envelope, &self.run_id, added).await,
                    None => Ok(Vec::new()),
                }
            },
        );
        let (run, (last_position, characters)) = (run?, retained?);
        Ok(SteeringReads {
            run,
            last_position,
            characters,
            references: references?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        reads: SteeringReads,
    ) -> Result<Classification<Self>, SteerAgentRunError> {
        let (run, refused) = (reads.run, RefusableCommandError::RefusedBeforeAdmission);
        if self.conversation_id != run.conversation_id {
            return Err(refused(AgentRunControlRefusal::MissingRun));
        }
        let active = (run.active_decision_position.parse::<u64>()).map_err(unavailable)?;
        // The input is after the active RunStep and after each earlier input.
        let input_position = active.max(reads.last_position) + 1;
        let outcome =
            classify_steer_agent_run(run.lifecycle, SteeringReader::at(input_position, run.place));
        let mut classification = Classification {
            outcome: outcome.map_applied(|applied| match applied {}),
            admission: Admission::Project(ProjectActionClass::AgentRunControl),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
            zero_rows: None,
        };
        if let TransitionOutcome::NoEffect(SteerAgentRunNoEffect::SteeringRetained) =
            classification.outcome
        {
            let run_message = run.author_message.chars().count() as u64;
            let message = self.author_message.chars().count() as u64;
            if run_message + reads.characters + message + 1 > CONTEXT_ITEM_TOKEN_LIMIT {
                return Err(refused(AgentRunControlRefusal::InputLimit));
            }
            if reads.references.len() > storyos_core::SELECTION_REFERENCE_LIMIT {
                return Err(refused(AgentRunControlRefusal::ReferenceLimit));
            }
            classification.zero_receipt =
                retained_input(self, envelope, &run.run_id, input_position);
            let run_id = run.run_id;
            classification.zero_rows = Some(Box::new(move |client, envelope| {
                Box::pin(resume_paused_run(client, envelope, run_id))
            }));
        }
        Ok(classification)
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        _plan: (),
        applied: Infallible,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        match applied {}
    }

    fn decode(&self, _replay: &CommandReplay) -> Result<Infallible, ReplayFault> {
        Err(ReplayFault::BindingConflict)
    }

    fn decode_zero_authority_effect(
        &self,
        replay: &CommandReplay,
    ) -> Result<Option<SteeringRetained>, ReplayFault> {
        match replay.outcome::<SteerAgentRunNoEffect, SteerAgentRunConflict, Infallible>(
            Self::SPEC.applied,
        )? {
            TransitionOutcome::NoEffect(SteerAgentRunNoEffect::SteeringRetained) => {
                Ok(Some(SteeringRetained {
                    run_id: replay.activity_uuid("run_id")?,
                    steering_input_id: replay.activity_uuid("steering_input_id")?,
                    input_position: replay.activity_u64("input_position")?,
                }))
            }
            TransitionOutcome::Conflicted(SteerAgentRunConflict::TerminalRun) => Ok(None),
            TransitionOutcome::Applied(()) => Err(ReplayFault::BindingConflict),
            TransitionOutcome::Refused(reason) => match reason {},
        }
    }
}

/// The facts of a steering input. The reads need no answer of each other, because they have one
/// snapshot. When the Run is newer, its lock ends the transaction. When another message is newer, the
/// lock of the counters ends it.
pub(crate) struct SteeringReads {
    run: LockedAgentRun,
    /// The position of the last input that the Run retains, or 0.
    last_position: u64,
    /// The characters of the inputs that the Run retains, with one separator for each input.
    characters: u64,
    /// The references of the Run with those of this input.
    references: Vec<storyos_core::SelectionReference>,
}

/// The effect of a retained input, and its Activity record.
fn retained_input(
    input: &SteerAgentRunInput,
    envelope: &ProjectCommandEnvelope,
    run_id: &str,
    input_position: u64,
) -> ZeroReceipt<SteeringRetained> {
    let effect = SteeringRetained {
        run_id: run_id.to_owned(),
        steering_input_id: envelope.ids.author_command_admission_id.clone(),
        input_position,
    };
    // The Worker reads these keys, with the input position as decimal text.
    let mut activity = serde_json::json!({
        "kind": ACTIVITY_KIND,
        "run_id": effect.run_id,
        "conversation_id": input.conversation_id,
        "steering_input_id": effect.steering_input_id,
        "input_position": effect.input_position.to_string(),
        "author_message": input.author_message,
    });
    if let Some(references) = &input.selection_references {
        activity["selection_references"] = serde_json::json!(references);
    }
    ZeroReceipt::Activity { effect, activity }
}

/// Resumes a paused Run. The fence token does not change, so a Worker claim of the Run stays valid.
async fn resume_paused_run(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    run_id: String,
) -> Result<(), ProjectCommandError> {
    let scope = &envelope.project_scope;
    let resumed = client
        .execute(
            // The Run works again, so the settlement of its paused recovery ends.
            "UPDATE storyos.agent_runs SET status = 'queued', wakeup_pending = true, settlement = NULL
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND status = 'paused'",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await;
    resumed.map(|_| ()).map_err(unavailable)
}

/// The last position and the characters of the inputs that the Run retains.
async fn retained_inputs(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    run_id: &str,
) -> Result<(u64, u64), ProjectCommandError> {
    let scope = &envelope.project_scope;
    let row = client
        .query_one(
            "SELECT COALESCE(max((payload->>'input_position')::bigint), 0),
                    COALESCE(sum(char_length(payload->>'author_message') + 1), 0)
               FROM storyos.project_activity_event_payloads
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND event_kind = 'agent_run_steering_retained'
                AND (payload->>'run_id')::uuid = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    let number = |index| u64::try_from(row.get::<_, i64>(index)).map_err(unavailable);
    Ok((number(/*index*/ 0)?, number(/*index*/ 1)?))
}

/// The references of the Run at its active decision, then the references of each retained input
/// that the Run has not read yet, then `added`.
async fn run_references(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    run_id: &str,
    added: &[storyos_core::SelectionReference],
) -> Result<Vec<storyos_core::SelectionReference>, ProjectCommandError> {
    let scope = &envelope.project_scope;
    let params: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [
        &scope.owner_user_id.as_ref(),
        &scope.project_id.as_ref(),
        &run_id,
    ];
    let (requirement, retained) = tokio::join!(
        biased;
        client.query_opt(
            "SELECT requirement.payload::text
               FROM storyos.operation_requirements AS requirement
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id, run_id)
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND requirement.requirement_role = 'primary'
                AND requirement.decision_position = run.active_decision_position",
            &params,
        ),
        client.query(
            "SELECT (input.payload->'selection_references')::text
               FROM storyos.project_activity_event_payloads AS input
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id)
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid AND input.payload->>'run_id' = run.run_id::text
                AND input.event_kind = 'agent_run_steering_retained'
                AND (input.payload->>'input_position')::numeric > run.active_decision_position
                AND input.payload ? 'selection_references'
              ORDER BY (input.payload->>'input_position')::numeric",
            &params,
        ),
    );
    let mut references = match requirement.map_err(unavailable)? {
        Some(row) => {
            let payload: serde_json::Value =
                serde_json::from_str(&row.get::<_, String>(/*idx*/ 0)).map_err(unavailable)?;
            storyos_core::decode_assembly_record(&payload)
                .ok_or_else(|| unavailable("the active Operation Requirement is unavailable"))?
                .operation_requirement
                .selection_references
                .into_iter()
                .flatten()
                .map(|admitted| admitted.reference)
                .collect()
        }
        None => Vec::new(),
    };
    for row in retained.map_err(unavailable)? {
        let added: Vec<storyos_core::SelectionReference> =
            serde_json::from_str(&row.get::<_, String>(/*idx*/ 0)).map_err(unavailable)?;
        references = storyos_core::merge_steering_references(references, &added);
    }
    Ok(storyos_core::merge_steering_references(references, added))
}
