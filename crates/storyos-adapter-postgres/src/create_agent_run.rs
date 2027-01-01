use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunRecord, CommandTransactionError, CreateAgentRunApplied, CreateAgentRunCommandError,
    CreateAgentRunError, CreateAgentRunInput, CreateAgentRunSettlement, ProjectCommandEnvelope,
    ProjectCommandError, ProjectScope, RefusableCommandError, SubrunRecord,
};
use storyos_core::{
    ChapterAdmission, CreateAgentRun as CoreCreateAgentRun, CreateAgentRunRefusal, create_agent_run,
};

use super::*;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, Admission, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectActionClass, ProjectCommand,
    ReceiptHeads, ReplayEffect, ZeroReceipt, settle_project_command, unavailable,
};

#[path = "agent_trace.rs"]
mod agent_trace;
pub use agent_trace::{AgentTraceCandidate, AgentTraceSelection, AgentTraceSummary};
#[path = "agent_trace_calls.rs"]
mod agent_trace_calls;
pub use agent_trace_calls::{AgentTraceCall, AgentTraceCalls};
#[path = "agent_trace_evidence.rs"]
mod agent_trace_evidence;
pub use agent_trace_evidence::{AgentTraceEvidence, AgentTraceView};
#[path = "agent_trace_item.rs"]
mod agent_trace_item;
pub use agent_trace_item::{AgentTraceContent, AgentTraceItem};
#[path = "agent_trace_manuscript.rs"]
mod agent_trace_manuscript;
pub use agent_trace_manuscript::{
    AgentTraceDelivery, AgentTraceDraft, AgentTraceFirstParagraph, AgentTraceManuscript,
    AgentTraceManuscriptCall, AgentTraceMemoryUse, AgentTraceRequest, AgentTraceRequestState,
    AgentTraceResearchCitation, AgentTraceScope, AgentTraceTokens, AgentTraceUsage,
};
#[path = "agent_trace_manuscript_facts.rs"]
mod agent_trace_manuscript_facts;
#[path = "agent_trace_progress.rs"]
mod agent_trace_progress;
pub use agent_trace_progress::AgentTraceProgress;
#[path = "agent_trace_steps.rs"]
mod agent_trace_steps;
pub use agent_trace_steps::{AgentTraceAttempt, AgentTraceSteps};
#[path = "create_agent_run_assembled.rs"]
mod assembled;
#[path = "create_agent_run_context.rs"]
pub(crate) mod context;
#[path = "create_agent_run_conversation_read.rs"]
mod conversation_read;
#[path = "agent_run_earlier_turns.rs"]
pub(crate) mod earlier_turns;
#[path = "create_agent_run_place.rs"]
pub(crate) mod place;
#[path = "create_agent_run_read.rs"]
mod read;
#[path = "create_agent_run_start.rs"]
mod start;
use start::{StartPlan, StartReads};
#[path = "create_agent_run_supersession.rs"]
pub(crate) mod supersession;
#[cfg(test)]
pub(crate) use read::run_read_items;
#[path = "create_agent_run_read_groups.rs"]
mod read_groups;
#[path = "create_agent_run_write.rs"]
mod write;

#[cfg(test)]
#[path = "create_agent_run_read_tests.rs"]
mod read_tests;

#[cfg(test)]
#[path = "create_agent_run_wait_tests.rs"]
mod wait_tests;

#[cfg(test)]
#[path = "create_agent_run_read_wait_tests.rs"]
mod read_wait_tests;

#[cfg(test)]
#[path = "create_agent_run_read_unused_rows_tests.rs"]
mod read_unused_rows_tests;

impl PostgresProjectReader {
    /// Settles one createAgentRun. A refusal of its facts is a refusal before Admission.
    pub async fn create_agent_run(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CreateAgentRunInput,
    ) -> Result<CreateAgentRunSettlement, CreateAgentRunCommandError> {
        settle_project_command(self, envelope, input).await
    }

    pub async fn read_agent_run(
        &self,
        scope: &ProjectScope,
        run_id: &str,
        selection: &storyos_application::AgentRunReadSelection,
    ) -> Result<Option<AgentRunRecord>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = read::load_agent_run(&client, scope, run_id, selection).await;
        end_agent_run_read(&client, result).await
    }

    /// The Subrun `subrun_id` of a Run of the author of the Project, or `None` for each other
    /// identity.
    pub async fn read_subrun(
        &self,
        scope: &ProjectScope,
        subrun_id: &str,
    ) -> Result<Option<SubrunRecord>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = crate::subrun_read::read(&client, scope, subrun_id).await;
        end_agent_run_read(&client, result).await
    }
}

pub use place::TurnRequest;

impl PostgresProjectReader {
    /// The Conversation read of ADR 0115 on one connection in one read-only transaction.
    pub(crate) async fn read_conversation_runs(
        &self,
        scope: &ProjectScope,
        conversation_id: &str,
        through_run_id: Option<&str>,
        limit: usize,
    ) -> Result<Option<storyos_application::StoredConversationRuns>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result =
            conversation_read::read(&client, scope, conversation_id, through_run_id, limit).await;
        end_agent_run_read(&client, result).await
    }

    /// A connection in a read-only transaction in the scope of the Project.
    async fn begin_agent_run_read(
        &self,
        scope: &ProjectScope,
    ) -> Result<PooledClient, CreateAgentRunError> {
        let client = self
            .connect_for_command()
            .await
            .map_err(agent_run_transaction_error)?;
        client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await
            .map_err(agent_run_database_error)?;
        if let Err(error) = set_project_scope(&client, scope).await {
            let _rollback = client.batch_execute("ROLLBACK").await;
            return Err(agent_run_transaction_error(error));
        }
        Ok(client)
    }
}

/// Ends the read transaction of `client`: it commits after a read, and it rolls back after an
/// error.
async fn end_agent_run_read<T>(
    client: &PooledClient,
    result: Result<T, CreateAgentRunError>,
) -> Result<T, CreateAgentRunError> {
    match &result {
        Ok(_) => client
            .batch_execute("COMMIT")
            .await
            .map_err(agent_run_database_error)?,
        Err(_) => {
            let _rollback = client.batch_execute("ROLLBACK").await;
        }
    }
    result
}

impl ProjectCommand for CreateAgentRunInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::CreateAgentRun,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "agent_run_created",
        replay_effect: ReplayEffect::Query(supersession::REPLAY_EFFECT),
        response: CommandResponse::Project,
        receipt_payload: "{}",
    };
    type Error = CreateAgentRunCommandError;
    type Profile = ActivityOnly;
    type Applied = ();
    type Plan = StartPlan;
    type Settlement = CreateAgentRunSettlement;
    type Reads = StartReads;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<StartReads, CreateAgentRunCommandError> {
        // A boxed read keeps the future of the sequence small on the stack.
        Ok(Box::pin(start::read(client, envelope, self)).await?)
    }

    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        mut reads: StartReads,
    ) -> Result<Classification<Self>, CreateAgentRunCommandError> {
        let scope = &envelope.project_scope;
        let refused = RefusableCommandError::RefusedBeforeAdmission;
        let outcome = create_agent_run(&CoreCreateAgentRun {
            assistance: place::assistance_admission(
                reads.assistance.as_ref().map(|(record, _)| record),
                self.destination.as_ref(),
            ),
            conversation: std::mem::take(&mut reads.conversation),
            chapter: if project.current_chapter_id.as_deref() == Some(self.chapter_id.as_str()) {
                ChapterAdmission::Current
            } else {
                ChapterAdmission::Invalid
            },
        })
        .map_err(refused)?;
        let mut skill_requirements =
            storyos_core::admit_skill_selections(&self.skills, &self.skill_selections).map_err(
                |storyos_core::SkillSelectionUnavailable| {
                    refused(CreateAgentRunRefusal::SkillSelectionUnavailable)
                },
            )?;
        let applied = (reads.applied.take())
            .ok_or_else(|| unavailable("the Conversation has no Memory settings"))?;
        let upgraded = reads.facts.working.upgrade(client, scope).await;
        upgraded.map_err(sequence_error)?;
        // The Host refuses a Run whose Working Target has no text at the admission before a model
        // request, so a version of such a turn is refused before Admission (ADR 0138). A message
        // keeps the answer of the Host.
        let working = &reads.facts.working;
        let is_version = matches!(self.place, storyos_application::RunPlace::VersionOf { .. });
        let references = reads.references.as_deref();
        if is_version
            && place::working_target_unavailable(
                client,
                scope,
                working,
                references,
                self.passage_targets.as_deref(),
            )
            .await
            .map_err(sequence_error)?
        {
            return Err(refused(CreateAgentRunRefusal::WorkingTargetUnavailable));
        }
        let insertion_point = match &self.insertion_point {
            Some(point) => Some(
                crate::insertion_point::follow(client, scope, working, point)
                    .await
                    .map_err(sequence_error)?
                    .ok_or_else(|| refused(CreateAgentRunRefusal::InvalidChapterJoin))?,
            ),
            None => None,
        };
        // `earlier_skills` is empty when no Run comes before the new Run. A branch carries the
        // Skills of the path that ends at its branch point (ADR 0137).
        let earlier = (reads.earlier_skills.iter())
            .map(|stored| serde_json::from_str(stored).map_err(unavailable))
            .collect::<Result<Vec<_>, _>>()?;
        skill_requirements.extend(storyos_core::conversation_skill_requirements(
            &earlier,
            &skill_requirements,
        ));
        let context = context::PassageContextInput {
            project_scope: scope,
            run_id: &self.run_id,
            chapter_id: &self.chapter_id,
            author_message: &self.author_message,
            receipt_id: &envelope.ids.receipt_id,
            decision_position: "0",
            passage_targets: self.passage_targets.as_deref(),
            limited_blocks: &[],
            selection_references: references,
            place: storyos_core::GivenPlace::Request(insertion_point.as_ref()),
            skill_requirements: &skill_requirements,
            memory_revision: reads.memory_revision,
            tool_results: None,
            shown_chapters: &[],
            run_facts: context::RunFacts::Start(&reads.facts),
        };
        // `StartPlan::write` sets the destination, because its identity can be new.
        let record = Box::pin(context::assemble(client, &context, ""))
            .await
            .map_err(sequence_error)?;
        let plan = StartPlan {
            reads,
            applied,
            record,
        };
        Ok(Classification {
            outcome: outcome.map_applied(|()| ((), plan)),
            admission: Admission::Project(ProjectActionClass::AgentRunStart),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
            zero_rows: None,
        })
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        plan: StartPlan,
        _applied: (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let applied = plan.applied.clone();
        let write = ActivityWrite {
            activity: serde_json::json!({
                "project_agent_id": applied.project_agent_id,
                "conversation_id": applied.conversation_id,
                "memory_settings_revision": applied.memory_settings_revision,
                "run_id": applied.run_id,
            }),
            effect: applied,
        };
        Ok(CommandWrite::with_rows(
            write,
            move |input: &Self, client, envelope| Box::pin(plan.write(client, envelope, input)),
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<CreateAgentRunApplied, ReplayFault> {
        let applied = CreateAgentRunApplied {
            project_agent_id: replay.activity_uuid("project_agent_id")?,
            conversation_id: replay.activity_uuid("conversation_id")?,
            memory_settings_revision: replay.activity_uuid("memory_settings_revision")?,
            run_id: replay.activity_uuid("run_id")?,
            closed_proposal_ids: supersession::replayed_closed_proposal_ids(replay)?,
        };
        if replay.effect_text("run_id")?.as_deref() != Some(applied.run_id.as_str()) {
            return Err(ReplayFault::Unavailable(
                "the AgentRun of the applied Receipt is missing".into(),
            ));
        }
        Ok(applied)
    }
}

fn sequence_error(error: CreateAgentRunError) -> ProjectCommandError {
    match error {
        CreateAgentRunError::BindingConflict => ProjectCommandError::BindingConflict,
        CreateAgentRunError::Unavailable(source) => ProjectCommandError::Unavailable(source),
    }
}

fn agent_run_transaction_error(error: CommandTransactionError) -> CreateAgentRunError {
    CreateAgentRunError::Unavailable(Box::new(error))
}

pub(crate) fn agent_run_database_error(error: tokio_postgres::Error) -> CreateAgentRunError {
    CreateAgentRunError::Unavailable(Box::new(error))
}

/// Whether the database refused the statement of `error` only because an earlier statement of
/// the transaction failed (`25P02`).
fn after_earlier_failure(error: &CreateAgentRunError) -> bool {
    match error {
        CreateAgentRunError::Unavailable(source) => {
            source
                .downcast_ref::<tokio_postgres::Error>()
                .and_then(tokio_postgres::Error::code)
                == Some(&tokio_postgres::error::SqlState::IN_FAILED_SQL_TRANSACTION)
        }
        CreateAgentRunError::BindingConflict => false,
    }
}

/// Gives the error of `result` when the step of `result` failed by itself, and keeps `result`
/// when it is a value or the error `25P02` that an earlier failure caused.
///
/// The reads of a group go together, so a read that sends a second statement can send it after
/// the failed statement of a later read, and that second statement gets `25P02`. A group takes
/// each result through this function in statement order before it takes each result with `?`,
/// so it gives the error of the step that failed (#2117).
pub(crate) fn own_failure<T>(
    result: Result<T, CreateAgentRunError>,
) -> Result<Result<T, CreateAgentRunError>, CreateAgentRunError> {
    match result {
        Err(error) if !after_earlier_failure(&error) => Err(error),
        Ok(_) | Err(_) => Ok(result),
    }
}

/// The values of `results`, or the error of the first step that failed by itself.
pub(crate) fn in_statement_order<T>(
    results: Vec<Result<T, CreateAgentRunError>>,
) -> Result<Vec<T>, CreateAgentRunError> {
    let results = results
        .into_iter()
        .map(own_failure)
        .collect::<Result<Vec<_>, _>>()?;
    results.into_iter().collect()
}

pub(crate) fn agent_run_parse_error(
    error: impl std::error::Error + Send + Sync + 'static,
) -> CreateAgentRunError {
    CreateAgentRunError::Unavailable(Box::new(error))
}
