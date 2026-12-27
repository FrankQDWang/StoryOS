use storyos_application::{
    ConversationSelection, CreateAgentRunApplied, CreateAgentRunError, CreateAgentRunInput,
    ProjectCommandEnvelope,
};
use storyos_core::AgentRunKind;

use super::agent_run_database_error;

/// The identities of the new Run: the Project Agent and the Memory settings revision of its
/// Conversation. For a new Conversation, the Project Agent row is inserted, or the row of the
/// Project is read in the same statement. The flag says whether the Conversation uses Memory. An
/// existing Conversation that is not in the Project gives `None`.
pub(super) async fn run_identities(
    client: &crate::statement_cache::Client,
    envelope: &ProjectCommandEnvelope,
    command: &CreateAgentRunInput,
) -> Result<Option<(CreateAgentRunApplied, bool)>, CreateAgentRunError> {
    let scope = &envelope.project_scope;
    match &command.conversation {
        ConversationSelection::New => {
            // The read of the table in the statement sees no row of its own insert, so the
            // statement gives the inserted row or the row that was there.
            let row = client
                .query_one(
                    "WITH inserted AS (
                       INSERT INTO storyos.project_agents
                         (owner_user_id, project_id, project_agent_id)
                       VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                       ON CONFLICT (owner_user_id, project_id) DO NOTHING
                       RETURNING project_agent_id
                     )
                     SELECT project_agent_id::text FROM inserted
                     UNION ALL
                     SELECT project_agent_id::text
                       FROM storyos.project_agents
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &command.project_agent_id,
                    ],
                )
                .await
                .map_err(agent_run_database_error)?;
            let applied = CreateAgentRunApplied {
                project_agent_id: row.get(/*idx*/ 0),
                conversation_id: command.conversation_id.clone(),
                memory_settings_revision: uuid::Uuid::now_v7().to_string(),
                run_id: command.run_id.clone(),
                closed_proposal_ids: Vec::new(),
            };
            Ok(Some((applied, true)))
        }
        ConversationSelection::Existing { conversation_id } => {
            let row = client
                .query_opt(
                    "SELECT conversation.project_agent_id::text,
                            settings.memory_settings_revision::text,
                            COALESCE(settings.use_enabled, FALSE)
                       FROM storyos.project_conversations AS conversation
                       JOIN storyos.conversation_memory_settings AS settings
                         ON (settings.owner_user_id, settings.project_id,
                             settings.conversation_id) =
                            (conversation.owner_user_id, conversation.project_id,
                             conversation.conversation_id)
                      WHERE conversation.owner_user_id = $1::text::uuid
                        AND conversation.project_id = $2::text::uuid
                        AND conversation.conversation_id = $3::text::uuid
                        AND COALESCE(settings.is_current, TRUE)",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &conversation_id,
                    ],
                )
                .await
                .map_err(agent_run_database_error)?;
            Ok(row.map(|row| {
                let applied = CreateAgentRunApplied {
                    project_agent_id: row.get(/*idx*/ 0),
                    conversation_id: conversation_id.clone(),
                    memory_settings_revision: row.get(/*idx*/ 1),
                    run_id: command.run_id.clone(),
                    closed_proposal_ids: Vec::new(),
                };
                (applied, row.get(/*idx*/ 2))
            }))
        }
    }
}

/// Writes the new Conversation of `run` with its Memory settings, and the queued Run. The
/// statements go with no wait between them, and each `?` comes in their order.
pub(super) async fn persist_conversation_and_run(
    client: &crate::statement_cache::Client,
    envelope: &ProjectCommandEnvelope,
    command: &CreateAgentRunInput,
    run: &CreateAgentRunApplied,
    grant_id: &str,
    project_model_use_binding_revision: &str,
    instruction_revision_id: Option<&str>,
) -> Result<(), CreateAgentRunError> {
    let queued = insert_queued_run(
        client,
        envelope,
        command,
        run,
        grant_id,
        project_model_use_binding_revision,
        instruction_revision_id,
    );
    match &command.conversation {
        ConversationSelection::New => {
            let (conversation, settings, queued) = tokio::join!(
                biased;
                insert_conversation(client, envelope, run),
                insert_memory_settings(client, envelope, run),
                queued,
            );
            conversation?;
            settings?;
            queued
        }
        ConversationSelection::Existing { .. } => queued.await,
    }
}

async fn insert_conversation(
    client: &crate::statement_cache::Client,
    envelope: &ProjectCommandEnvelope,
    run: &CreateAgentRunApplied,
) -> Result<(), CreateAgentRunError> {
    client
        .execute(
            "INSERT INTO storyos.project_conversations
               (owner_user_id, project_id, conversation_id, project_agent_id, created_receipt_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, $5::text::uuid)",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &run.conversation_id,
                &run.project_agent_id,
                &envelope.ids.receipt_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    Ok(())
}

async fn insert_memory_settings(
    client: &crate::statement_cache::Client,
    envelope: &ProjectCommandEnvelope,
    run: &CreateAgentRunApplied,
) -> Result<(), CreateAgentRunError> {
    client
        .execute(
            "INSERT INTO storyos.conversation_memory_settings
               (owner_user_id, project_id, conversation_id, memory_settings_revision,
                use_enabled, contribution_enabled, receipt_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     TRUE, TRUE, $5::text::uuid)",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &run.conversation_id,
                &run.memory_settings_revision,
                &envelope.ids.receipt_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    Ok(())
}

async fn insert_queued_run(
    client: &crate::statement_cache::Client,
    envelope: &ProjectCommandEnvelope,
    command: &CreateAgentRunInput,
    run: &CreateAgentRunApplied,
    grant_id: &str,
    project_model_use_binding_revision: &str,
    instruction_revision_id: Option<&str>,
) -> Result<(), CreateAgentRunError> {
    // The Run before a message is the named Run, or the newest author Run of each status of its
    // Conversation. A version has the Run before the named Run and its first version (ADR 0138).
    // The admission holds the lock of the Project, so two admissions cannot take one Run, and its
    // checks admitted only a `run_id` above each Run of the Conversation and above the named Run.
    let (kind, named) = crate::agent_run_path::place_params(&command.place);
    client
        .execute(
            concat!(
                "INSERT INTO storyos.agent_runs
               (owner_user_id, project_id, run_id, project_agent_id, conversation_id,
                memory_settings_revision, grant_id, project_model_use_binding_revision,
                chapter_id, author_message, status, receipt_id, model_registration_revision,
                project_instruction_revision_id, run_kind, reasoning_effort, predecessor_run_id,
                version_of_run_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::uuid, $7::text::uuid, $8::text::uuid,
                     $9::text::uuid, $10, 'queued', $11::text::uuid,
                     (SELECT binding.model_registration_revision
                        FROM storyos.project_external_use_binding_revisions AS binding
                       WHERE binding.owner_user_id = $1::text::uuid
                         AND binding.project_id = $2::text::uuid
                         AND binding.project_model_use_binding_revision = $8::text::uuid),
                     $12::text::uuid, $13, $14, ",
                crate::agent_run_path::placed_run_before!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$5::text::uuid",
                    "$15::text",
                    "$16::text::uuid"
                ),
                ", ",
                crate::agent_run_path::placed_version_of!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$15::text",
                    "$16::text::uuid"
                ),
                ")"
            ),
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &run.run_id,
                &run.project_agent_id,
                &run.conversation_id,
                &run.memory_settings_revision,
                &grant_id,
                &project_model_use_binding_revision,
                &command.chapter_id,
                &command.author_message,
                &envelope.ids.receipt_id,
                &instruction_revision_id,
                &AgentRunKind::Author.name(),
                &command
                    .reasoning_effort
                    .map(storyos_core::ReasoningEffort::as_str),
                &kind,
                &named,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    Ok(())
}
