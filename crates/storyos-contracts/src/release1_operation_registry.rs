//! The registered operation of each row of the operation table, and the artifact parts that it gives.

use crate::release1::QueryOperation;

pub(super) struct RegisteredOperation {
    pub(super) operation: &'static QueryOperation,
    pub(super) kind: OperationKind,
    pub(super) client: ClientOverride,
}

impl RegisteredOperation {
    pub(super) const fn query(operation: &'static QueryOperation) -> Self {
        Self::of(operation, OperationKind::Query)
    }

    pub(super) const fn command(operation: &'static QueryOperation) -> Self {
        Self::of(operation, OperationKind::Command)
    }

    pub(super) const fn stream(operation: &'static QueryOperation) -> Self {
        Self::of(operation, OperationKind::Stream)
    }

    /// The Run Watch form of ADR 0112: the Server pushes the response of `query` again.
    pub(super) const fn watch(
        operation: &'static QueryOperation,
        query: &'static QueryOperation,
    ) -> Self {
        Self::of(operation, OperationKind::Watch(query))
    }

    pub(super) const fn command_key(operation: &'static QueryOperation) -> Self {
        Self::of(operation, OperationKind::CommandKey)
    }

    const fn of(operation: &'static QueryOperation, kind: OperationKind) -> Self {
        Self {
            operation,
            kind,
            client: ClientOverride::None,
        }
    }

    pub(super) const fn client(self, client: ClientOverride) -> Self {
        Self { client, ..self }
    }
}

/// The one TypeScript client behavior of an operation that its method, path, and kind do not give.
#[derive(Clone, Copy)]
pub(super) enum ClientOverride {
    None,
    /// `getProtocolProfile`: the response type is not `<Operation>Response`.
    ResponseType(&'static str),
    /// `createProject`: the client exports no request digest function.
    NoDigest,
    /// `createEditorSession`: the request digest covers only these request fields.
    DigestFields(&'static [&'static str]),
    /// `getAgentRun`, `getStatistics`: the optional query parameters.
    OptionalQueryParameters(&'static [&'static str]),
    /// `activityStream`: header and query bindings that no path gives.
    Source {
        client: fn() -> String,
        declaration: &'static str,
    },
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum OperationKind {
    Query,
    Command,
    /// It settles the idempotency key of a command, with no Admission and no Receipt of its own.
    CommandKey,
    Stream,
    /// An event stream whose events are the responses of this query operation (ADR 0112).
    Watch(&'static QueryOperation),
}

impl OperationKind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Query => "query",
            Self::Command => "command",
            Self::CommandKey => "command_key",
            Self::Stream => "stream",
            Self::Watch(_) => "watch",
        }
    }
}

pub(super) struct GeneratedSchema {
    pub(super) schema_id: &'static str,
    pub(super) path: &'static str,
    pub(super) bytes: Vec<u8>,
}

/// One OpenAPI method block; the generator groups blocks that share a path under one path key.
pub(super) struct OpenApiMethod {
    pub(super) path: &'static str,
    pub(super) yaml: String,
}
