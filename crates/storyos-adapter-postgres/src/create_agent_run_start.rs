//! The facts and the rows of a Run start.

use std::collections::BTreeSet;
use std::sync::Arc;

use storyos_application::{
    ConversationSelection, CreateAgentRunApplied, CreateAgentRunInput, ProjectAssistanceRecord,
    ProjectCommandEnvelope, ProjectCommandError, RunPlace,
};
use storyos_core::{AgentRunKind, AssistanceAvailability, ConversationAdmission};

use super::earlier_turns::{self, TurnsBefore};
use super::{context, place, read, sequence_error, supersession, write};
use crate::agent_run_current_candidate::{current_rows, follow_added};
use crate::command_sequence::unavailable;
use crate::listed_chapters::WorkingChapters;
use crate::memory_entries::{NEWEST_MEMORY_REVISION, memory_head, read_memory_index};
use crate::project_destination_binding::{binding_offers, insert_destination_binding};
use crate::project_embedding_binding::{embedding_plan, insert_embedding_binding};
use crate::project_research_binding::{ResearchPlan, insert_research_binding, research_plan};
use crate::put_back::PutBack;
use crate::skill_package_snapshot::{pin_skill_catalog, stored_digests};
use crate::statement_cache::Client;
use crate::update_project_assistance::{
    assistance_record, insert_policy_revision, read_assistance_record, read_assistance_row,
};

/// The facts of a Run start, from the reads that go with the claim of its key.
pub(crate) struct StartReads {
    /// The assistance record, and whether its binding has the records of the deployment.
    pub(super) assistance: Option<(ProjectAssistanceRecord, bool)>,
    pub(super) conversation: ConversationAdmission,
    pub(super) earlier_skills: Vec<String>,
    /// The identities of the new Run, and the Proposals that a version closes.
    pub(super) applied: Option<CreateAgentRunApplied>,
    pub(super) memory_revision: Option<u64>,
    research: ResearchPlan,
    embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    stored_skills: BTreeSet<String>,
    /// The references of the message. The ones of a version follow their suggestions, which the
    /// replaced answer can have changed.
    pub(super) references: Option<Vec<storyos_core::SelectionReference>>,
    /// The earlier suggestions that a version puts back.
    back: Vec<PutBack>,
    pub(super) facts: context::StartFacts,
}

/// What an admitted start writes.
pub(crate) struct StartPlan {
    pub(super) reads: StartReads,
    pub(super) applied: CreateAgentRunApplied,
    pub(super) record: storyos_core::CurrentPassageAssemblyRecord,
}

impl StartPlan {
    /// Writes the rows of the start in one group. The first start after a change of the
    /// destination of the deployment writes its new binding first.
    pub(super) async fn write(
        mut self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        command: &CreateAgentRunInput,
    ) -> Result<(), ProjectCommandError> {
        let (scope, reads) = (&envelope.project_scope, self.reads);
        if let ResearchPlan::Bind(offer) = reads.research {
            insert_research_binding(client, envelope, offer)
                .await
                .map_err(unavailable)?;
        }
        if let Some(registration) = reads.embedding {
            insert_embedding_binding(client, scope, registration)
                .await
                .map_err(unavailable)?;
        }
        let assistance = match reads.assistance {
            Some((record, true)) => record,
            // The Project has no binding, or its records differ from the deployment destination.
            replaced => {
                let revision = replaced.map_or(0, |(record, _)| record.revision) + 1;
                let record =
                    bind_deployment_destination(client, envelope, command, revision).await?;
                // A background start refused the old route and wrote no Run, so the rows that it
                // left with no due time become due on the new route (ADR 0097).
                crate::memory_work_due::mark_due_after_rebind(client, scope)
                    .await
                    .map_err(unavailable)?;
                record
            }
        };
        self.record.operation_requirement.destination_identity =
            assistance.processing_destination_identity;
        let instruction = reads.facts.instruction.as_ref();
        let (written, closed, restored, pinned, assembled) = tokio::join!(
            biased;
            write::persist_conversation_and_run(
                client,
                envelope,
                command,
                &self.applied,
                &assistance.grant_id,
                &assistance.project_model_use_binding_revision,
                instruction.map(|revision| revision.revision_id.as_str()),
            ),
            supersession::close_replaced_changes(client, scope, &self.applied),
            crate::put_back::write(client, scope, &reads.back),
            pin_skill_catalog(
                client,
                envelope,
                &command.run_id,
                &command.skills,
                &reads.stored_skills,
            ),
            context::insert_assembly(
                client,
                scope,
                &command.run_id,
                Some(&envelope.ids.receipt_id),
                "0",
                &self.record,
            ),
        );
        written.map_err(sequence_error)?;
        closed?;
        restored?;
        pinned?;
        assembled.map_err(sequence_error)?;
        Ok(())
    }
}

/// Sends the first statement of each read of a start with no wait between them, and each `?` comes
/// in their order.
pub(super) async fn read(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &CreateAgentRunInput,
) -> Result<StartReads, ProjectCommandError> {
    let (scope, place) = (&envelope.project_scope, &command.place);
    let existing = match &command.conversation {
        ConversationSelection::New => None,
        ConversationSelection::Existing { conversation_id } => Some(conversation_id.as_str()),
    };
    let (
        assistance,
        conversation,
        earlier_skills,
        identities,
        memory_head,
        research,
        embedding,
        stored_skills,
        replaced,
        instruction,
        memory,
        earlier_turns,
        working,
        back,
        referenced,
    ) = tokio::join!(
        biased;
        read_assistance_row(client, scope),
        place::place_admission(client, scope, existing, &command.run_id, place),
        read::earlier_skill_requirements(client, scope, existing, place),
        write::run_identities(client, envelope, command),
        memory_head(client, scope),
        research_plan(client, scope, command.research),
        embedding_plan(client, scope, command.embedding),
        stored_digests(client, scope, &command.skills),
        supersession::read_replaced_changes(client, scope, place),
        project_instruction_binding(client, envelope),
        read_memory_index(client, scope, NEWEST_MEMORY_REVISION, AgentRunKind::Author),
        earlier_turns::read(client, scope, TurnsBefore::Place(existing, place)),
        WorkingChapters::read(
            client,
            scope,
            &command.chapter_id,
            &command.author_message,
            command.passage_targets.as_deref(),
            command.selection_references.as_deref(),
        ),
        crate::put_back::read(client, scope, place),
        async {
            let named = command.selection_references.iter().flatten();
            let is_version = matches!(place, RunPlace::VersionOf { .. });
            current_rows(client, scope, named.filter(|_| is_version)).await
        },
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
    let (mut applied, uses_memory) = identities.map_err(sequence_error)?.unzip();
    let uses_memory = uses_memory.unwrap_or_default();
    let memory_head = memory_head.map_err(unavailable)?;
    let (research, embedding, stored_skills) = (research?, embedding?, stored_skills?);
    let (closed_proposal_ids, mut freed) = replaced?;
    if let Some(applied) = &mut applied {
        applied.closed_proposal_ids = closed_proposal_ids;
    }
    let mut facts = context::StartFacts {
        instruction: instruction?,
        memory: memory.map_err(unavailable)?,
        earlier_turns: earlier_turns.map_err(sequence_error)?,
        working: working.map_err(sequence_error)?,
        offered: Arc::clone(&command.skills),
    };
    if !uses_memory {
        facts.memory.clear();
    }
    // The closure comes before the context, so each freed Block is a target (ADR 0139).
    let reserved = &mut facts.working.reserved;
    // The earlier suggestions go back before the context too.
    let back = back?;
    freed.extend(crate::put_back::apply(&back, &mut reserved.candidates));
    reserved.held.retain(|block_id| !freed.contains(block_id));
    (reserved.candidates).retain(|candidate| !freed.contains(&candidate.manuscript_block_id));
    let mut references = command.selection_references.clone();
    if let Some(references) = references
        .as_mut()
        .filter(|_| matches!(place, RunPlace::VersionOf { .. }))
    {
        let mut rows = referenced.map_err(unavailable)?;
        rows.iter_mut().for_each(|row| row.put_back(&back));
        follow_added(&rows, references);
    }
    Ok(StartReads {
        assistance,
        conversation,
        earlier_skills,
        applied,
        memory_revision: storyos_core::memory_revision_pin(uses_memory, memory_head),
        research,
        embedding,
        stored_skills,
        references,
        back,
        facts,
    })
}

/// Makes the deployment destination current with an available policy revision (ADR 0048).
async fn bind_deployment_destination(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &CreateAgentRunInput,
    revision: u64,
) -> Result<ProjectAssistanceRecord, ProjectCommandError> {
    let destination = (command.destination.as_ref())
        .ok_or_else(|| unavailable("a start with no destination is refused"))?;
    let decision = uuid::Uuid::now_v7().to_string();
    insert_destination_binding(client, envelope, destination, &decision)
        .await
        .map_err(unavailable)?;
    insert_policy_revision(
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
