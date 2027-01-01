use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{
    CurrentPassageAssembly, InstructionBindingInput, assemble_current_passage_context,
    encode_assembly_record,
};

use super::agent_run_database_error;
use super::earlier_turns::{self, TurnsBefore};
use crate::agent_run_continued_reads::continued_reads;
use crate::listed_chapters::{WorkingChapters, read_listed_chapters};
use crate::open_blocks::changed_chapters;
use crate::ordinary_passage_targets::{MessagePassages, of_message};
use crate::passage_collection;

pub(crate) struct PassageContextInput<'a> {
    pub project_scope: &'a ProjectScope,
    pub run_id: &'a str,
    pub chapter_id: &'a str,
    pub author_message: &'a str,
    pub receipt_id: &'a str,
    pub decision_position: &'a str,
    pub passage_targets: Option<&'a [storyos_core::PassageContextTarget]>,
    /// The Blocks that the request of the RunStep before showed past its Writing Boundary.
    pub limited_blocks: &'a [storyos_core::LimitedBlock],
    pub selection_references: Option<&'a [storyos_core::SelectionReference]>,
    /// What gives the place of the work: the Insertion Point of the request, or the Writing Scope of the
    /// RunStep before.
    pub place: storyos_core::GivenPlace<'a>,
    /// The Skill requirements of the Run, in the order of the Skill names (ADR 0089).
    pub skill_requirements: &'a [storyos_core::SkillRequirement],
    /// The Memory revision that the Run pinned. Each RunStep of the Run copies it (ADR 0094).
    pub memory_revision: Option<u64>,
    /// The resolved ToolCalls of a `tool_result_continuation`, in item order.
    pub tool_results: Option<&'a [storyos_core::ToolResultCandidate<'a>]>,
    /// The Chapters that the results of the Run show, oldest first.
    pub shown_chapters: &'a [storyos_core::ShownChapter],
    pub run_facts: RunFacts<'a>,
}

/// Where the assembly gets its facts.
pub(crate) enum RunFacts<'a> {
    /// A RunStep of the Worker reads them, and the records of its Run.
    Stored,
    /// The Run start read them with the claim of its key.
    Start(&'a StartFacts),
}

pub(crate) struct StartFacts {
    pub(crate) working: WorkingChapters,
    pub(crate) instruction: Option<storyos_core::BoundInstruction>,
    /// The Skills that the deployment offers. Their Snapshots can be new in the transaction.
    pub(crate) offered: std::sync::Arc<storyos_core::SkillSet>,
    pub(crate) memory: Vec<(
        storyos_core::MemoryEntryOrigin,
        storyos_core::MemoryIndexEntry,
    )>,
    pub(crate) earlier_turns: Vec<storyos_core::EarlierTurn>,
    pub(crate) earlier_replacement: Option<storyos_core::EarlierReplacement>,
    /// What the model read in the earlier Runs whose responses the Run can continue.
    pub(crate) earlier_reads: Vec<storyos_core::ShownChapter>,
}

pub(crate) async fn persist_current_passage_assembly(
    client: &crate::statement_cache::Client,
    command: &PassageContextInput<'_>,
    destination_identity: &str,
) -> Result<(), CreateAgentRunError> {
    // A boxed assembly keeps the future of a RunStep small on the stack.
    let record = Box::pin(assemble(client, command, destination_identity)).await?;
    insert_assembly(
        client,
        command.project_scope,
        command.run_id,
        Some(command.receipt_id),
        command.decision_position,
        &record,
    )
    .await?;
    Ok(())
}

/// The context of a RunStep. It sends only reads, but for a Chapter in the old form.
pub(crate) async fn assemble(
    client: &crate::statement_cache::Client,
    command: &PassageContextInput<'_>,
    destination_identity: &str,
) -> Result<storyos_core::CurrentPassageAssemblyRecord, CreateAgentRunError> {
    let scope = command.project_scope;
    let mut read;
    let working = match &command.run_facts {
        RunFacts::Start(facts) => &facts.working,
        RunFacts::Stored => {
            let (chapter_id, passages) = (command.chapter_id, command.passage_targets);
            let (message, references) = (command.author_message, command.selection_references);
            read = WorkingChapters::read(client, scope, chapter_id, message, passages, references)
                .await?;
            read.upgrade(client, scope).await?;
            &read
        }
    };
    let chapter = working.chapter(command.chapter_id);
    let blocks = chapter.map_or(&[][..], |chapter| &chapter.blocks);
    let writing_scope =
        crate::insertion_point::writing_scope(client, scope, working, chapter, command.place)
            .await?;
    let open_block_ids =
        (working.open_blocks(blocks.iter().map(|block| &block.manuscript_block_id))).cloned();
    let operation_requirement_id = uuid::Uuid::now_v7().to_string();
    let input_snapshot_id = uuid::Uuid::now_v7().to_string();
    let source = CurrentPassageAssembly {
        operation_requirement_id: operation_requirement_id.clone(),
        input_snapshot_id: input_snapshot_id.clone(),
        run_id: command.run_id.to_owned(),
        owner_user_id: command.project_scope.owner_user_id.as_ref().to_owned(),
        project_id: command.project_scope.project_id.as_ref().to_owned(),
        author_message: command.author_message.to_owned(),
        chapter_id: command.chapter_id.to_owned(),
        chapter_revision_id: chapter.map(|chapter| chapter.head_revision_id.clone()),
        proposal_target_block_ids: Some(open_block_ids.collect()),
        chapter_body: storyos_core::chapter_display_body(blocks),
        instruction: InstructionBindingInput::Absent,
        destination_identity: destination_identity.to_owned(),
    };
    // The open Chapter with each of its open Blocks. The named paragraphs are context (ADR 0117).
    let current = (source.chapter_revision_id.clone()).map(|revision_id| {
        storyos_core::PassageContextTarget {
            chapter_id: source.chapter_id.clone(),
            base_authoritative_revision_id: revision_id,
            manuscript_block_ids: source.proposal_target_block_ids.clone().unwrap_or_default(),
        }
    });
    let whole = passage_collection::whole_body(working);
    let mut record = if let Some(boundary @ storyos_core::WritingScope::PermittedPrefix { .. }) =
        &writing_scope
    {
        crate::writing_boundary_context::assemble(client, command, working, source, boundary)
            .await?
    } else if let Some(references) = command.selection_references {
        crate::selection_references::assemble(client, scope, working, &source, references).await?
    } else {
        match command.passage_targets {
            Some(targets) => match (&command.run_facts, current) {
                (RunFacts::Stored, Some(current)) => {
                    let targets = passage_collection::follow_heads(working, current, targets);
                    passage_collection::assemble(working, &source, &targets, whole)
                }
                _ => passage_collection::assemble(working, &source, targets, whole),
            },
            // A request that does not resolve keeps the Current Chapter as its working text and targets,
            // as a message with no passage request does. The model reads the message and decides what
            // to change.
            None => {
                let passages = of_message(working, command.chapter_id, command.author_message);
                let (mut record, resolution) = match passages {
                    MessagePassages::None => (assemble_current_passage_context(&source), None),
                    MessagePassages::Unclear => (
                        assemble_current_passage_context(&source),
                        Some(storyos_core::OrdinaryPassageResolution::Clarification),
                    ),
                    MessagePassages::Named(named) => {
                        let targets = match current {
                            Some(current) => storyos_core::with_current_chapter(current, named),
                            None => named,
                        };
                        (
                            passage_collection::assemble(working, &source, &targets, whole),
                            Some(storyos_core::OrdinaryPassageResolution::Resolved),
                        )
                    }
                };
                record.operation_requirement.ordinary_resolution = resolution;
                record
            }
        }
    };
    record.operation_requirement.writing_scope = writing_scope;
    crate::open_candidates::record_shown(&mut record, &working.reserved.candidates);
    let bound = match &command.run_facts {
        RunFacts::Stored => bound_instruction(client, scope, command.run_id).await?,
        RunFacts::Start(facts) => facts.instruction.clone(),
    };
    storyos_core::assemble_instruction_binding(&mut record, bound.as_ref());
    let sources = crate::skill_package_snapshot::skill_instruction_sources(
        client,
        command.project_scope,
        command.skill_requirements,
        match &command.run_facts {
            RunFacts::Start(facts) => facts.offered.packages(),
            RunFacts::Stored => &[],
        },
    )
    .await
    .map_err(agent_run_database_error)?;
    storyos_core::assemble_skill_instructions(&mut record, sources).map_err(
        |storyos_core::SkillInstructionUnavailable| {
            CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The SkillPackage Snapshot has no SKILL.md text",
            )))
        },
    )?;
    let catalog = match &command.run_facts {
        RunFacts::Stored => {
            crate::skill_package_snapshot::run_skill_catalog(client, scope, command.run_id)
                .await
                .map_err(agent_run_database_error)?
        }
        RunFacts::Start(facts) => crate::skill_package_snapshot::offered_catalog(&facts.offered),
    };
    storyos_core::assemble_skill_catalog(&mut record, &catalog);
    let writing_scope = record.operation_requirement.writing_scope.as_ref();
    let chapters = crate::insertion_point::listed_chapters(working, writing_scope);
    storyos_core::assemble_chapter_list(&mut record, &chapters);
    let memory = match (&command.run_facts, command.memory_revision) {
        (RunFacts::Start(facts), _) => facts.memory.clone(),
        (RunFacts::Stored, Some(revision)) => crate::memory_index::read_memory_index(
            client,
            command.project_scope,
            revision,
            storyos_core::AgentRunKind::Author,
        )
        .await
        .map_err(CreateAgentRunError::Unavailable)?,
        (RunFacts::Stored, None) => Vec::new(),
    };
    let memory = crate::memory_index::index_in_scope(
        memory,
        storyos_core::AgentRunKind::Author,
        record.operation_requirement.writing_scope.as_ref(),
    );
    storyos_core::assemble_memory_index(&mut record, command.memory_revision, &memory);
    let earlier = match &command.run_facts {
        RunFacts::Start(facts) => facts.earlier_turns.clone(),
        RunFacts::Stored => {
            earlier_turns::read(client, scope, TurnsBefore::Run(command.run_id)).await?
        }
    };
    storyos_core::assemble_earlier_turns(&mut record, &storyos_core::select_earlier_turns(earlier));
    let earlier_replacement = match &command.run_facts {
        RunFacts::Start(facts) => facts.earlier_replacement.clone(),
        RunFacts::Stored => {
            let before = TurnsBefore::Run(command.run_id);
            crate::replacement_card::read_earlier(client, scope, before).await?
        }
    };
    storyos_core::assemble_earlier_replacement(&mut record, earlier_replacement.as_ref());
    if let Some(candidates) = command.tool_results {
        storyos_core::assemble_tool_result_continuation(&mut record, candidates);
    }
    name_changed_chapters(client, command, working, &mut record).await?;
    Ok(record)
}

/// Records the Chapters whose text changed after the model read it: in the Run, and also in the earlier
/// Runs whose responses the request can continue (ADR 0173).
async fn name_changed_chapters(
    client: &crate::statement_cache::Client,
    command: &PassageContextInput<'_>,
    working: &WorkingChapters,
    record: &mut storyos_core::CurrentPassageAssemblyRecord,
) -> Result<(), CreateAgentRunError> {
    let (scope, own_reads) = (command.project_scope, command.shown_chapters);
    let mut reads = match &command.run_facts {
        RunFacts::Start(facts) => facts.earlier_reads.clone(),
        RunFacts::Stored => {
            continued_reads(client, scope, TurnsBefore::Run(command.run_id)).await?
        }
    };
    let own = changed_chapters(client, scope, working, record, own_reads).await?;
    let continued = if reads.is_empty() {
        own.clone()
    } else {
        reads.extend_from_slice(own_reads);
        changed_chapters(client, scope, working, record, &reads).await?
    };
    record.operation_requirement.changed_chapters = own;
    record.operation_requirement.continued_changed_chapters = continued;
    Ok(())
}

/// The Project Instruction Revision that the Run `run_id` bound at its admission, with its exact
/// text, or `None` for "none configured". A later save does not change it (ADR 0094).
pub(crate) async fn bound_instruction(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<storyos_core::BoundInstruction>, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT revision.instruction_revision_id::text, revision.text
               FROM storyos.agent_runs AS run
               JOIN storyos.project_instruction_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id,
                     revision.instruction_revision_id) =
                    (run.owner_user_id, run.project_id, run.project_instruction_revision_id)
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    Ok(row.map(|row| storyos_core::BoundInstruction {
        revision_id: row.get(/*idx*/ 0),
        text: row.get(/*idx*/ 1),
    }))
}

pub(crate) async fn load_working_target(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
) -> Result<(Option<String>, String), CreateAgentRunError> {
    let Some((revision_id, stored)) = current_chapter_payload(client, scope, chapter_id).await?
    else {
        return Ok((None, String::new()));
    };
    let blocks = crate::manuscript_block::load_or_upgrade_blocks(
        client,
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        chapter_id,
        &revision_id,
        &stored,
    )
    .await
    .map_err(agent_run_database_error)?;
    Ok((
        Some(revision_id),
        crate::manuscript_block::display_body_from_stored(&stored, &blocks),
    ))
}

pub(crate) async fn current_chapter_payload(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
) -> Result<Option<(String, String)>, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT revision.revision_id::text, convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.manuscript_objects AS object
               JOIN storyos.authoritative_heads AS head
                 ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                    (object.owner_user_id, object.project_id, object.manuscript_object_id)
               JOIN storyos.authoritative_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id,
                     revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.manuscript_object_id,
                     head.current_revision_id)
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE object.owner_user_id = $1::text::uuid
                AND object.project_id = $2::text::uuid
                AND object.manuscript_object_id = $3::text::uuid
                AND object.object_kind = 'chapter'
                AND NOT EXISTS (
                    SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                     WHERE removal.owner_user_id = object.owner_user_id
                       AND removal.project_id = object.project_id
                       AND removal.chapter_id = object.manuscript_object_id
                )",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    Ok(row.map(|row| (row.get(0), row.get(1))))
}

/// Writes the Operation Requirement and the Context Assembly Manifest of one RunStep, and gives
/// the manifest identifier. A background Run has no Receipt (ADR 0094).
pub(crate) async fn insert_assembly(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    receipt_id: Option<&str>,
    decision_position: &str,
    record: &storyos_core::CurrentPassageAssemblyRecord,
) -> Result<String, CreateAgentRunError> {
    let payload = encode_assembly_record(record).to_string();
    let assembly_manifest_id = uuid::Uuid::now_v7().to_string();
    let sufficiency = match record.sufficiency {
        storyos_core::ContextSufficiency::Complete => "complete",
        storyos_core::ContextSufficiency::Blocked { .. } => "blocked",
    };
    // The two inserts go with no wait between them, and each `?` comes in their order.
    let (requirement, manifest) = tokio::join!(
        biased;
        async {
            client
                .execute(
                    "INSERT INTO storyos.operation_requirements
                       (owner_user_id, project_id, operation_requirement_id, run_id,
                        input_snapshot_id, receipt_id, payload, decision_position)
                     VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                             $5::text::uuid, $6::text::uuid, $7::text::jsonb, $8::text::numeric)",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &record.operation_requirement.operation_requirement_id,
                        &run_id,
                        &record.operation_requirement.input_snapshot_id,
                        &receipt_id,
                        &payload,
                        &decision_position,
                    ],
                )
                .await
        },
        async {
            client
                .execute(
                    "INSERT INTO storyos.context_assembly_manifests
                       (owner_user_id, project_id, context_assembly_manifest_id,
                        operation_requirement_id, run_id, sufficiency,
                        destination_context_manifest_id, outbound_disclosure_manifest_id,
                        payload, receipt_id, decision_position)
                     VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid,
                             $4::text::uuid, $5::text::uuid, $6,
                             $7::text::uuid, $8::text::uuid, $9::text::jsonb, $10::text::uuid, $11::text::numeric)",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &assembly_manifest_id,
                        &record.operation_requirement.operation_requirement_id,
                        &run_id,
                        &sufficiency,
                        &None::<&str>,
                        &None::<&str>,
                        &payload,
                        &receipt_id,
                        &decision_position,
                    ],
                )
                .await
        },
    );
    requirement.map_err(agent_run_database_error)?;
    manifest.map_err(agent_run_database_error)?;
    Ok(assembly_manifest_id)
}

/// The entries of the Chapter list of the Project: each live Chapter in manuscript order with the
/// character count of its authoritative head text.
pub(crate) async fn chapter_list_entries(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
) -> Result<Vec<storyos_core::ChapterListEntry>, storyos_application::ProjectReadError> {
    let chapters = read_listed_chapters(client, scope, Some(&[])).await?;
    Ok(chapters.into_iter().map(|chapter| chapter.entry).collect())
}

#[cfg(test)]
#[path = "create_agent_run_context_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "chapter_list_context_tests.rs"]
pub(crate) mod chapter_list_tests;

#[cfg(test)]
#[path = "memory_index_context_tests.rs"]
mod memory_index_tests;
