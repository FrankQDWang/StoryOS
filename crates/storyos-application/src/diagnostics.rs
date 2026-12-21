//! Values that a Diagnostic Projection may record (ADR 0047).

use std::error::Error;
use std::sync::OnceLock;

/// A safe identifier, a static category, a counter, or an elapsed time in microseconds.
///
/// The value never derives from author text, a prompt, a payload, or a secret.
pub trait DiagnosticField {
    type Value<'a>: tracing::Value
    where
        Self: 'a;

    fn diagnostic(&self) -> Self::Value<'_>;
}

impl DiagnosticField for &'static str {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        self
    }
}

/// The elapsed time of one operation in microseconds.
pub struct ElapsedMicros(pub std::time::Duration);

impl DiagnosticField for ElapsedMicros {
    type Value<'a> = u64;

    fn diagnostic(&self) -> Self::Value<'_> {
        u64::try_from(self.0.as_micros()).unwrap_or(u64::MAX)
    }
}

impl DiagnosticField for u16 {
    type Value<'a> = u16;

    fn diagnostic(&self) -> Self::Value<'_> {
        *self
    }
}

impl DiagnosticField for u64 {
    type Value<'a> = u64;

    fn diagnostic(&self) -> Self::Value<'_> {
        *self
    }
}

impl DiagnosticField for storyos_contracts::CommandKind {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        self.as_str()
    }
}

impl DiagnosticField for crate::ProjectId {
    type Value<'a> = &'a str;

    fn diagnostic(&self) -> Self::Value<'_> {
        &self.0
    }
}

impl DiagnosticField for i64 {
    type Value<'a> = i64;

    fn diagnostic(&self) -> Self::Value<'_> {
        *self
    }
}

/// An identifier that StoryOS assigned or validated, such as an export or a run ID.
pub struct DiagnosticId<'a>(pub &'a str);

impl DiagnosticField for DiagnosticId<'_> {
    type Value<'b>
        = &'b str
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        self.0
    }
}

impl DiagnosticField for Option<DiagnosticId<'_>> {
    type Value<'b>
        = Option<&'b str>
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        self.as_ref().map(|id| id.0)
    }
}

/// A failure can reach the Worker after the dispatch span closed, or with spans off.
/// Keep the innermost claim on the error path and preserve the store error for SQLSTATE.
#[derive(Debug)]
struct RunFailure {
    run_id: String,
    model_attempt_id: Option<String>,
    source: Box<dyn Error + Send + Sync>,
}

impl std::fmt::Display for RunFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AgentRun work failed")
    }
}

impl Error for RunFailure {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        Some(self.source.as_ref())
    }
}

/// The closest known Model Attempt of a Run. An Abort refusal updates the cancelled
/// Attempt, even when the route cannot dispatch an Abort (ADR 0057).
#[derive(Clone, Copy)]
pub(crate) enum RunReference<'a> {
    RunOnly,
    Dispatched(&'a crate::DispatchClaim),
    AbortTarget(&'a crate::model_gateway_ports::AbortTicket),
}

impl<'a> RunReference<'a> {
    pub(crate) fn refused(request: &'a crate::DestinationRequest) -> Self {
        match (request, request.attempt()) {
            (crate::DestinationRequest::Abort(abort), _) => Self::AbortTarget(&abort.ticket),
            (_, crate::RequestAttempt::Claimed(dispatch)) => Self::Dispatched(dispatch),
            (_, crate::RequestAttempt::New) => Self::RunOnly,
        }
    }
}

impl DiagnosticField for RunReference<'_> {
    type Value<'a>
        = Option<&'a str>
    where
        Self: 'a;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::RunOnly => None,
            Self::Dispatched(dispatch) => Some(&dispatch.model_attempt_id),
            Self::AbortTarget(ticket) => Some(ticket.model_attempt_id()),
        }
    }
}

impl crate::CompleteAgentRunError {
    pub(crate) fn at_claim(
        self,
        claim: &crate::ClaimedAgentRun,
        reference: RunReference<'_>,
    ) -> Self {
        let context = |source: Box<dyn Error + Send + Sync>| -> Box<dyn Error + Send + Sync> {
            if source.is::<RunFailure>() {
                return source;
            }
            Box::new(RunFailure {
                run_id: claim.run_id.clone(),
                model_attempt_id: reference.diagnostic().map(str::to_owned),
                source,
            })
        };
        match self {
            Self::StaleFence => Self::StaleFence,
            Self::Contended(source) => Self::Contended(context(source)),
            Self::Unavailable(source) => Self::Unavailable(context(source)),
        }
    }
}

/// Only a failure of a claimed Run can give the Worker these identifiers.
pub fn failed_run_ids<'a>(
    error: &'a (dyn Error + 'static),
) -> (Option<DiagnosticId<'a>>, Option<DiagnosticId<'a>>) {
    match error
        .source()
        .and_then(|source| source.downcast_ref::<RunFailure>())
    {
        Some(failure) => (
            Some(DiagnosticId(&failure.run_id)),
            failure.model_attempt_id.as_deref().map(DiagnosticId),
        ),
        None => (None, None),
    }
}

/// A validated correlation ID that can also be the idempotency key.
pub struct CommandCorrelation<'a> {
    pub id: &'a str,
    pub idempotency_key: &'a str,
}

impl<'a> From<&'a crate::ProjectCommandEnvelope> for CommandCorrelation<'a> {
    fn from(envelope: &'a crate::ProjectCommandEnvelope) -> Self {
        Self {
            id: &envelope.correlation_id,
            idempotency_key: &envelope.challenge_binding.idempotency_key,
        }
    }
}

impl DiagnosticField for CommandCorrelation<'_> {
    type Value<'b>
        = Option<&'b str>
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        // The key is a canonical UUID. Omit other UUID forms because they can encode the same key.
        (self.id.len() == self.idempotency_key.len()
            && !self.id.eq_ignore_ascii_case(self.idempotency_key))
        .then_some(self.id)
    }
}

static SQL_STATE: OnceLock<SqlStateLookup> = OnceLock::new();

/// Returns the SQLSTATE code of one error, without the error itself or its source.
pub type SqlStateLookup = fn(&(dyn Error + 'static)) -> Option<String>;

/// Sets the SQLSTATE lookup of the persistence adapter. A composition root calls it once.
pub fn register_sql_state(lookup: SqlStateLookup) {
    let _ = SQL_STATE.set(lookup);
}

/// The SQLSTATE code of the first error in a source chain that has one.
pub struct SqlState<'a>(pub &'a (dyn Error + 'static));

impl DiagnosticField for SqlState<'_> {
    type Value<'b>
        = Option<String>
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        let lookup = SQL_STATE.get()?;
        let mut error = Some(self.0);
        while let Some(current) = error {
            if let Some(code) = lookup(current) {
                return Some(code);
            }
            error = current.source();
        }
        None
    }
}

impl DiagnosticField for crate::ProjectReadError {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        "unavailable"
    }
}

impl DiagnosticField for crate::CompleteReadableExportError {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::StaleFence => "stale_fence",
            Self::Unavailable(_) => "unavailable",
        }
    }
}

impl DiagnosticField for crate::CompleteArchiveExportError {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::StaleFence => "stale_fence",
            Self::Unavailable(_) => "unavailable",
        }
    }
}

impl DiagnosticField for crate::CompleteAgentRunError {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::StaleFence => "stale_fence",
            Self::Contended(_) => "contended",
            Self::Unavailable(_) => "unavailable",
        }
    }
}

impl DiagnosticField for crate::CompleteReadableExport {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::SettledReady => "settled_ready",
            Self::SettledFailed => "settled_failed",
            Self::AlreadySettled => "already_settled",
        }
    }
}

impl DiagnosticField for crate::CompleteArchiveExport {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::SettledReady => "settled_ready",
            Self::SettledFailed => "settled_failed",
            Self::AlreadySettled => "already_settled",
        }
    }
}

impl DiagnosticField for crate::CompleteAgentRun {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::Settled => "settled",
            Self::AlreadySettled => "already_settled",
            Self::DeferredForCommand => "deferred_for_command",
            Self::DeferredForAuthorRun => "deferred_for_author_run",
        }
    }
}

impl DiagnosticField for crate::ProjectCommandError {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::BindingConflict => "binding_conflict",
            Self::HistoricalAcknowledgementUnavailable => "historical_acknowledgement_unavailable",
            Self::InvalidChallenge => "invalid_challenge",
            Self::MissingProject => "missing_project",
            Self::Unavailable(_) => "unavailable",
        }
    }
}

#[cfg(test)]
#[path = "diagnostics_tests.rs"]
mod tests;
