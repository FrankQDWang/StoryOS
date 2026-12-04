//! The Run Watch: the Run read in a response that stays open (ADR 0112 section 5).

use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::HeaderValue;
use storyos_application::{DiagnosticField, DiagnosticId};
use tokio::sync::mpsc;

use super::create_agent_run::read_agent_run;
use super::*;

/// The time after the last event of a watch at which the Server reads the Run again.
const QUIET_WATCH: Duration = Duration::from_secs(15);

pub(super) async fn watch_agent_run(
    State(state): State<Arc<ServerState>>,
    Path((project_id, run_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let mut source = KeptRequest {
        state,
        headers,
        project_id,
        run_id,
    };
    let first = source.read().await.map_err(ApiError::with_no_store)?;
    let (sender, receiver) = mpsc::channel(1);
    tokio::spawn(async move {
        let (project_id, run_id) = (source.project_id.clone(), source.run_id.clone());
        let end = watch(source, first, sender).await;
        record_end(&project_id, &run_id, &end);
    });
    let mut response = Body::from_stream(Events(receiver)).into_response();
    let response_headers = response.headers_mut();
    response_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// The admission and the read of the Run before one event of a watch.
pub(super) trait RunRead {
    fn read(
        &mut self,
    ) -> impl std::future::Future<Output = Result<contracts::GetAgentRunResponse, ApiError>> + Send;
}

/// The request that opened the watch, which the Server admits again before each event.
struct KeptRequest {
    state: Arc<ServerState>,
    headers: HeaderMap,
    project_id: String,
    run_id: String,
}

impl RunRead for KeptRequest {
    async fn read(&mut self) -> Result<contracts::GetAgentRunResponse, ApiError> {
        read_agent_run(
            &self.state,
            &self.headers,
            &self.project_id,
            &self.run_id,
            None,
        )
        .await
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum WatchOutcome {
    Settled,
    AdmissionRefused,
    ClientClosed,
}

impl DiagnosticField for WatchOutcome {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::Settled => "settled",
            Self::AdmissionRefused => "admission_refused",
            Self::ClientClosed => "client_closed",
        }
    }
}

/// The facts of the diagnostic line at the end of one watch.
#[derive(Debug, Eq, PartialEq)]
pub(super) struct WatchEnd {
    pub(super) outcome: WatchOutcome,
    pub(super) events: u64,
    pub(super) last_sent_at: Option<SendTime>,
}

/// Sends `first` and each later answer until the Run works no more, a read refuses, or the client
/// closes the response.
pub(super) async fn watch(
    mut source: impl RunRead,
    first: contracts::GetAgentRunResponse,
    sender: mpsc::Sender<Bytes>,
) -> WatchEnd {
    let mut answer = first;
    let mut end = WatchEnd {
        outcome: WatchOutcome::ClientClosed,
        events: 0,
        last_sent_at: None,
    };
    loop {
        let sent_at = SendTime::now();
        if sender.send(event(&sent_at, &answer)).await.is_err() {
            return end;
        }
        end.events += 1;
        end.last_sent_at = Some(sent_at);
        if works_no_more(&answer) {
            end.outcome = WatchOutcome::Settled;
            return end;
        }
        tokio::select! {
            () = tokio::time::sleep(QUIET_WATCH) => {}
            () = sender.closed() => return end,
        }
        match source.read().await {
            Ok(next) => answer = next,
            Err(_) => {
                end.outcome = WatchOutcome::AdmissionRefused;
                return end;
            }
        }
    }
}

/// One event: a comment line with the send time, then the Run read answer as one data line.
fn event(sent_at: &SendTime, answer: &contracts::GetAgentRunResponse) -> Bytes {
    let data = serde_json::to_string(answer).expect("the Run read answer serializes");
    Bytes::from(format!(": {}\ndata: {data}\n\n", sent_at.0))
}

/// The rule of the page (`settledRun`) for a Run that changes no more by itself.
pub(super) fn works_no_more(run: &contracts::GetAgentRunResponse) -> bool {
    let no_decision = matches!(run.decision, contracts::OptionalDecisionInspect::Absent);
    match run.status {
        contracts::AgentRunStatus::Completed
        | contracts::AgentRunStatus::Refused
        | contracts::AgentRunStatus::Cancelled => true,
        contracts::AgentRunStatus::Waiting => no_decision,
        contracts::AgentRunStatus::Paused => {
            no_decision
                && matches!(
                    run.unknown_create_successor,
                    contracts::OptionalUnknownCreateSuccessorInspect::Present { .. }
                )
        }
        contracts::AgentRunStatus::Queued | contracts::AgentRunStatus::Claimed => false,
    }
}

fn record_end(project_id: &str, run_id: &str, end: &WatchEnd) {
    tracing::info!(
        project_id = DiagnosticId(project_id).diagnostic(),
        run_id = DiagnosticId(run_id).diagnostic(),
        events = end.events.diagnostic(),
        last_sent_at = LastSentAt(end.last_sent_at.as_ref()).diagnostic(),
        outcome = end.outcome.diagnostic(),
        "run watch ended"
    );
}

/// A send time of the Server in UTC with milliseconds, `YYYY-MM-DDTHH:MM:SS.mmmZ`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct SendTime(pub(super) String);

impl SendTime {
    fn now() -> Self {
        Self::at(SystemTime::now())
    }

    pub(super) fn at(time: SystemTime) -> Self {
        let since_epoch = time.duration_since(UNIX_EPOCH).unwrap_or_default();
        let seconds = since_epoch.as_secs();
        let (days, second_of_day) = (seconds / 86_400, seconds % 86_400);
        // The civil date of a day count (Howard Hinnant, "chrono-Compatible Low-Level Date Algorithms").
        let shifted = days + 719_468;
        let era = shifted / 146_097;
        let day_of_era = shifted % 146_097;
        let year_of_era =
            (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
        let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
        let month_index = (5 * day_of_year + 2) / 153;
        let day = day_of_year - (153 * month_index + 2) / 5 + 1;
        let month = if month_index < 10 {
            month_index + 3
        } else {
            month_index - 9
        };
        let year = year_of_era + era * 400 + u64::from(month <= 2);
        Self(format!(
            "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
            second_of_day / 3_600,
            second_of_day / 60 % 60,
            second_of_day % 60,
            since_epoch.subsec_millis()
        ))
    }
}

/// The send time of the last event, or `none` when the client closed before the first event.
struct LastSentAt<'a>(Option<&'a SendTime>);

impl DiagnosticField for LastSentAt<'_> {
    type Value<'b>
        = &'b str
    where
        Self: 'b;

    fn diagnostic(&self) -> Self::Value<'_> {
        self.0.map_or("none", |time| time.0.as_str())
    }
}

/// The body of the response: the events that the watch task writes into the channel.
struct Events(mpsc::Receiver<Bytes>);

impl futures_core::Stream for Events {
    type Item = Result<Bytes, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.poll_recv(context).map(|event| event.map(Ok))
    }
}

#[cfg(test)]
#[path = "run_watch_tests.rs"]
mod tests;
