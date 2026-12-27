//! The rows of the Project creation and Project queries in the operation table.

use ts_rs::TS;

use super::{
    DATE_TIME, Edit, Fixture, Headers, NO_PATCHES, OperationRow, Patch, SCHEMA_ID, SchemaSource,
    SchemaSources, U64, UUID, raw_schema,
};
use crate::release1::{
    GET_PROJECT, GET_PROTOCOL_PROFILE, GetProjectResponse, Release1CompatibilityIdentity,
    Release1ProtocolProfile,
};
use crate::release1_create_project::{
    CREATE_PROJECT, CreateProjectInput, CreateProjectRequest, CreateProjectResponse,
    FirstChapterInput,
};
use crate::release1_list_projects::{LIST_PROJECTS, ListProjectsResponse, ProjectListItem};
use crate::release1_operation_registry::{ClientOverride, RegisteredOperation};
use crate::release1_project_activity::ProjectActivityKind;
use crate::release1_route_catalog::{Binding, OperationCatalog, Owner};

pub(super) const GET_PROTOCOL_PROFILE_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(
        &GET_PROTOCOL_PROFILE,
        &["active_public_release_profile"],
        OperationCatalog::new("protocol:profile", Owner::Protocol, Binding::PROTOCOL_QUERY)
            .notes(GET_PROTOCOL_PROFILE_NOTES),
    )
    .client(ClientOverride::ResponseType("Release1ProtocolProfile")),
    summary: "Discover the active StoryOS Release 1 protocol profile",
    headers: Headers::NONE,
    schemas: SchemaSources::get(SchemaSource::typed(
        "protocol-profile-response",
        raw_schema::<Release1ProtocolProfile>,
        "StoryOS Release 1 Protocol Profile",
        NO_PATCHES,
    )),
    typescript: &[
        Release1CompatibilityIdentity::decl,
        Release1ProtocolProfile::decl,
    ],
    fixture: Fixture::ProtocolProfile,
};

pub(super) const CREATE_PROJECT_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(
        &CREATE_PROJECT,
        &[
            "server_derived_user",
            "prospective_project_scope",
            "strict_origin",
            "protected_client_session_binding",
            "idempotency_key",
            "expected_absent_project",
        ],
        OperationCatalog::new("project:create", Owner::Release, Binding::PROJECT_COMMAND)
            .activity(&[ProjectActivityKind::ProjectCreated], &[])
            .notes("The only command admitted against a prospective Project Scope."),
    )
    .client(ClientOverride::NoDigest),
    summary: "Create one Project, with its first Chapter when the request names it",
    headers: Headers::COMMAND,
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "create-project-request",
            raw_schema::<CreateProjectRequest>,
            "StoryOS Create Project Request",
            CREATE_PROJECT_REQUEST,
        ),
        SchemaSource::typed(
            "create-project-response",
            raw_schema::<CreateProjectResponse>,
            "StoryOS Create Project Response",
            CREATE_PROJECT_RESPONSE,
        ),
    ),
    typescript: &[
        FirstChapterInput::decl,
        CreateProjectInput::decl,
        CreateProjectRequest::decl,
        CreateProjectResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "author_command_admission_id": "018f0000-0000-7001-8000-000000000212",
      "command_id": "018f0000-0000-7001-8000-000000000211",
      "correlation_id": "018f0000-0000-7001-8000-000000000210",
      "project": {
        "open": {"kind": "empty"},
        "project_id": "018f0000-0000-7001-8000-000000000201",
        "title": "Empty Novel"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "receipt": {
        "artifact_lifecycle_event_refs": [],
        "author_action_sequence": null,
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000212",
        "authoritative_commit_ids": [],
        "authoritative_revision_ids": [],
        "command_digest": {
          "algorithm": "sha256",
          "profile": "storyos.command.createProject.jcs.v1",
          "value_hex_lowercase": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        },
        "command_kind": "createProject",
        "condition_refs": [],
        "created_at": "2026-08-25T08:05:00.000Z",
        "draft_artifact_refs": [],
        "expected_heads": [],
        "idempotency_key": "018f0000-0000-7001-8000-000000000214",
        "prior_heads": [],
        "producer_cause": "author_command_admission",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000201"
        },
        "proposal_revision_ids": [],
        "receipt_id": "018f0000-0000-7001-8000-000000000213",
        "result": "authoritative_applied",
        "resulting_heads": []
      },
      "schema_id": "storyos.command.create-project.response.v1"
    }"#,
    ),
};

pub(super) const LIST_PROJECTS_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(
        &LIST_PROJECTS,
        &["server_derived_user"],
        OperationCatalog::new(
            "project:collection-read",
            Owner::Release,
            Binding::PROJECT_QUERY,
        ),
    ),
    summary: "List Projects owned by the current User",
    headers: Headers::NONE,
    schemas: SchemaSources::get(SchemaSource::typed(
        "project-list-response",
        raw_schema::<ListProjectsResponse>,
        "StoryOS Project List Response",
        LIST_PROJECTS_RESPONSE,
    )),
    typescript: &[ProjectListItem::decl, ListProjectsResponse::decl],
    fixture: Fixture::Json(
        r#"{
      "correlation_id": "018f0000-0000-7001-8000-000000000013",
      "owner_user_id": "018f0000-0000-7001-8000-000000000001",
      "projects": [
        {
          "archived": false,
          "open": {
            "current_chapter_id": "018f0000-0000-7001-8000-000000000003",
            "kind": "current_chapter"
          },
          "project_scope": {
            "owner_user_id": "018f0000-0000-7001-8000-000000000001",
            "project_id": "018f0000-0000-7001-8000-000000000002"
          },
          "revision": "1",
          "title": "Project A"
        },
        {
          "archived": true,
          "open": {"kind": "empty"},
          "project_scope": {
            "owner_user_id": "018f0000-0000-7001-8000-000000000001",
            "project_id": "018f0000-0000-7001-8000-000000000012"
          },
          "revision": "1",
          "title": "Empty Novel"
        }
      ],
      "schema_id": "storyos.query.project-list.response.v1"
    }"#,
    ),
};

pub(super) const GET_PROJECT_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(
        &GET_PROJECT,
        &["server_derived_project_scope", "project_visibility"],
        OperationCatalog::new(
            "project:read",
            Owner::Release,
            Binding::CURRENT_PROJECT_QUERY,
        ),
    ),
    summary: "Read one controlled StoryOS Project",
    headers: Headers::NONE,
    schemas: SchemaSources::get(SchemaSource::typed(
        "project-response",
        raw_schema::<GetProjectResponse>,
        "StoryOS Project Query Response",
        NO_PATCHES,
    )),
    typescript: &[GetProjectResponse::decl],
    fixture: Fixture::Json(
        r#"{
      "correlation_id": "018f0000-0000-7001-8000-000000000005",
      "paragraph_first_line": "indented",
      "project": {
        "open": {
          "current_chapter_id": "018f0000-0000-7001-8000-000000000003",
          "kind": "current_chapter"
        },
        "project_id": "018f0000-0000-7001-8000-000000000002",
        "title": "受控项目"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000002"
      },
      "revision": "1",
      "schema_id": "storyos.query.project.response.v1"
    }"#,
    ),
};

const GET_PROTOCOL_PROFILE_NOTES: &str =
    "Project-free profile discovery; no Project Scope or session authority is returned.";

const CREATE_PROJECT_TITLES: &[&str] = &[
    "/$defs/CreateProjectInput/properties/title",
    "/$defs/FirstChapterInput/properties/chapter_title",
    "/$defs/FirstChapterInput/properties/volume_title",
];

const CREATE_PROJECT_REQUEST: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/CreateProjectInput/properties/correlation_id",
            "/properties/prospective_project_id",
        ],
    ),
    Patch(Edit::MinLength(1), CREATE_PROJECT_TITLES),
    Patch(Edit::MaxUtf8Bytes(1024), CREATE_PROJECT_TITLES),
    Patch(SCHEMA_ID, &["/properties/command_schema"]),
];

const CREATE_PROJECT_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/DomainReceipt/properties/author_command_admission_id",
            "/$defs/DomainReceipt/properties/idempotency_key",
            "/$defs/DomainReceipt/properties/receipt_id",
            "/properties/author_command_admission_id",
            "/properties/command_id",
            "/properties/correlation_id",
        ],
    ),
    Patch(DATE_TIME, &["/$defs/DomainReceipt/properties/created_at"]),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];

const LIST_PROJECTS_RESPONSE: &[Patch] = &[
    Patch(U64, &["/$defs/ProjectListItem/properties/revision"]),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ProjectListItem/properties/title"],
    ),
    Patch(
        Edit::MaxUtf8Bytes(1024),
        &["/$defs/ProjectListItem/properties/title"],
    ),
    Patch(
        UUID,
        &[
            "/$defs/ProjectScope/properties/owner_user_id",
            "/$defs/ProjectScope/properties/project_id",
            "/properties/correlation_id",
            "/properties/owner_user_id",
        ],
    ),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];
