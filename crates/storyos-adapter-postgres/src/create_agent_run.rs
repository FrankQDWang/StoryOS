use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunReadStore, AgentRunRecord, ConversationSelection, CreateAgentRunApplied,
    CreateAgentRunCommandError, CreateAgentRunError, CreateAgentRunInput, CreateAgentRunSettlement,
    ProjectAssistanceRecord, ProjectCommandChallengeError, ProjectCommandEnvelope,
    ProjectCommandError, ProjectScope, RefusableCommandError, SubrunRecord,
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
use crate::project_research_binding::{ResearchPlan, insert_research_binding, research_plan};
use crate::update_project_assistance::read_assistance_record;

use super::*;

#[path = "create_agent_run_assembled.rs"]
mod assembled;
#[path = "create_agent_run_context.rs"]
pub(crate) mod context;
#[path = "create_agent_run_conversation_read.rs"]
mod conversation_read;
#[path = "agent_run_earlier_turns.rs"]
pub(crate) mod earlier_turns;
#[path = "create_agent_run_place.rs"]
mod place;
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
            .connect_challenge()
            .await
            .map_err(agent_run_challenge_error)?;
        client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await
            .map_err(agent_run_database_error)?;
        if let Err(error) = set_challenge_scope_on_client(&client, scope).await {
            let _rollback = client.batch_execute("ROLLBACK").await;
            return Err(agent_run_challenge_error(error));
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
        // The Proposals that the admission closed (ADR 0139), each one time: an Undo of a
        // candidate edit after the closure appends a Revision that keeps `superseding_run_id`.
        replay_effect: ReplayEffect::Query(
            "SELECT jsonb_build_object(
                      'run_id', run.run_id::text,
                      'closed_proposal_ids', COALESCE((
                        SELECT jsonb_agg(closed.proposal_id ORDER BY closed.proposal_id)
                          FROM (SELECT DISTINCT revision.proposal_id::text AS proposal_id
                                  FROM storyos.proposal_revisions AS revision
                                 WHERE revision.owner_user_id = run.owner_user_id
                                   AND revision.project_id = run.project_id
                                   AND revision.superseding_run_id = run.run_id) AS closed),
                        '[]'::jsonb))::text
               FROM storyos.agent_runs AS run
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.receipt_id = $3::text::uuid",
        ),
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
        ResearchPlan,
        Option<&'static storyos_core::EmbeddingRegistration>,
        Vec<storyos_core::SkillRequirement>,
    );
    type Settlement = CreateAgentRunSettlement;

    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
    ) -> Result<Classification<Self>, CreateAgentRunCommandError> {
        let scope = &envelope.project_scope;
        let existing = match &self.conversation {
            ConversationSelection::New => None,
            ConversationSelection::Existing { conversation_id } => Some(conversation_id.as_str()),
        };
        // The reads do not depend on each other, so they go with no wait between them. Each `?`
        // comes in the order of the statements, so an error is the error of the statement that
        // failed, not the 25P02 of a later statement. The refusals come before the errors of the
        // reads that they do not use, as when those reads came after the refusals.
        let (assistance, conversation, earlier, offered, research, embedding) = tokio::join!(
            biased;
            async {
                read_assistance_record(client, scope)
                    .await
                    .map_err(unavailable)
            },
            async {
                // A new Conversation after no named Run has no Run before it to read.
                match (existing, &self.place) {
                    (None, storyos_application::RunPlace::AfterNewest) => {
                        Ok(ConversationAdmission::default())
                    }
                    _ => {
                        place::place_admission(client, scope, existing, &self.run_id, &self.place)
                            .await
                    }
                }
            },
            async {
                match (existing, &self.place) {
                    (None, storyos_application::RunPlace::AfterNewest) => Ok(Vec::new()),
                    _ => {
                        read::earlier_skill_requirements(client, scope, existing, &self.place).await
                    }
                }
            },
            async {
                match &self.destination {
                    None => Ok(false),
                    Some(destination) => {
                        crate::project_destination_binding::current_binding_offers(
                            client,
                            scope,
                            destination,
                        )
                        .await
                        .map_err(unavailable)
                    }
                }
            },
            research_plan(client, scope, self.research),
            crate::project_embedding_binding::embedding_plan(client, scope, self.embedding),
        );
        let (assistance, conversation) = (assistance?, conversation?);
        let outcome = create_agent_run(&CoreCreateAgentRun {
            assistance: place::assistance_admission(assistance.as_ref(), self.destination.as_ref()),
            conversation,
            chapter: if project.current_chapter_id.as_deref() == Some(self.chapter_id.as_str()) {
                ChapterAdmission::Current
            } else {
                ChapterAdmission::Invalid
            },
        })
        .map_err(RefusableCommandError::RefusedBeforeAdmission)?;
        let mut skill_requirements =
            storyos_core::admit_skill_selections(&self.skills, &self.skill_selections).map_err(
                |storyos_core::SkillSelectionUnavailable| {
                    RefusableCommandError::RefusedBeforeAdmission(
                        CreateAgentRunRefusal::SkillSelectionUnavailable,
                    )
                },
            )?;
        let (earlier, offered, research, embedding) = (earlier?, offered?, research?, embedding?);
        // The Host refuses a Run whose Working Target has no text at the admission before a model
        // request, so a version of such a turn is refused before Admission (ADR 0138). A message
        // keeps the answer of the Host. The check sends statements, so it comes after the errors
        // of the joined reads: an error is then the error of the read that failed, not a 25P02 of
        // the check, and `contended()` sees a 40001 of that read.
        if matches!(self.place, storyos_application::RunPlace::VersionOf { .. })
            && place::working_target_unavailable(
                client,
                scope,
                self.selection_references.as_deref(),
                self.passage_targets.as_deref(),
            )
            .await
            .map_err(sequence_error)?
        {
            return Err(RefusableCommandError::RefusedBeforeAdmission(
                CreateAgentRunRefusal::WorkingTargetUnavailable,
            ));
        }
        // `earlier` is empty when no Run comes before the new Run. A branch carries the Skills of
        // the path that ends at its branch point (ADR 0137).
        skill_requirements.extend(storyos_core::conversation_skill_requirements(
            &earlier,
            &skill_requirements,
        ));
        let destination =
            self.destination
                .clone()
                .ok_or(RefusableCommandError::RefusedBeforeAdmission(
                    CreateAgentRunRefusal::AssistanceUnavailable,
                ))?;
        let assistance = match assistance {
            Some(record) if offered => AssistancePlan::Current(record),
            Some(record) => AssistancePlan::Bind {
                revision: record.revision + 1,
                destination,
            },
            None => AssistancePlan::Bind {
                revision: 1,
                destination,
            },
        };
        Ok(Classification {
            outcome: outcome
                .map_applied(|()| ((), (assistance, research, embedding, skill_requirements))),
            admission: Admission::Project(ProjectActionClass::AgentRunStart),
            heads: ReceiptHeads::default(),
            zero_receipt: ZeroReceipt::Reason,
        })
    }

    async fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        (assistance, research, embedding, skill_requirements): (
            AssistancePlan,
            ResearchPlan,
            Option<&'static storyos_core::EmbeddingRegistration>,
            Vec<storyos_core::SkillRequirement>,
        ),
        _applied: (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        if let ResearchPlan::Bind(offer) = research {
            insert_research_binding(client, envelope, offer)
                .await
                .map_err(unavailable)?;
        }
        if let Some(registration) = embedding {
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
            } => bind_deployment_destination(client, envelope, &destination, revision).await?,
        };
        // Each `join!` sends its statements with no wait between them, and each `?` comes in
        // their order.
        let (instruction, applied) = tokio::join!(
            biased;
            project_instruction_binding(client, envelope),
            write::run_identities(client, envelope, self),
        );
        let (instruction, applied) = (instruction?, applied.map_err(sequence_error)?);
        write::persist_conversation_and_run(
            client,
            envelope,
            self,
            &applied,
            &assistance.grant_id,
            &assistance.project_model_use_binding_revision,
            instruction
                .as_ref()
                .map(|revision| revision.revision_id.as_str()),
        )
        .await
        .map_err(sequence_error)?;
        // The closure comes before the context of the version, so that each freed Block is a
        // target of the new Run (ADR 0139).
        let applied = match &self.place {
            storyos_application::RunPlace::VersionOf { run_id } => CreateAgentRunApplied {
                closed_proposal_ids: supersession::close_replaced_changes(
                    client,
                    &envelope.project_scope,
                    run_id,
                    &applied.run_id,
                )
                .await
                .map_err(sequence_error)?,
                ..applied
            },
            _ => applied,
        };
        let catalog = crate::skill_package_snapshot::pin_skill_catalog(
            client,
            envelope,
            &applied.run_id,
            &self.skills,
        )
        .await?;
        let memory_revision = crate::memory_entries::memory_revision_pin(
            client,
            &envelope.project_scope,
            &applied.run_id,
        )
        .await
        .map_err(|error| sequence_error(CreateAgentRunError::Unavailable(error)))?;
        context::persist_current_passage_assembly(
            client,
            &context::PassageContextInput {
                project_scope: &envelope.project_scope,
                run_id: &self.run_id,
                chapter_id: &self.chapter_id,
                author_message: &self.author_message,
                receipt_id: &envelope.ids.receipt_id,
                decision_position: "0",
                passage_targets: self.passage_targets.as_deref(),
                candidate_target: None,
                selection_references: self.selection_references.as_deref(),
                skill_requirements: &skill_requirements,
                memory_revision,
                tool_results: None,
                run_facts: context::RunFacts::Start {
                    instruction: instruction.as_ref(),
                    catalog: &catalog,
                    conversation: &self.conversation,
                },
            },
            &assistance.processing_destination_identity,
        )
        .await
        .map_err(sequence_error)?;
        Ok(CommandWrite {
            profile: ActivityWrite {
                activity: serde_json::json!({
                    "project_agent_id": applied.project_agent_id,
                    "conversation_id": applied.conversation_id,
                    "memory_settings_revision": applied.memory_settings_revision,
                    "run_id": applied.run_id,
                }),
                effect: applied,
            },
            after_authority: None,
        })
    }

    fn decode(&self, replay: &CommandReplay) -> Result<CreateAgentRunApplied, ReplayFault> {
        let applied = CreateAgentRunApplied {
            project_agent_id: replay.activity_uuid("project_agent_id")?,
            conversation_id: replay.activity_uuid("conversation_id")?,
            memory_settings_revision: replay.activity_uuid("memory_settings_revision")?,
            run_id: replay.activity_uuid("run_id")?,
            closed_proposal_ids: closed_proposal_ids(replay)?,
        };
        if replay.effect_text("run_id")?.as_deref() != Some(applied.run_id.as_str()) {
            return Err(ReplayFault::Unavailable(
                "the AgentRun of the applied Receipt is missing".into(),
            ));
        }
        Ok(applied)
    }
}

/// The identities of the Proposals that the replayed admission closed (ADR 0139).
fn closed_proposal_ids(replay: &CommandReplay) -> Result<Vec<String>, ReplayFault> {
    replay
        .effect()
        .fields()
        .get("closed_proposal_ids")
        .and_then(serde_json::Value::as_array)
        .and_then(|ids| {
            ids.iter()
                .map(|id| id.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
        })
        .ok_or_else(|| {
            ReplayFault::Unavailable("the closed Proposals of the admission are unreadable".into())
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

fn agent_run_challenge_error(error: ProjectCommandChallengeError) -> CreateAgentRunError {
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
