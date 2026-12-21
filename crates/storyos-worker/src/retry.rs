use std::future::Future;
use std::time::Instant;

use storyos_application::{DiagnosticField, ElapsedMicros, SqlState};

use super::{ATTEMPTS, SERIALIZATION_FAILURE};

/// The failed completions that the Worker runs again, for at most `ATTEMPTS` attempts.
#[derive(Clone, Copy)]
pub(super) enum Retry {
    /// The loop runs each failed completion again.
    EachFailure,
    /// `run_once` runs only a serialization failure again, so that it settles a contended claim as
    /// the loop does.
    SerializationFailure,
}

/// Runs the completion until it succeeds, the fence is stale, or the policy stops the attempts.
/// Records the attempt and the outcome on the current claim span.
pub(super) async fn retry<T, E, F>(
    policy: Retry,
    mut complete: impl FnMut() -> F,
    stale: impl Fn(&E) -> bool,
) -> Result<T, E>
where
    T: DiagnosticField,
    E: DiagnosticField + std::error::Error + 'static,
    F: Future<Output = Result<T, E>>,
{
    let started = Instant::now();
    let mut attempt = 1;
    loop {
        tracing::Span::current().record("attempt", attempt.diagnostic());
        let attempt_start = Instant::now();
        let result = complete().await;
        match &result {
            Ok(completed) => {
                tracing::Span::current().record("outcome", completed.diagnostic());
            }
            Err(error) => {
                if !stale(error) {
                    let (run, dispatch) = storyos_application::failed_run_ids(error);
                    tracing::warn!(
                        run_id = run.diagnostic(),
                        model_attempt_id = dispatch.diagnostic(),
                        attempt = attempt.diagnostic(),
                        elapsed_us = ElapsedMicros(attempt_start.elapsed()).diagnostic(),
                        reason = error.diagnostic(),
                        sql_state = SqlState(error).diagnostic(),
                        "Worker attempt failed"
                    );
                    let retry = matches!(policy, Retry::EachFailure)
                        || SqlState(error).diagnostic().as_deref() == Some(SERIALIZATION_FAILURE);
                    if attempt < ATTEMPTS && retry {
                        attempt += 1;
                        continue;
                    }
                }
                tracing::Span::current().record("outcome", error.diagnostic());
            }
        }
        tracing::Span::current()
            .record("elapsed_us", ElapsedMicros(started.elapsed()).diagnostic());
        return result;
    }
}
