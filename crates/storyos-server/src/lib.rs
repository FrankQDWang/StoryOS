//! StoryOS public HTTP boundary.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router, routing};
use secrecy::{ExposeSecret, SecretString};
use storyos_adapter_postgres::{PostgresProjectReader, StorageActivationProofError};
use storyos_application::{
    DiagnosticField as _, OpenedProject, ProjectCommandChallengeError, ProjectId,
    ProjectScope as ApplicationScope, SqlState, UserId, open_project,
};
use storyos_contracts as contracts;
use uuid::Uuid;

mod accept_proposal;
mod acknowledgement_hold;
mod agent_run_shown;
mod author_edit;
mod author_edit_outcome;
mod cancel_agent_run;
mod chapter;
mod command_admission;
mod contract_reason;
mod create_agent_run;
mod create_chapter;
mod create_project;
mod create_project_challenge;
mod create_volume;
mod delete_chapter;
mod delete_memory_entry;
mod delete_project;
mod delete_volume;
mod editor_session;
mod get_proposal;
mod list_open_proposals;
mod list_projects;
mod list_skills;
mod manuscript_search;
mod manuscript_statistics;
mod manuscript_tree;
mod memory_entries;
mod passage_targets;
mod pause_agent_run;
mod project_command_challenge;
mod project_conversations;
mod project_export;
mod public_origin;
mod readable_export;
mod reject_proposal_operations;
mod request_origin;
mod request_span;
mod research_source;
mod run_watch;
mod selection_references;
mod session_bootstrap;
mod set_current_chapter;
mod settings;
mod skill_directory;
mod skill_selections;
mod snapshot;
mod steer_agent_run;
mod subrun;
mod undo_latest_author_action;
mod update_chapter;
mod update_project;
mod update_project_assistance;
mod update_project_instruction;
mod update_volume;
mod web_assets;
mod web_host;
mod withdraw_proposal;

pub use public_origin::{
    PackagedPublicOrigin, PackagedTransportError, PackagedTransportPlan, SessionCookieSecure,
    packaged_transport_plan,
};
pub use run_watch::{RunWatches, signal_run_watches};
pub use session_bootstrap::{
    CLIENT_SESSION_BINDING_LIFETIME_SECS, MultipleMappingAllowance, PackagedSessionBootstrapError,
    TrustedLocalSessionBootstrap, packaged_session_mappings,
};
pub use settings::ServerSettings;
pub use skill_directory::{SkillDirectoryRefusal, read_skill_directory};
pub use storyos_contracts::RELEASE_1_SECURITY_POLICY_REVISION;
pub use web_assets::WebAssetSet;
pub use web_host::router_with_web;

use accept_proposal::accept_proposal;
use author_edit::apply_author_edit;
use author_edit_outcome::{
    apply_author_edit_outcome_method_not_allowed, get_apply_author_edit_outcome,
};
use cancel_agent_run::cancel_agent_run;
use chapter::get_chapter;
use create_agent_run::{create_agent_run, get_agent_run};
use create_chapter::create_chapter;
use create_project::create_project;
use create_project_challenge::create_project_challenge;
use create_volume::create_volume;
use delete_chapter::delete_chapter;
use delete_memory_entry::delete_memory_entry;
use delete_project::delete_project;
use delete_volume::delete_volume;
use editor_session::{create_editor_session, get_editor_session};
use get_proposal::get_proposal;
use list_open_proposals::list_chapter_open_proposals;
use list_projects::list_projects;
use list_skills::list_skills;
use manuscript_search::search_manuscript_query;
use manuscript_statistics::get_statistics;
use manuscript_tree::get_manuscript_tree;
use memory_entries::list_memory_entries;
use pause_agent_run::pause_agent_run;
use project_command_challenge::create_project_command_challenge;
use project_conversations::{get_project_conversation, list_project_conversations};
use project_export::{export_project_archive, get_export_operation_query};
use readable_export::{
    export_human_readable_manuscript, get_human_readable_manuscript_export_query,
};
use reject_proposal_operations::reject_proposal_operations;
use request_origin::{RequestOriginPolicy, TupleOrigin, request_origin};
use research_source::{get_research_artifact, get_research_source, list_research_sources};
use run_watch::watch_agent_run;
use set_current_chapter::set_current_chapter;
use snapshot::{activity_stream, get_snapshot, snapshot_method_not_allowed};
use steer_agent_run::steer_agent_run;
use subrun::get_subrun;
use undo_latest_author_action::undo_latest_author_action;
use update_chapter::update_chapter;
use update_project::update_project;
use update_project_assistance::{get_project_assistance, update_project_assistance};
use update_project_instruction::{get_project_instruction, update_project_instruction};
use update_volume::update_volume;
use withdraw_proposal::withdraw_proposal;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClientSessionBinding {
    pub owner_user_id: UserId,
    pub allowed_host: String,
    pub allowed_origin: String,
    pub session_generation: u64,
    pub issued_at_unix_seconds: u64,
    pub expires_at_unix_seconds: u64,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
}

#[derive(Clone, Default)]
pub struct ServerConfig {
    pub database_url: Option<SecretString>,
    /// The maximum of the connection pool of the Server state (ADR 0114).
    pub database_max_connections: storyos_adapter_postgres::MaxConnections,
    pub session_bindings: HashMap<String, ClientSessionBinding>,
    pub current_session_generation: u64,
    pub accepted_client_contract_revision: Option<String>,
    pub accepted_security_policy_revision: Option<String>,
    pub allowed_host: Option<String>,
    pub allowed_origin: Option<String>,
    pub project_command_challenge_secret: Option<SecretString>,
    pub trusted_local_session_bootstrap: TrustedLocalSessionBootstrap,
    pub session_cookie_secure: SessionCookieSecure,
    /// The one model destination that this deployment offers. `None` offers no assistance.
    pub model_destination: Option<storyos_core::DeploymentDestination>,
    /// The embedding Registration of the deployment (ADR 0095). `None` offers none.
    pub embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    /// The Skills of the deployment, read one time at the start of the Server (ADR 0089).
    pub skills: Arc<storyos_core::SkillSet>,
    /// The open Run Watches. The process gives them the signals of its listener connection
    /// (`signal_run_watches`).
    pub run_watches: Arc<RunWatches>,
}

impl ServerConfig {
    /// The bytes of the command challenge secret, at the place that derives a challenge value.
    pub(crate) fn challenge_secret(&self) -> Option<&[u8]> {
        self.project_command_challenge_secret
            .as_ref()
            .map(|secret| secret.expose_secret().as_bytes())
    }
}

impl fmt::Debug for ServerConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ServerConfig")
            .field(
                "project_command_challenge_secret",
                &self
                    .project_command_challenge_secret
                    .as_ref()
                    .map(|_| "[REDACTED]"),
            )
            .finish_non_exhaustive()
    }
}

#[derive(Clone)]
struct ServerState {
    config: ServerConfig,
    allowed_origin: Option<TupleOrigin>,
    session_allowed_origins: HashMap<String, TupleOrigin>,
    live_session_bindings: Arc<Mutex<HashMap<String, ClientSessionBinding>>>,
    project_store: Option<PostgresProjectReader>,
    run_watches: Arc<run_watch::RunWatches>,
}

impl ServerState {
    fn new(config: ServerConfig) -> Self {
        let allowed_origin = config
            .allowed_origin
            .as_deref()
            .and_then(TupleOrigin::from_allowed_origin);
        // The Project commands mark the passage index work only with the embedding
        // configuration of the deployment (ADR 0095).
        let project_store = config.database_url.as_ref().map(|url| {
            PostgresProjectReader::new(url.expose_secret())
                .with_max_connections(config.database_max_connections)
                .with_embedding_registration(config.embedding)
        });
        let session_allowed_origins = config
            .session_bindings
            .iter()
            .filter_map(|(handle, binding)| {
                TupleOrigin::from_allowed_origin(&binding.allowed_origin)
                    .map(|origin| (handle.clone(), origin))
            })
            .collect();
        let live_session_bindings = Arc::new(Mutex::new(config.session_bindings.clone()));
        Self {
            allowed_origin,
            session_allowed_origins,
            live_session_bindings,
            project_store,
            run_watches: Arc::clone(&config.run_watches),
            config,
        }
    }

    fn client_session_binding(&self, handle: &str) -> Option<ClientSessionBinding> {
        self.live_session_bindings.lock().ok()?.get(handle).cloned()
    }

    fn refresh_client_session_binding(&self, handle: &str) -> bool {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .ok();
        let Some(now) = now else {
            return false;
        };
        let Ok(mut bindings) = self.live_session_bindings.lock() else {
            return false;
        };
        let Some(binding) = bindings.get_mut(handle) else {
            return false;
        };
        let Some(expires_at_unix_seconds) = now.checked_add(CLIENT_SESSION_BINDING_LIFETIME_SECS)
        else {
            return false;
        };
        binding.issued_at_unix_seconds = now;
        binding.expires_at_unix_seconds = expires_at_unix_seconds;
        true
    }
}

struct ApiError(
    StatusCode,
    Box<(HeaderMap, Json<contracts::StoryOSProblem>)>,
);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (headers, problem) = *self.1;
        (self.0, headers, problem).into_response()
    }
}

impl ApiError {
    fn with_no_store(mut self) -> Self {
        self.1.0.insert(
            header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("no-store"),
        );
        self
    }
}

/// Build the protocol-only router used when no controlled Project store is configured.
pub fn router() -> Router {
    router_with_config(ServerConfig::default())
}

/// Build the API router used by the production Web host and boundary tests.
pub fn router_with_config(config: ServerConfig) -> Router {
    api_router(Arc::new(ServerState::new(config)))
}

pub(crate) fn api_router(state: Arc<ServerState>) -> Router {
    let protocol_method = method_filter(contracts::GET_PROTOCOL_PROFILE_METHOD);
    let project_method = method_filter(contracts::GET_PROJECT_METHOD);
    let chapter_method = method_filter(contracts::GET_CHAPTER_METHOD);
    let challenge_method = method_filter(contracts::CREATE_PROJECT_COMMAND_CHALLENGE_METHOD);
    let create_editor_method = method_filter(contracts::CREATE_EDITOR_SESSION_METHOD);
    let get_editor_method = method_filter(contracts::GET_EDITOR_SESSION_METHOD);
    let apply_author_edit_method = method_filter(contracts::APPLY_AUTHOR_EDIT_METHOD);
    let get_author_edit_outcome_method =
        method_filter(contracts::GET_APPLY_AUTHOR_EDIT_OUTCOME_METHOD);
    let get_snapshot_method = method_filter(contracts::GET_SNAPSHOT_METHOD);
    let get_manuscript_tree_method = method_filter(contracts::GET_MANUSCRIPT_TREE_METHOD);
    let get_statistics_method = method_filter(contracts::GET_STATISTICS_METHOD);
    let export_human_readable_method =
        method_filter(contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_METHOD);
    let get_human_readable_export_method =
        method_filter(contracts::GET_HUMAN_READABLE_MANUSCRIPT_EXPORT_METHOD);
    let export_project_archive_method = method_filter(contracts::EXPORT_PROJECT_ARCHIVE_METHOD);
    let get_export_operation_method = method_filter(contracts::GET_EXPORT_OPERATION_METHOD);
    let search_manuscript_method = method_filter(contracts::SEARCH_MANUSCRIPT_METHOD);
    let activity_stream_method = method_filter(contracts::ACTIVITY_STREAM_METHOD);
    Router::new()
        .route(
            contracts::GET_PROTOCOL_PROFILE_PATH,
            routing::on(protocol_method, get_protocol_profile),
        )
        .route(
            contracts::GET_PROJECT_PATH,
            routing::on(project_method, get_project)
                .on(
                    method_filter(contracts::UPDATE_PROJECT_METHOD),
                    update_project,
                )
                .on(
                    method_filter(contracts::DELETE_PROJECT_METHOD),
                    delete_project,
                ),
        )
        .route(
            contracts::LIST_SKILLS_PATH,
            routing::on(method_filter(contracts::LIST_SKILLS_METHOD), list_skills),
        )
        .route(
            contracts::GET_PROJECT_ASSISTANCE_PATH,
            routing::on(
                method_filter(contracts::GET_PROJECT_ASSISTANCE_METHOD),
                get_project_assistance,
            )
            .on(
                method_filter(contracts::UPDATE_PROJECT_ASSISTANCE_METHOD),
                update_project_assistance,
            ),
        )
        .route(
            contracts::GET_PROJECT_INSTRUCTION_PATH,
            routing::on(
                method_filter(contracts::GET_PROJECT_INSTRUCTION_METHOD),
                get_project_instruction,
            )
            .on(
                method_filter(contracts::UPDATE_PROJECT_INSTRUCTION_METHOD),
                update_project_instruction,
            ),
        )
        .route(
            contracts::LIST_MEMORY_ENTRIES_PATH,
            routing::on(
                method_filter(contracts::LIST_MEMORY_ENTRIES_METHOD),
                list_memory_entries,
            ),
        )
        .route(
            contracts::DELETE_MEMORY_ENTRY_PATH,
            routing::on(
                method_filter(contracts::DELETE_MEMORY_ENTRY_METHOD),
                delete_memory_entry,
            ),
        )
        .route(
            contracts::CREATE_AGENT_RUN_PATH,
            routing::on(
                method_filter(contracts::CREATE_AGENT_RUN_METHOD),
                create_agent_run,
            ),
        )
        .route(
            contracts::STEER_AGENT_RUN_PATH,
            routing::on(method_filter("POST"), steer_agent_run),
        )
        .route(
            contracts::PAUSE_AGENT_RUN_PATH,
            routing::on(
                method_filter(contracts::PAUSE_AGENT_RUN_METHOD),
                pause_agent_run,
            ),
        )
        .route(
            contracts::CANCEL_AGENT_RUN_PATH,
            routing::on(
                method_filter(contracts::CANCEL_AGENT_RUN_METHOD),
                cancel_agent_run,
            ),
        )
        .route(
            contracts::GET_AGENT_RUN_PATH,
            routing::on(
                method_filter(contracts::GET_AGENT_RUN_METHOD),
                get_agent_run,
            ),
        )
        .route(
            contracts::WATCH_AGENT_RUN_PATH,
            routing::on(
                method_filter(contracts::WATCH_AGENT_RUN_METHOD),
                watch_agent_run,
            )
            .on(routing::MethodFilter::HEAD, snapshot_method_not_allowed)
            .fallback(snapshot_method_not_allowed)
            .layer(axum::middleware::map_response(run_watch::no_store)),
        )
        .route(
            contracts::GET_SUBRUN_PATH,
            routing::on(method_filter(contracts::GET_SUBRUN_METHOD), get_subrun),
        )
        .route(
            contracts::LIST_PROJECT_CONVERSATIONS_PATH,
            routing::on(
                method_filter(contracts::LIST_PROJECT_CONVERSATIONS_METHOD),
                list_project_conversations,
            ),
        )
        .route(
            contracts::GET_PROJECT_CONVERSATION_PATH,
            routing::on(
                method_filter(contracts::GET_PROJECT_CONVERSATION_METHOD),
                get_project_conversation,
            ),
        )
        .route(
            contracts::LIST_RESEARCH_SOURCES_PATH,
            routing::on(
                method_filter(contracts::LIST_RESEARCH_SOURCES_METHOD),
                list_research_sources,
            ),
        )
        .route(
            contracts::GET_RESEARCH_SOURCE_PATH,
            routing::on(
                method_filter(contracts::GET_RESEARCH_SOURCE_METHOD),
                get_research_source,
            ),
        )
        .route(
            contracts::GET_RESEARCH_ARTIFACT_PATH,
            routing::on(
                method_filter(contracts::GET_RESEARCH_ARTIFACT_METHOD),
                get_research_artifact,
            ),
        )
        .route(
            contracts::GET_PROPOSAL_PATH,
            routing::on(method_filter(contracts::GET_PROPOSAL_METHOD), get_proposal),
        )
        .route(
            contracts::LIST_CHAPTER_OPEN_PROPOSALS_PATH,
            routing::on(
                method_filter(contracts::LIST_CHAPTER_OPEN_PROPOSALS_METHOD),
                list_chapter_open_proposals,
            ),
        )
        .route(
            contracts::ACCEPT_PROPOSAL_PATH,
            routing::on(
                method_filter(contracts::ACCEPT_PROPOSAL_METHOD),
                accept_proposal,
            ),
        )
        .route(
            contracts::REJECT_PROPOSAL_OPERATIONS_PATH,
            routing::on(
                method_filter(contracts::REJECT_PROPOSAL_OPERATIONS_METHOD),
                reject_proposal_operations,
            ),
        )
        .route(
            contracts::WITHDRAW_PROPOSAL_PATH,
            routing::on(
                method_filter(contracts::WITHDRAW_PROPOSAL_METHOD),
                withdraw_proposal,
            ),
        )
        .route(
            contracts::GET_CHAPTER_PATH,
            routing::on(chapter_method, get_chapter)
                .on(
                    method_filter(contracts::UPDATE_CHAPTER_METHOD),
                    update_chapter,
                )
                .on(
                    method_filter(contracts::DELETE_CHAPTER_METHOD),
                    delete_chapter,
                ),
        )
        .route(
            contracts::CREATE_PROJECT_CHALLENGE_PATH,
            routing::on(
                method_filter(contracts::CREATE_PROJECT_CHALLENGE_METHOD),
                create_project_challenge,
            ),
        )
        .route(
            contracts::CREATE_PROJECT_PATH,
            routing::on(
                method_filter(contracts::LIST_PROJECTS_METHOD),
                list_projects,
            )
            .on(
                method_filter(contracts::CREATE_PROJECT_METHOD),
                create_project,
            ),
        )
        .route(
            contracts::CREATE_VOLUME_PATH,
            routing::on(
                method_filter(contracts::CREATE_VOLUME_METHOD),
                create_volume,
            ),
        )
        .route(
            contracts::UPDATE_VOLUME_PATH,
            routing::on(
                method_filter(contracts::UPDATE_VOLUME_METHOD),
                update_volume,
            )
            .on(
                method_filter(contracts::DELETE_VOLUME_METHOD),
                delete_volume,
            ),
        )
        .route(
            contracts::CREATE_CHAPTER_PATH,
            routing::on(
                method_filter(contracts::CREATE_CHAPTER_METHOD),
                create_chapter,
            ),
        )
        .route(
            contracts::SET_CURRENT_CHAPTER_PATH,
            routing::on(
                method_filter(contracts::SET_CURRENT_CHAPTER_METHOD),
                set_current_chapter,
            ),
        )
        .route(
            contracts::CREATE_PROJECT_COMMAND_CHALLENGE_PATH,
            routing::on(challenge_method, create_project_command_challenge),
        )
        .route(
            contracts::CREATE_EDITOR_SESSION_PATH,
            routing::on(create_editor_method, create_editor_session),
        )
        .route(
            contracts::GET_EDITOR_SESSION_PATH,
            routing::on(get_editor_method, get_editor_session),
        )
        .route(
            contracts::APPLY_AUTHOR_EDIT_PATH,
            routing::on(apply_author_edit_method, apply_author_edit),
        )
        .route(
            contracts::UNDO_LATEST_AUTHOR_ACTION_PATH,
            routing::on(
                method_filter(contracts::UNDO_LATEST_AUTHOR_ACTION_METHOD),
                undo_latest_author_action,
            ),
        )
        .route(
            contracts::GET_APPLY_AUTHOR_EDIT_OUTCOME_PATH,
            routing::on(
                get_author_edit_outcome_method,
                get_apply_author_edit_outcome,
            )
            .fallback(apply_author_edit_outcome_method_not_allowed),
        )
        .route(
            contracts::GET_SNAPSHOT_PATH,
            routing::on(get_snapshot_method, get_snapshot).fallback(snapshot_method_not_allowed),
        )
        .route(
            contracts::GET_MANUSCRIPT_TREE_PATH,
            routing::on(get_manuscript_tree_method, get_manuscript_tree),
        )
        .route(
            contracts::GET_STATISTICS_PATH,
            routing::on(get_statistics_method, get_statistics),
        )
        .route(
            contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_PATH,
            routing::on(
                export_human_readable_method,
                export_human_readable_manuscript,
            ),
        )
        .route(
            contracts::GET_HUMAN_READABLE_MANUSCRIPT_EXPORT_PATH,
            routing::on(
                get_human_readable_export_method,
                get_human_readable_manuscript_export_query,
            ),
        )
        .route(
            contracts::EXPORT_PROJECT_ARCHIVE_PATH,
            routing::on(export_project_archive_method, export_project_archive),
        )
        .route(
            contracts::GET_EXPORT_OPERATION_PATH,
            routing::on(get_export_operation_method, get_export_operation_query),
        )
        .route(
            contracts::SEARCH_MANUSCRIPT_PATH,
            routing::on(search_manuscript_method, search_manuscript_query),
        )
        .route(
            contracts::ACTIVITY_STREAM_PATH,
            routing::on(activity_stream_method, activity_stream)
                .fallback(snapshot_method_not_allowed),
        )
        .with_state(state)
}

fn method_filter(method: &str) -> routing::MethodFilter {
    let method = Method::from_bytes(method.as_bytes()).expect("contract method must be valid HTTP");
    routing::MethodFilter::try_from(method).expect("contract method must be routable")
}

async fn get_protocol_profile() -> Json<contracts::Release1ProtocolProfile> {
    Json(contracts::release1_protocol_profile())
}

async fn get_project(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<contracts::GetProjectResponse>, ApiError> {
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    let reader = project_reader(&state).await?;
    let Some(OpenedProject {
        project,
        paragraph_first_line,
    }) = open_project(&reader, &scope)
        .await
        .map_err(service_unavailable)?
    else {
        return Err(resource_unavailable());
    };
    Ok(Json(contracts::GetProjectResponse {
        schema_id: "storyos.query.project.response.v1".to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        project: contracts::ControlledProject {
            project_id: project.project_id.as_ref().to_owned(),
            title: project.title,
            open: match project.current_chapter_id {
                Some(chapter_id) => contracts::ProjectOpenState::CurrentChapter {
                    current_chapter_id: chapter_id.as_ref().to_owned(),
                },
                None => contracts::ProjectOpenState::Empty,
            },
        },
        paragraph_first_line: contract_first_line(paragraph_first_line),
    }))
}

fn contract_first_line(first_line: storyos_application::FirstLine) -> contracts::FirstLine {
    match first_line {
        storyos_application::FirstLine::Indented => contracts::FirstLine::Indented,
        storyos_application::FirstLine::Flush => contracts::FirstLine::Flush,
    }
}

fn authenticate_scope(
    state: &ServerState,
    headers: &HeaderMap,
    project_id: &str,
    origin_policy: RequestOriginPolicy,
) -> Result<ApplicationScope, ApiError> {
    valid_uuid(project_id)?;
    let request_origin = validate_request_site(state, headers, origin_policy)?;
    let session_handle = session_cookie(headers).ok_or_else(authentication_required)?;
    let binding = state
        .client_session_binding(session_handle)
        .ok_or_else(authentication_required)?;
    validate_session_binding(state, session_handle, &binding, headers, &request_origin)?;
    Ok(ApplicationScope::new(
        binding.owner_user_id.clone(),
        ProjectId::new(project_id),
    ))
}

fn validate_request_site(
    state: &ServerState,
    headers: &HeaderMap,
    origin_policy: RequestOriginPolicy,
) -> Result<TupleOrigin, ApiError> {
    let config = &state.config;
    let host = headers.get("host").and_then(|value| value.to_str().ok());
    if let Some(expected) = &config.allowed_host
        && host != Some(expected.as_str())
    {
        return Err(request_site_refused());
    }
    let origin = request_origin(headers, origin_policy).ok_or_else(request_site_refused)?;
    if config.allowed_origin.is_some() && state.allowed_origin.as_ref() != Some(&origin) {
        return Err(request_site_refused());
    }
    Ok(origin)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum PresentedSessionCookie<'a> {
    Absent,
    Invalid,
    Handle(&'a str),
}

pub(crate) fn presented_session_cookie(headers: &HeaderMap) -> PresentedSessionCookie<'_> {
    let mut cookie_headers = headers.get_all("cookie").iter();
    let Some(cookie) = cookie_headers.next() else {
        return PresentedSessionCookie::Absent;
    };
    if cookie_headers.next().is_some() {
        return PresentedSessionCookie::Invalid;
    }
    let Ok(cookie) = cookie.to_str() else {
        return PresentedSessionCookie::Invalid;
    };

    let mut session_handle = None;
    for part in cookie.split(';') {
        if let Some(value) = part.trim().strip_prefix("storyos_session=")
            && (value.is_empty() || session_handle.replace(value).is_some())
        {
            return PresentedSessionCookie::Invalid;
        }
    }
    match session_handle {
        Some(handle) => PresentedSessionCookie::Handle(handle),
        None => PresentedSessionCookie::Absent,
    }
}

fn session_cookie(headers: &HeaderMap) -> Option<&str> {
    match presented_session_cookie(headers) {
        PresentedSessionCookie::Handle(handle) => Some(handle),
        PresentedSessionCookie::Absent | PresentedSessionCookie::Invalid => None,
    }
}

fn validate_session_binding(
    state: &ServerState,
    session_handle: &str,
    binding: &ClientSessionBinding,
    headers: &HeaderMap,
    request_origin: &TupleOrigin,
) -> Result<(), ApiError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| authentication_required())?
        .as_secs();
    let host = headers.get("host").and_then(|value| value.to_str().ok());
    let valid = host == Some(binding.allowed_host.as_str())
        && state.session_allowed_origins.get(session_handle) == Some(request_origin)
        && binding.session_generation == state.config.current_session_generation
        && binding.issued_at_unix_seconds <= now
        && now < binding.expires_at_unix_seconds
        && state.config.accepted_client_contract_revision.as_deref()
            == Some(binding.client_contract_revision.as_str())
        && state.config.accepted_security_policy_revision.as_deref()
            == Some(binding.security_policy_revision.as_str());
    if valid {
        Ok(())
    } else {
        Err(authentication_required())
    }
}

fn valid_uuid(value: &str) -> Result<(), ApiError> {
    canonical_uuid(value).map(|_| ())
}

/// The value of a request identity in the canonical form of the Server.
fn canonical_uuid(value: &str) -> Result<String, ApiError> {
    Uuid::parse_str(value)
        .map(|uuid| uuid.to_string())
        .map_err(|_| {
            problem(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "The request identity is invalid.",
            )
        })
}

async fn project_reader(state: &ServerState) -> Result<PostgresProjectReader, ApiError> {
    let store = state.project_store.as_ref().ok_or_else(|| {
        problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "project_store_unavailable",
            "The Project store is unavailable.",
        )
    })?;
    match store.require_release1_storage_activation_proof().await {
        Ok(()) => Ok(store.clone()),
        Err(StorageActivationProofError::IdentityMismatch) => Err(upgrade_required()),
        Err(StorageActivationProofError::MissingOrInactive) => {
            tracing::warn!(
                reason = "storage_activation_missing_or_inactive",
                "the Project store is unavailable"
            );
            Err(problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "project_store_unavailable",
                "The Project store is unavailable.",
            ))
        }
        Err(StorageActivationProofError::Unavailable(source)) => {
            record_unavailable(&*source);
            Err(problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "project_store_unavailable",
                "The Project store is unavailable.",
            ))
        }
    }
}

/// Writes the SQLSTATE code of a store failure that a `503` response hides (ADR 0047).
fn record_unavailable(source: &(dyn std::error::Error + 'static)) {
    tracing::warn!(
        reason = "unavailable",
        sql_state = SqlState(source).diagnostic(),
        "the store is unavailable"
    );
}

fn contract_scope(scope: &ApplicationScope) -> contracts::ProjectScope {
    contracts::ProjectScope {
        owner_user_id: scope.owner_user_id.as_ref().to_owned(),
        project_id: scope.project_id.as_ref().to_owned(),
    }
}

fn service_unavailable(error: storyos_application::ProjectReadError) -> ApiError {
    record_unavailable(&error);
    problem(
        StatusCode::SERVICE_UNAVAILABLE,
        "project_store_unavailable",
        "The Project store is unavailable.",
    )
}

fn upgrade_required() -> ApiError {
    problem(
        StatusCode::CONFLICT,
        "upgrade_required",
        "The store release identity does not match.",
    )
}

fn authentication_required() -> ApiError {
    problem(
        StatusCode::UNAUTHORIZED,
        "authentication_required",
        "Authentication is required.",
    )
}

fn request_site_refused() -> ApiError {
    problem(
        StatusCode::FORBIDDEN,
        "request_site_refused",
        "The request site is not allowed.",
    )
}

fn resource_unavailable() -> ApiError {
    problem(
        StatusCode::NOT_FOUND,
        "resource_unavailable",
        "The requested resource is unavailable.",
    )
}

fn invalid_request() -> ApiError {
    problem(
        StatusCode::BAD_REQUEST,
        "invalid_request",
        "The request is invalid.",
    )
}

fn payload_too_large() -> ApiError {
    problem(
        StatusCode::PAYLOAD_TOO_LARGE,
        "payload_too_large",
        "The request exceeds the active Protocol Limit Profile.",
    )
}

fn invalid_request_shape() -> ApiError {
    problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_request_shape",
        "The request does not match its closed schema.",
    )
}

fn command_target_refused() -> ApiError {
    problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "command_target_refused",
        "The command target is not in the closed Release 1 contract.",
    )
}

fn challenge_store_unavailable() -> ApiError {
    problem(
        StatusCode::SERVICE_UNAVAILABLE,
        "challenge_store_unavailable",
        "The command challenge store is unavailable.",
    )
}

fn challenge_error(error: ProjectCommandChallengeError) -> ApiError {
    match error {
        ProjectCommandChallengeError::BindingConflict => problem(
            StatusCode::CONFLICT,
            "idempotency_binding_conflict",
            "The idempotency key is already bound to another command.",
        ),
        ProjectCommandChallengeError::InvalidOrExpired => problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "challenge_invalid",
            "The command challenge is invalid or expired.",
        ),
        ProjectCommandChallengeError::MissingProject => resource_unavailable(),
        ProjectCommandChallengeError::RateLimited {
            retry_after_seconds,
        } => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::RETRY_AFTER,
                retry_after_seconds
                    .to_string()
                    .parse()
                    .expect("retry seconds must be a valid header value"),
            );
            ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                Box::new((
                    headers,
                    Json(contracts::StoryOSProblem {
                        schema_id: "storyos.problem.v1".to_owned(),
                        code: "challenge_rate_limited".to_owned(),
                        message: "The command challenge rate limit is exceeded.".to_owned(),
                    }),
                )),
            )
        }
        ProjectCommandChallengeError::Unavailable(source) => {
            record_unavailable(&*source);
            challenge_store_unavailable()
        }
    }
}

fn problem(status: StatusCode, code: &str, message: &str) -> ApiError {
    ApiError(
        status,
        Box::new((
            HeaderMap::new(),
            Json(contracts::StoryOSProblem {
                schema_id: "storyos.problem.v1".to_owned(),
                code: code.to_owned(),
                message: message.to_owned(),
            }),
        )),
    )
}

fn contract_chapter_revision(
    revision_id: String,
    body: String,
    blocks: Vec<storyos_application::ManuscriptBlock>,
) -> contracts::AuthoritativeChapterRevision {
    contracts::AuthoritativeChapterRevision {
        revision_id,
        body,
        blocks: blocks
            .into_iter()
            .map(|block| contracts::ManuscriptBlock {
                manuscript_block_id: block.manuscript_block_id,
                block_kind: match block.block_kind {
                    storyos_application::ManuscriptBlockKind::Paragraph => {
                        contracts::ManuscriptBlockKind::Paragraph
                    }
                    storyos_application::ManuscriptBlockKind::Heading => {
                        contracts::ManuscriptBlockKind::Heading
                    }
                },
                text: block.text,
                first_line: block.first_line.map(contract_first_line),
            })
            .collect(),
    }
}

#[cfg(test)]
#[path = "client_session_binding_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "project_command_challenge_tests.rs"]
mod project_command_challenge_tests;

#[cfg(test)]
mod chapter_revision_tests {
    use super::contract_chapter_revision;
    use storyos_application::{FirstLine, ManuscriptBlock, ManuscriptBlockKind};

    /// The read of a Chapter and of a Revision gives the first line of each paragraph that has
    /// one, and no key for a Block with none (ADR 0126).
    #[test]
    fn the_revision_of_a_chapter_gives_the_first_line_of_a_paragraph() {
        let block = |id: &str, first_line| ManuscriptBlock {
            manuscript_block_id: id.to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: "Text".to_owned(),
            first_line,
        };
        let revision = contract_chapter_revision(
            "revision".to_owned(),
            "Text\nText".to_owned(),
            vec![block("flush", Some(FirstLine::Flush)), block("none", None)],
        );
        assert_eq!(
            serde_json::to_value(&revision.blocks).unwrap(),
            serde_json::json!([
                {"manuscript_block_id": "flush", "block_kind": "paragraph", "text": "Text",
                 "first_line": "flush"},
                {"manuscript_block_id": "none", "block_kind": "paragraph", "text": "Text"},
            ])
        );
    }
}
