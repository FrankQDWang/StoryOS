//! The request form of a turn for createAgentRun (ADR 0138): a message with its input, or a
//! version of the turn of a Run, whose input comes from the first version of the turn.

use storyos_application::{ConversationSelection, CreateAgentRunInput, RunPlace};

use super::*;

/// One createAgentRun request after the checks of its shape.
pub(super) enum RequestedRun {
    Message(Box<CreateAgentRunInput>),
    Version(VersionRequest),
}

/// A version of the turn of `run_id` in `conversation_id`, with the identities in the canonical
/// form of the Server.
pub(super) struct VersionRequest {
    conversation_id: String,
    run_id: String,
    reasoning_effort: Option<storyos_core::ReasoningEffort>,
}

/// Validates the form of the request and its identities, and allocates the new identities of a
/// message. The store gets each identity in its canonical form, and the digest stays on the
/// request as the author sent it.
pub(super) fn requested_run(
    body: &contracts::CreateAgentRunRequest,
    destination: Option<storyos_core::DeploymentDestination>,
    embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    skills: Arc<storyos_core::SkillSet>,
) -> Result<RequestedRun, ApiError> {
    let input = &body.create_agent_run_input;
    let form = input.form().ok_or_else(invalid_request_shape)?;
    let reasoning_effort = admit_reasoning_effort(&destination, input.reasoning_effort.as_deref())?;
    let (conversation, author_message, working_target, insertion_point, skill_selections) =
        match form {
            contracts::CreateAgentRunForm::Version {
                conversation_id,
                run_id,
            } => {
                return Ok(RequestedRun::Version(VersionRequest {
                    conversation_id: canonical_uuid(conversation_id)?,
                    run_id: canonical_uuid(run_id)?,
                    reasoning_effort,
                }));
            }
            contracts::CreateAgentRunForm::Message {
                conversation,
                author_message,
                working_target,
                insertion_point,
                skill_selections,
            } => (
                conversation,
                author_message,
                working_target,
                insertion_point,
                skill_selections,
            ),
        };
    let (conversation, conversation_id, place) = match conversation {
        contracts::MessageConversation::New => (
            ConversationSelection::New,
            Uuid::now_v7().to_string(),
            RunPlace::AfterNewest,
        ),
        // A branch is a new Conversation whose first Run comes after the named Run (ADR 0140).
        contracts::MessageConversation::Branch { run_id } => (
            ConversationSelection::New,
            Uuid::now_v7().to_string(),
            RunPlace::After {
                run_id: canonical_uuid(run_id)?,
            },
        ),
        contracts::MessageConversation::Existing {
            conversation_id,
            after_run_id,
        } => {
            let conversation_id = canonical_uuid(conversation_id)?;
            let place = match after_run_id {
                Some(run_id) => RunPlace::After {
                    run_id: canonical_uuid(run_id)?,
                },
                None => RunPlace::AfterNewest,
            };
            let conversation = ConversationSelection::Existing {
                conversation_id: conversation_id.clone(),
            };
            (conversation, conversation_id, place)
        }
    };
    run_input(
        RunMessage {
            conversation,
            conversation_id,
            place,
            author_message,
            working_target,
            insertion_point,
            skill_selections,
            reasoning_effort,
        },
        destination,
        embedding,
        skills,
    )
    .map(|input| RequestedRun::Message(Box::new(input)))
}

/// The input of a version: the message, the Working Target, the Insertion Point, and the Skill
/// selections of the first version of the turn, and the Reasoning Effort of the request. A missing
/// Conversation and a Run outside it get the refusal of Core.
pub(super) async fn version_input(
    store: &storyos_adapter_postgres::PostgresProjectReader,
    scope: &storyos_application::ProjectScope,
    version: &VersionRequest,
    destination: Option<storyos_core::DeploymentDestination>,
    embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    skills: Arc<storyos_core::SkillSet>,
) -> Result<CreateAgentRunInput, ApiError> {
    let request = store
        .read_turn_request(
            scope,
            &version.conversation_id,
            &version.run_id,
            destination.as_ref(),
        )
        .await
        .map_err(agent_run_read_error)?;
    match request {
        storyos_adapter_postgres::TurnRequest::Refused(refusal) => Err(refusal_problem(refusal)),
        storyos_adapter_postgres::TurnRequest::Payload(payload) => {
            stored_turn_input(&payload, version, destination, embedding, skills)
        }
    }
}

/// The input of a version from the stored request of the first version of its turn. Each stored
/// request is the request of its admission, which the contract of its time read. The contract
/// since then removed no field and refuses no value that it wrote, so the answer
/// `turn_request_unreadable` is for a damaged row only.
fn stored_turn_input(
    payload: &str,
    version: &VersionRequest,
    destination: Option<storyos_core::DeploymentDestination>,
    embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    skills: Arc<storyos_core::SkillSet>,
) -> Result<CreateAgentRunInput, ApiError> {
    let request: contracts::CreateAgentRunRequest =
        serde_json::from_str(payload).map_err(|_| turn_request_unreadable())?;
    let Some(contracts::CreateAgentRunForm::Message {
        author_message,
        working_target,
        insertion_point,
        skill_selections,
        ..
    }) = request.create_agent_run_input.form()
    else {
        return Err(turn_request_unreadable());
    };
    run_input(
        RunMessage {
            conversation: ConversationSelection::Existing {
                conversation_id: version.conversation_id.clone(),
            },
            conversation_id: version.conversation_id.clone(),
            place: RunPlace::VersionOf {
                run_id: version.run_id.clone(),
            },
            author_message,
            working_target,
            insertion_point,
            skill_selections,
            reasoning_effort: version.reasoning_effort,
        },
        destination,
        embedding,
        skills,
    )
    .map_err(|_| turn_request_unreadable())
}

fn turn_request_unreadable() -> ApiError {
    problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "turn_request_unreadable",
        "The request of the first version of the turn cannot be read.",
    )
}

/// The message of a new Run and its place.
struct RunMessage<'a> {
    conversation: ConversationSelection,
    conversation_id: String,
    place: RunPlace,
    author_message: &'a contracts::AuthorMessage,
    working_target: &'a contracts::AssistanceWorkingTarget,
    insertion_point: Option<&'a contracts::InsertionPoint>,
    skill_selections: Option<&'a [contracts::SkillPackageReference]>,
    reasoning_effort: Option<storyos_core::ReasoningEffort>,
}

/// The value of the Reasoning Effort of the request. The profile of the destination lists the
/// values. An unlisted value refuses the request before admission, so no AgentRun exists (ADR
/// 0110).
fn admit_reasoning_effort(
    destination: &Option<storyos_core::DeploymentDestination>,
    reasoning_effort: Option<&str>,
) -> Result<Option<storyos_core::ReasoningEffort>, ApiError> {
    destination
        .as_ref()
        .map(|destination| {
            destination
                .registration()
                .capability_profile
                .reasoning_efforts
                .admit(reasoning_effort)
        })
        .transpose()
        .map_err(|storyos_core::UnlistedReasoningEffort| invalid_request_shape())
}

/// Validates the Working Target identities of a message and allocates the new identities.
fn run_input(
    message: RunMessage<'_>,
    destination: Option<storyos_core::DeploymentDestination>,
    embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    skills: Arc<storyos_core::SkillSet>,
) -> Result<CreateAgentRunInput, ApiError> {
    let mut selection_references = None;
    let (chapter_id, passage_targets) = match message.working_target {
        contracts::AssistanceWorkingTarget::CurrentChapter { chapter_id } => (chapter_id, None),
        contracts::AssistanceWorkingTarget::PassageCollection {
            source_chapter_id,
            targets,
        } => (
            source_chapter_id,
            Some(super::passage_targets::resolve(targets)?),
        ),
        contracts::AssistanceWorkingTarget::SelectionReferences {
            source_chapter_id,
            references,
        } => {
            selection_references = Some(super::selection_references::resolve(references)?);
            (source_chapter_id, None)
        }
    };
    valid_uuid(chapter_id)?;
    let insertion_point = (message.insertion_point)
        .map(|point| super::selection_references::insertion_point(chapter_id, point))
        .transpose()?;
    let skill_selections = super::skill_selections::resolve(message.skill_selections)?;
    Ok(CreateAgentRunInput {
        conversation: message.conversation,
        author_message: message.author_message.text.clone(),
        chapter_id: chapter_id.clone(),
        passage_targets,
        selection_references,
        insertion_point,
        run_id: Uuid::now_v7().to_string(),
        conversation_id: message.conversation_id,
        project_agent_id: Uuid::now_v7().to_string(),
        // Each deployment with a model destination offers web research (ADR 0083, ADR 0090).
        // The Server never reads its key.
        research: destination
            .as_ref()
            .map(|_| &storyos_core::RESEARCH_TOOL_OFFER),
        destination,
        embedding,
        skills,
        skill_selections,
        reasoning_effort: message.reasoning_effort,
        place: message.place,
    })
}

#[cfg(test)]
#[path = "create_agent_run_form_tests.rs"]
mod tests;
