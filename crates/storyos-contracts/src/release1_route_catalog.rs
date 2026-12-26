//! The route catalog metadata of each registered operation, and the generated route catalog.

use serde::Serialize;
use serde_json::{Value, json};

use crate::release1::QueryOperation;
use crate::release1_operation_registry::RegisteredOperation;
use crate::release1_operation_table::registered_operations;
use crate::release1_project_activity::ProjectActivityKind;
use crate::release1_wire::json_bytes;

#[path = "release1_route_catalog_capabilities.rs"]
mod capabilities;
#[path = "release1_route_catalog_events.rs"]
mod events;
#[path = "release1_route_catalog_sections.rs"]
mod sections;

pub(super) const ROUTE_CATALOG_PATH: &str =
    "generated/route-catalog/versioned-protocol-release-1-route-catalog.json";
const WIRE_OWNER: Owner = Owner::Protocol;
const DURABLE_VISIBILITY: &str =
    "only after the durable transition or async settlement named by the operation";

/// A named semantic owner; `sections` gives the document anchor of each owner.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Owner {
    Protocol,
    Core,
    Admission,
    Editor,
    Assistance,
    Artifact,
    Replay,
    Storage,
    Retention,
    Deletion,
    Release,
    Context,
    Memory,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ActionClass {
    None,
    ExplicitProjectCommand,
    ExplicitEditorCommand,
    DirectEditorAction,
    SessionControl,
    AgentRunStart,
    AgentRunControl,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Admission {
    Query,
    Challenge,
    Sse,
    AuthorCommand,
    /// A solved Command Challenge with no Author Command Admission record (ADR 0120).
    ChallengeWithoutRecord,
    AuthorCommandOrAsyncOperation,
    ProducerCause,
    SessionControl,
}

/// The Editor Session rule of one operation.
#[derive(Clone, Copy)]
pub(super) enum EditorRule {
    Unbound,
    Optional,
    NewSession,
    Required,
}

impl EditorRule {
    fn json(self) -> Value {
        let session = match self {
            Self::Unbound => "none",
            Self::Optional => "optional",
            Self::NewSession => "new",
            Self::Required => "required",
        };
        json!({ "session": session })
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Idempotency {
    None,
    BodyKeyAndChallenge,
    PathKeyAndChallenge,
    StreamCursor,
    HeaderAndAdmissionRecord,
    /// The idempotency key and the Command Challenge, with no stored record: a retry after the commit gets 404.
    HeaderAndChallenge,
    HeaderAndOperationRecord,
}

#[derive(Clone, Copy)]
pub(super) enum Settlement {
    Read,
    Challenge,
    Stream,
    Committed,
    CommittedOrReconfirmation,
    /// Accepted; the settlement is observed through the named GET query.
    Accepted {
        query: &'static QueryOperation,
        operation_ref: &'static str,
    },
}

impl Settlement {
    fn json(self, http_statuses: &[u16]) -> Value {
        let (mode, acknowledgements): (_, &[&str]) = match self {
            Self::Read => ("read", &[]),
            Self::Challenge => ("challenge", &[]),
            Self::Stream => ("stream", &[]),
            Self::Committed => ("sync", &["committed"]),
            Self::CommittedOrReconfirmation => ("sync", &["committed", "requires_reconfirmation"]),
            Self::Accepted { .. } => ("async", &["accepted"]),
        };
        let mut settlement = json!({
            "mode": mode, "acknowledgements": acknowledgements, "http_statuses": http_statuses,
            "settlement_query": null, "operation_ref": null,
        });
        if let Self::Accepted {
            query,
            operation_ref,
        } = self
        {
            settlement["settlement_query"] = json!(query.path);
            settlement["settlement_query_operation_id"] = json!(query.operation_id);
            settlement["operation_ref"] =
                json!({ "kind": operation_ref, "id_source": "operation_ref" });
        }
        settlement
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ErrorProfile {
    CommandSync,
    EditorCommand,
    AsyncCommand,
    SessionControl,
    QueryCanonical,
    QueryCurrent,
    QueryCurrentChapter,
    QueryProjection,
    QueryProtocol,
    Challenge,
    Stream,
}

/// The admission, idempotency, settlement, and error rules that operations share.
#[derive(Clone, Copy)]
pub(super) struct Binding {
    pub(super) action_class: ActionClass,
    pub(super) admission: Admission,
    pub(super) editor: EditorRule,
    pub(super) idempotency: Idempotency,
    pub(super) settlement: Settlement,
    pub(super) error_profile: ErrorProfile,
}

impl Binding {
    pub(super) const PROTOCOL_QUERY: Self =
        Self::query(EditorRule::Unbound, ErrorProfile::QueryProtocol);
    pub(super) const PROJECT_QUERY: Self =
        Self::query(EditorRule::Unbound, ErrorProfile::QueryCanonical);
    pub(super) const CANONICAL_QUERY: Self =
        Self::query(EditorRule::Optional, ErrorProfile::QueryCanonical);
    /// A path-only read of the current Project with no cursor, Snapshot binding, or body.
    pub(super) const CURRENT_PROJECT_QUERY: Self =
        Self::query(EditorRule::Unbound, ErrorProfile::QueryCurrent);
    /// A path-only read of the current Chapter with no cursor, Snapshot binding, or body.
    pub(super) const CURRENT_CHAPTER_QUERY: Self =
        Self::query(EditorRule::Optional, ErrorProfile::QueryCurrentChapter);
    pub(super) const PROJECTION_QUERY: Self =
        Self::query(EditorRule::Optional, ErrorProfile::QueryProjection);
    pub(super) const CHALLENGE: Self = Self {
        action_class: ActionClass::None,
        admission: Admission::Challenge,
        editor: EditorRule::Unbound,
        idempotency: Idempotency::BodyKeyAndChallenge,
        settlement: Settlement::Challenge,
        error_profile: ErrorProfile::Challenge,
    };
    pub(super) const PROJECT_COMMAND: Self = Self {
        action_class: ActionClass::ExplicitProjectCommand,
        admission: Admission::AuthorCommand,
        editor: EditorRule::Unbound,
        idempotency: Idempotency::HeaderAndAdmissionRecord,
        settlement: Settlement::CommittedOrReconfirmation,
        error_profile: ErrorProfile::CommandSync,
    };
    /// The delete of a whole Project (ADR 0120). It removes the admission and Receipt rows of the Project, so it
    /// keeps no record, and its only acknowledgement is the committed response.
    pub(super) const PROJECT_DELETE: Self = Self {
        action_class: ActionClass::ExplicitProjectCommand,
        admission: Admission::ChallengeWithoutRecord,
        editor: EditorRule::Unbound,
        idempotency: Idempotency::HeaderAndChallenge,
        settlement: Settlement::Committed,
        error_profile: ErrorProfile::CommandSync,
    };
    pub(super) const EDITOR_COMMAND: Self = Self {
        action_class: ActionClass::ExplicitEditorCommand,
        admission: Admission::AuthorCommand,
        editor: EditorRule::Required,
        idempotency: Idempotency::HeaderAndAdmissionRecord,
        settlement: Settlement::CommittedOrReconfirmation,
        error_profile: ErrorProfile::EditorCommand,
    };
    pub(super) const AGENT_RUN_CONTROL: Self = Self {
        action_class: ActionClass::AgentRunControl,
        admission: Admission::ProducerCause,
        editor: EditorRule::Optional,
        idempotency: Idempotency::HeaderAndOperationRecord,
        settlement: Settlement::Committed,
        error_profile: ErrorProfile::CommandSync,
    };

    const fn query(editor: EditorRule, error_profile: ErrorProfile) -> Self {
        Self {
            action_class: ActionClass::None,
            admission: Admission::Query,
            editor,
            idempotency: Idempotency::None,
            settlement: Settlement::Read,
            error_profile,
        }
    }

    fn json(self, http_statuses: &[u16]) -> Value {
        json!({
            "action_class": self.action_class, "admission": self.admission,
            "editor": self.editor.json(), "idempotency": self.idempotency,
            "settlement": self.settlement.json(http_statuses), "error_profile": self.error_profile,
        })
    }
}

/// The route catalog metadata of one registered operation.
#[derive(Clone, Copy)]
pub(super) struct OperationCatalog {
    shape: &'static str,
    semantic_owner: Owner,
    binding: Binding,
    success: &'static [ProjectActivityKind],
    no_effect: &'static [ProjectActivityKind],
    visibility: &'static str,
    notes: Option<&'static str>,
    action_coverage: &'static [&'static str],
    query_proof: &'static [(&'static str, &'static str)],
}

impl OperationCatalog {
    pub(super) const fn new(shape: &'static str, semantic_owner: Owner, binding: Binding) -> Self {
        Self {
            shape,
            semantic_owner,
            binding,
            success: &[],
            no_effect: &[],
            visibility: DURABLE_VISIBILITY,
            notes: None,
            action_coverage: &[],
            query_proof: &[],
        }
    }

    /// The Project Activity of a settled command; each kind maps to all of its Event schemas.
    pub(super) const fn activity(
        self,
        success: &'static [ProjectActivityKind],
        no_effect: &'static [ProjectActivityKind],
    ) -> Self {
        Self {
            success,
            no_effect,
            ..self
        }
    }

    pub(super) const fn visibility(self, visibility: &'static str) -> Self {
        Self { visibility, ..self }
    }

    pub(super) const fn notes(self, notes: &'static str) -> Self {
        Self {
            notes: Some(notes),
            ..self
        }
    }

    pub(super) const fn action_coverage(self, action_coverage: &'static [&'static str]) -> Self {
        Self {
            action_coverage,
            ..self
        }
    }

    pub(super) const fn query_proof(
        self,
        query_proof: &'static [(&'static str, &'static str)],
    ) -> Self {
        Self {
            query_proof,
            ..self
        }
    }
}

/// Write the route catalog from the operation table, the event list, and the catalog sections.
pub(super) fn route_catalog_bytes() -> Vec<u8> {
    let mut catalog = sections::catalog_sections();
    catalog["operations"] = registered_operations().map(operation_json).collect();
    catalog["events"] = events::catalog_events().collect();
    json_bytes(&catalog)
}

fn operation_json(registered: &RegisteredOperation) -> Value {
    let operation = registered.operation;
    let catalog = &registered.catalog;
    let statuses = operation
        .responses
        .iter()
        .map(|(status, _)| *status)
        .collect::<Vec<_>>();
    let event_schemas = |kinds: &[ProjectActivityKind]| {
        kinds
            .iter()
            .flat_map(|kind| kind.event_schemas())
            .collect::<Vec<_>>()
    };
    let mut entry = catalog.binding.json(&statuses);
    let fields = json!({
        "operation_id": operation.operation_id, "kind": registered.kind.as_str(),
        "method": operation.method.as_str(), "path": operation.path, "shape": catalog.shape,
        "semantic_owner": catalog.semantic_owner, "wire_owner": WIRE_OWNER,
        "schemas": {
            "request": operation.request_schema, "response": operation.response_schema,
            "request_source": WIRE_OWNER, "response_source": WIRE_OWNER,
            "semantic_source": catalog.semantic_owner,
        },
        "preconditions": registered.graph.preconditions(),
        "activity": {
            "success": event_schemas(catalog.success), "no_effect": event_schemas(catalog.no_effect),
            "pre_admission": "none", "visibility": catalog.visibility,
        },
        "fixtures": { "positive": operation.fixture },
    });
    extend(&mut entry, fields);
    if let Some(notes) = catalog.notes {
        entry["notes"] = json!(notes);
    }
    if !catalog.action_coverage.is_empty() {
        entry["action_coverage"] = json!(catalog.action_coverage);
    }
    if !catalog.query_proof.is_empty() {
        entry["query_proof"] = catalog
            .query_proof
            .iter()
            .map(|(key, value)| ((*key).to_owned(), json!(value)))
            .collect();
    }
    entry
}

fn extend(object: &mut Value, fields: Value) {
    if let (Value::Object(object), Value::Object(fields)) = (object, fields) {
        object.extend(fields);
    }
}

#[cfg(test)]
#[path = "release1_route_catalog_rule_tests.rs"]
mod rule_tests;
#[cfg(test)]
#[path = "release1_route_catalog_tests.rs"]
mod tests;
