use axum::extract::{MatchedPath, Request};
use axum::http::Method;
use axum::middleware::Next;
use axum::response::Response;
use storyos_application::{DiagnosticField, DiagnosticId};

/// Records one span for each request with its route template and status, never its path or body.
#[tracing::instrument(skip_all, fields(
    method = HttpMethod(request.method()).diagnostic(),
    route = RouteTemplate(request.extensions().get::<MatchedPath>()).diagnostic(),
    status = tracing::field::Empty,
    elapsed_us = tracing::field::Empty,
    correlation_id = tracing::field::Empty,
    project_id = tracing::field::Empty,
    run_id = tracing::field::Empty,
    model_attempt_id = tracing::field::Empty,
    lookup = tracing::field::Empty,
))]
pub(crate) async fn request_span(request: Request, next: Next) -> Response {
    let started = std::time::Instant::now();
    let response = next.run(request).await;
    tracing::Span::current().record("elapsed_us", started.diagnostic());
    tracing::Span::current().record("status", response.status().as_u16().diagnostic());
    response
}

/// Only the read result can establish a Run and its Model Attempt in the requested Project.
pub(super) fn record_read(
    result: &Result<storyos_contracts::GetAgentRunResponse, super::ApiError>,
) {
    let span = tracing::Span::current();
    match result {
        Ok(answer) => {
            span.record(
                "correlation_id",
                DiagnosticId(&answer.correlation_id).diagnostic(),
            );
            span.record(
                "project_id",
                DiagnosticId(&answer.project_scope.project_id).diagnostic(),
            );
            span.record("run_id", DiagnosticId(&answer.run_id).diagnostic());
            if let storyos_contracts::OptionalModelAttemptInspect::Present {
                model_attempt_id,
                ..
            } = &answer.model_attempt
            {
                span.record(
                    "model_attempt_id",
                    DiagnosticId(model_attempt_id).diagnostic(),
                );
            }
        }
        Err(error) if error.0 == axum::http::StatusCode::NOT_FOUND => {
            span.record("lookup", "not_found");
        }
        Err(error) if error.0.is_server_error() => {
            span.record("lookup", "failed");
        }
        Err(_) => {}
    }
}

struct HttpMethod<'a>(&'a Method);

impl DiagnosticField for HttpMethod<'_> {
    type Value<'b>
        = &'static str
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        match *self.0 {
            Method::GET => "GET",
            Method::HEAD => "HEAD",
            Method::POST => "POST",
            Method::PUT => "PUT",
            Method::PATCH => "PATCH",
            Method::DELETE => "DELETE",
            Method::OPTIONS => "OPTIONS",
            _ => "other",
        }
    }
}

/// The template of a matched route, which the router defines, or `unmatched`.
struct RouteTemplate<'a>(Option<&'a MatchedPath>);

impl DiagnosticField for RouteTemplate<'_> {
    type Value<'b>
        = &'b str
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        self.0.map_or("unmatched", MatchedPath::as_str)
    }
}
