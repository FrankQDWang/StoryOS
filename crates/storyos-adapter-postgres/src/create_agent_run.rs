use std::collections::BTreeSet;

use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunReadStore, AgentRunRecord, CommandTransactionError, ConversationSelection,
    CreateAgentRunApplied, CreateAgentRunCommandError, CreateAgentRunError, CreateAgentRunInput,
    CreateAgentRunSettlement, ProjectAssistanceRecord, ProjectCommandEnvelope, ProjectCommandError,
    ProjectScope, RefusableCommandError, SubrunRecord,
};
use storyos_core::{
    AssistanceAvailability, ChapterAdmission, ConversationAdmission,
    CreateAgentRun as CoreCreateAgentRun, CreateAgentRunRefusal, create_agent_run,
};

use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, Admission, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectActionClass, ProjectCommand,
    ReceiptHeads, ReplayEffect, ZeroReceipt, settle_project_command, unavailable,
};
use crate::listed_chapters::{WorkingChapters, reserved_blocks};
use crate::project_destination_binding::binding_offers;
use crate::project_research_binding::{ResearchPlan, insert_research_binding, research_plan};
use crate::update_project_assistance::{
    assistance_record, read_assistance_record, read_assistance_row,
};

use super::*;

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
    /// Settles one createAgentRun. A refusal of its facts and a transaction race are refusals
    /// before Admission.
    pub async fn create_agent_run(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CreateAgentRunInput,
    ) -> Result<CreateAgentRunSettlement, CreateAgentRunCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

impl AgentRunReadStore for PostgresProjectReader {
    async fn read_agent_run(
        &self,
        scope: &ProjectScope,
        run_id: &str,
        selection: &storyos_application::AgentRunReadSelection,
    ) -> Result<Option<AgentRunRecord>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = read::load_agent_run(&client, scope, run_id, selection).await;
        end_agent_run_read(&client, result).await
    }

    async fn read_subrun(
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
    const SPEC: CommandSpec<CreateAgentRunCommandError> = CommandSpec {
        kind: CommandKind::CreateAgentRun,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "agent_run_created",
        replay_effect: ReplayEffect::Query(supersession::REPLAY_EFFECT),
        response: CommandResponse::Project,
        contention_refusal: Some(|| {
            RefusableCommandError::RefusedBeforeAdmission(CreateAgentRunRefusal::ConversationBusy)
        }),
        receipt_payload: "{}",
    };
    type Error = CreateAgentRunCommandError;
    type Profile = ActivityOnly;
    type Applied = ();
    type Plan = (
        AssistancePlan,
        Vec<storyos_core::SkillRequirement>,
        CreateAgentRunApplied,
        StartReads,
    );
    type Settlement = CreateAgentRunSettlement;
    type Reads = StartReads;
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<StartReads, CreateAgentRunCommandError> {
        // A boxed read keeps the future of the sequence small on the stack.
        Ok(Box::pin(read_start(client, envelope, self)).await?)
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
            conversation: reads.conversation,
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
        let (applied, uses_memory) = (reads.identities.take())
            .ok_or_else(|| unavailable("the Conversation has no Memory settings"))?;
        reads.memory_revision = reads.memory_revision.filter(|_| uses_memory);
        if reads.memory_revision.is_none() {
            reads.facts.memory.clear();
        }
        // The Host refuses a Run whose Working Target has no text at the admission before a model
        // request, so a version of such a turn is refused before Admission (ADR 0138). A message
        // keeps the answer of the Host.
        let working = &reads.facts.working;
        if matches!(self.place, storyos_application::RunPlace::VersionOf { .. })
            && place::working_target_unavailable(
                client,
                scope,
                working,
                self.selection_references.as_deref(),
                self.passage_targets.as_deref(),
            )
            .await
            .map_err(sequence_error)?
        {
            return Err(refused(CreateAgentRunRefusal::WorkingTargetUnavailable));
        }
        // `earlier_skills` is empty when no Run comes before the new Run. A branch carries the
        // Skills of the path that ends at its branch point (ADR 0137).
        let earlier = (reads.earlier_skills.iter())
            .map(|stored| serde_json::from_str(stored).map_err(unavailable))
            .collect::<Result<Vec<_>, _>>()?;
        skill_requirements.extend(storyos_core::conversation_skill_requirements(
            &earlier,
            &skill_requirements,
        ));
        let assistance = match reads.assistance.take() {
            Some((record, true)) => AssistancePlan::Current(record),
            replaced => AssistancePlan::Bind {
                revision: replaced.map_or(0, |(record, _)| record.revision) + 1,
                destination: (self.destination.clone())
                    .ok_or(refused(CreateAgentRunRefusal::AssistanceUnavailable))?,
            },
        };
        Ok(Classification {
            outcome: outcome
                .map_applied(|()| ((), (assistance, skill_requirements, applied, reads))),
            admission: Admission::Project(ProjectActionClass::AgentRunStart),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
            zero_rows: None,
        })
    }

    async fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        (assistance, skill_requirements, mut applied, mut reads): Self::Plan,
        _applied: (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let scope = &envelope.project_scope;
        if let ResearchPlan::Bind(offer) = reads.research {
            insert_research_binding(client, envelope, offer)
                .await
                .map_err(unavailable)?;
        }
        if let Some(registration) = reads.embedding {
            crate::project_embedding_binding::insert_embedding_binding(
                client,
                &envelope.project_scope,
                registration,
            )
            .await
            .map_err(unavailable)?;
        }
        let assistance = match assistance {
            AssistancePlan::Current(record) => record,
            AssistancePlan::Bind {
                revision,
                destination,
            } => {
                let record =
                    bind_deployment_destination(client, envelope, &destination, revision).await?;
                // A background start refused the old route and wrote no Run, so the rows that it
                // left with no due time become due on the new route (ADR 0097).
                crate::memory_work_due::mark_due_after_rebind(client, &envelope.project_scope)
                    .await
                    .map_err(unavailable)?;
                record
            }
        };
        let run = applied.clone();
        let instruction_revision_id =
            (reads.facts.instruction.as_ref()).map(|revision| revision.revision_id.clone());
        let write_run = async || {
            write::persist_conversation_and_run(
                client,
                envelope,
                self,
                &run,
                &assistance.grant_id,
                &assistance.project_model_use_binding_revision,
                instruction_revision_id.as_deref(),
            )
            .await
            .map_err(sequence_error)
        };
        // Each `join!` sends its statements with no wait between them, and each `?` comes in
        // their order.
        let version = matches!(self.place, storyos_application::RunPlace::VersionOf { .. });
        if version {
            // The closure comes before the context, so each freed Block is a target (ADR 0139).
            let (written, closed, reserved) = tokio::join!(
                biased;
                write_run(),
                supersession::close_at_place(client, scope, &self.place, applied),
                reserved_blocks(client, scope),
            );
            written?;
            applied = closed.map_err(sequence_error)?;
            reads.facts.working.reserved = reserved.map_err(sequence_error)?;
        }
        let context = context::PassageContextInput {
            project_scope: scope,
            run_id: &self.run_id,
            chapter_id: &self.chapter_id,
            author_message: &self.author_message,
            receipt_id: &envelope.ids.receipt_id,
            decision_position: "0",
            passage_targets: self.passage_targets.as_deref(),
            candidate_target: None,
            selection_references: self.selection_references.as_deref(),
            skill_requirements: &skill_requirements,
            memory_revision: reads.memory_revision,
            tool_results: None,
            run_facts: context::RunFacts::Start(&reads.facts),
        };
        let destination = &assistance.processing_destination_identity;
        let (written, pinned, assembled) = tokio::join!(
            biased;
            async {
                match version {
                    true => Ok(()),
                    false => write_run().await,
                }
            },
            crate::skill_package_snapshot::pin_skill_catalog(
                client,
                envelope,
                &self.run_id,
                &self.skills,
                &reads.stored_skills,
            ),
            context::persist_current_passage_assembly(client, &context, destination),
        );
        written?;
        pinned?;
        assembled.map_err(sequence_error)?;
        Ok(CommandWrite::new(ActivityWrite {
            activity: serde_json::json!({
                "project_agent_id": applied.project_agent_id,
                "conversation_id": applied.conversation_id,
                "memory_settings_revision": applied.memory_settings_revision,
                "run_id": applied.run_id,
            }),
            effect: applied,
        }))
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

/// The facts of a Run start, from the reads that go with the claim of its key.
pub(crate) struct StartReads {
    /// The assistance record, and whether its binding has the records of the deployment.
    assistance: Option<(ProjectAssistanceRecord, bool)>,
    conversation: ConversationAdmission,
    earlier_skills: Vec<String>,
    identities: Option<(CreateAgentRunApplied, bool)>,
    research: ResearchPlan,
    embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    stored_skills: BTreeSet<String>,
    /// The Memory revision that the Run pins when its Conversation uses Memory.
    memory_revision: Option<u64>,
    facts: context::StartFacts,
}

/// Sends each read of a start with no wait between them. Each `?` comes in the order of the
/// statements, so an error is the error of the statement that failed, not the 25P02 of a later
/// statement.
async fn read_start(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &CreateAgentRunInput,
) -> Result<StartReads, ProjectCommandError> {
    let (scope, place) = (&envelope.project_scope, &command.place);
    let (kind, named) = crate::agent_run_path::place_params(place);
    let existing = match &command.conversation {
        ConversationSelection::New => None,
        ConversationSelection::Existing { conversation_id } => Some(conversation_id.as_str()),
    };
    let (
        assistance,
        conversation,
        earlier_skills,
        earlier_turns,
        identities,
        research,
        embedding,
        instruction,
        memory,
        working,
        stored_skills,
        memory_head,
    ) = tokio::join!(
        biased;
        read_assistance_row(client, scope),
        place::place_admission(client, scope, existing, &command.run_id, place),
        read::earlier_skill_requirements(client, scope, existing, place),
        earlier_turns::read(client, scope, [None, existing, Some(kind), named]),
        write::run_identities(client, envelope, command),
        research_plan(client, scope, command.research),
        crate::project_embedding_binding::embedding_plan(client, scope, command.embedding),
        project_instruction_binding(client, envelope),
        crate::memory_entries::read_memory_index(
            client,
            scope,
            crate::memory_entries::NEWEST_MEMORY_REVISION,
            storyos_core::AgentRunKind::Author,
        ),
        WorkingChapters::read(
            client,
            scope,
            &command.chapter_id,
            &command.author_message,
            command.passage_targets.as_deref(),
            command.selection_references.as_deref(),
        ),
        crate::skill_package_snapshot::stored_digests(client, scope, &command.skills),
        crate::memory_entries::memory_head(client, scope),
    );
    let assistance = match assistance.map_err(unavailable)? {
        Some(row) => Some((
            assistance_record(&row).map_err(unavailable)?,
            (command.destination.as_ref())
                .is_some_and(|destination| binding_offers(&row, destination)),
        )),
        None => None,
    };
    let (conversation, earlier_skills) = (conversation?, earlier_skills?);
    let earlier_turns = earlier_turns.map_err(sequence_error)?;
    Ok(StartReads {
        assistance,
        conversation,
        earlier_skills,
        identities: identities.map_err(sequence_error)?,
        research: research?,
        embedding: embedding?,
        facts: context::StartFacts {
            instruction: instruction?,
            catalog: crate::skill_package_snapshot::offered_catalog(&command.skills),
            earlier_turns,
            memory: memory.map_err(unavailable)?,
            working: working.map_err(sequence_error)?,
        },
        stored_skills: stored_skills?,
        memory_revision: storyos_core::memory_revision_pin(
            /*use_enabled*/ true,
            memory_head.map_err(unavailable)?,
        ),
    })
}

/// The assistance record whose grant and Model Use Binding revision the Run captures.
pub(crate) enum AssistancePlan {
    Current(ProjectAssistanceRecord),
    /// The Project has no binding, or its binding records differ from the deployment destination.
    Bind {
        revision: u64,
        destination: storyos_core::DeploymentDestination,
    },
}

/// Makes the deployment destination current with an available policy revision (ADR 0048).
async fn bind_deployment_destination(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    destination: &storyos_core::DeploymentDestination,
    revision: u64,
) -> Result<ProjectAssistanceRecord, ProjectCommandError> {
    let decision = crate::project_destination_binding::insert_destination_binding(
        client,
        envelope,
        destination,
    )
    .await
    .map_err(unavailable)?;
    crate::update_project_assistance::insert_policy_revision(
        client,
        envelope,
        AssistanceAvailability::Available,
        revision,
        Some(&decision),
    )
    .await?;
    read_assistance_record(client, &envelope.project_scope)
        .await
        .map_err(unavailable)?
        .ok_or_else(|| unavailable(std::io::Error::other("the new binding is not current")))
}

/// The Project Instruction Revision that the new Run binds: the current Revision of the
/// Project, or `None` for "none configured" (ADR 0094).
async fn project_instruction_binding(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
) -> Result<Option<storyos_core::BoundInstruction>, ProjectCommandError> {
    let current =
        crate::update_project_instruction::read_current_revision(client, &envelope.project_scope)
            .await
            .map_err(unavailable)?;
    Ok(current
        .map(|revision| storyos_core::BoundInstruction {
            revision_id: revision.instruction_revision_id,
            text: revision.text,
        })
        .filter(|revision| storyos_core::project_instruction_binding(Some(revision)).is_some()))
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
