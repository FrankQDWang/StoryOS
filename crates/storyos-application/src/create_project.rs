use std::future::Future;

use storyos_contracts::CommandKind;

use crate::{
    AuthorCommandAdmissionIds, ChapterId, EditorClientBinding, ProjectId, ProjectScope, UserId,
};

/// The request facts of one Create Project and its idempotency key.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateProjectChallengeBinding {
    pub owner_user_id: UserId,
    pub prospective_project_id: ProjectId,
    pub client_session_binding_digest: String,
    pub client_session_generation: u64,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub method: String,
    pub route_template: String,
    pub command_schema: String,
    pub command_kind: String,
    pub create_input_digest: String,
    pub canonical_command_digest: String,
    pub idempotency_key: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateProjectCommand {
    pub project_scope: ProjectScope,
    pub client_binding: EditorClientBinding,
    pub challenge_binding: CreateProjectChallengeBinding,
    pub canonical_command_bytes: Vec<u8>,
    pub correlation_id: String,
    pub title: String,
    pub first_chapter: Option<FirstChapterTitles>,
    pub ids: AuthorCommandAdmissionIds,
}

/// The titles of the first Volume of a new Project and of its one Chapter (ADR 0156).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FirstChapterTitles {
    pub volume: String,
    pub chapter: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateProjectSettlement {
    pub ids: AuthorCommandAdmissionIds,
    pub title: String,
    /// The first Chapter, also after the author deleted it. `None` for an empty Project.
    pub first_chapter_id: Option<ChapterId>,
    pub receipt_created_at: String,
    pub project_activity_position: u64,
    pub project_activity_event_id: String,
}

#[derive(Debug)]
pub enum CreateProjectError {
    BindingConflict,
    ExistingProject,
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for CreateProjectError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BindingConflict => formatter.write_str("The Create Project binding conflicts"),
            Self::ExistingProject => formatter.write_str("The prospective Project already exists"),
            Self::Unavailable(_) => formatter.write_str("The Create Project store is unavailable"),
        }
    }
}

impl std::error::Error for CreateProjectError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unavailable(source) => Some(source.as_ref()),
            Self::BindingConflict | Self::ExistingProject => None,
        }
    }
}

/// Owns one admitted Create Project and its atomic Core settlement.
pub trait CreateProjectStore: Sync {
    fn create_project(
        &self,
        command: &CreateProjectCommand,
    ) -> impl Future<Output = Result<CreateProjectSettlement, CreateProjectError>> + Send;
}

pub async fn create_project(
    store: &impl CreateProjectStore,
    command: &CreateProjectCommand,
) -> Result<CreateProjectSettlement, CreateProjectError> {
    let challenge = &command.challenge_binding;
    let first_titles = command.first_chapter.iter();
    let mut titles = std::iter::once(&command.title)
        .chain(first_titles.flat_map(|first| [&first.volume, &first.chapter]));
    if challenge.owner_user_id != command.project_scope.owner_user_id
        || challenge.prospective_project_id != command.project_scope.project_id
        || challenge.client_session_binding_digest != command.client_binding.binding_ref
        || challenge.client_session_generation != command.client_binding.session_generation
        || challenge.client_contract_revision != command.client_binding.client_contract_revision
        || challenge.security_policy_revision != command.client_binding.security_policy_revision
        || challenge.command_kind != CommandKind::CreateProject.as_str()
        || challenge.method != "POST"
        || challenge.route_template != "/api/v1/projects"
        || challenge.command_schema != "storyos.command.create-project.request.v1"
        || !titles.all(|title| (1..=1024).contains(&title.len()))
    {
        return Err(CreateProjectError::BindingConflict);
    }
    store.create_project(command).await
}
