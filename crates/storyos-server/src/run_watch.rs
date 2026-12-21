//! The Run Watch: the Run read in a response that stays open (ADR 0112).

use std::convert::Infallible;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::HeaderValue;
use sha2::{Digest as _, Sha256};
use storyos_application::{DiagnosticField, DiagnosticId};

use tokio::sync::{Notify, mpsc};
use tokio::time::Instant;

use super::create_agent_run::{admit_agent_run_read, read_agent_run};
use super::subrun::read_subrun;
use super::*;

/// The time after the last event of a watch at which the Server reads the Run again.
pub(super) const QUIET_WATCH: Duration = Duration::from_secs(15);

pub(super) async fn watch_agent_run(
    State(state): State<Arc<ServerState>>,
    Path((project_id, run_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let watches = Arc::clone(&state.run_watches);
    let source = KeptRequest {
        state,
        headers,
        project_id: project_id.clone(),
        run_id: run_id.clone(),
    };
    let watch = Watch::open(source, &watches, diagnostic(project_id, run_id)).await?;
    let mut response = Body::from_stream(Events::new(watch)).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    Ok(response)
}

/// Each response of the watch route, also a refusal of the router or of an extractor, has
/// `Cache-Control: no-store`. A 405 gives the one method of the route.
pub(super) async fn no_store(mut response: Response) -> Response {
    if response.status() == StatusCode::METHOD_NOT_ALLOWED {
        let allow = HeaderValue::from_static("GET");
        response.headers_mut().insert(header::ALLOW, allow);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// The open watches of the Server, each with its signal. A watch is in this set from before its
/// first read until it ends.
#[derive(Default)]
pub struct RunWatches {
    open: Mutex<HashMap<u64, Arc<Notify>>>,
    next_id: AtomicU64,
}

impl RunWatches {
    pub(super) fn register(watches: &Arc<Self>) -> WatchRegistration {
        let id = watches.next_id.fetch_add(1, Ordering::Relaxed);
        let signal = Arc::new(Notify::new());
        watches
            .open
            .lock()
            .expect("run watches")
            .insert(id, Arc::clone(&signal));
        WatchRegistration {
            watches: Arc::clone(watches),
            id,
            signal,
        }
    }

    /// Tells each open watch to examine its Run. A watch keeps one signal at most, so the signals
    /// during an examination give one more examination after it.
    fn signal_each(&self) {
        if let Ok(open) = self.open.lock() {
            open.values().for_each(|signal| signal.notify_one());
        }
    }
}

/// Gives each signal of the listener connection on `storyos_run` (a Wake Notification or a
/// completed `LISTEN`) to each open watch, until the listener ends. A watch does not need the
/// signals: with none, it reads its Run 15 seconds after its last event.
pub async fn signal_run_watches<W>(watches: Arc<RunWatches>, mut signals: mpsc::Receiver<W>) {
    while signals.recv().await.is_some() {
        watches.signal_each();
    }
}

/// The place of one watch in `RunWatches`, with its signal. A drop releases it.
pub(super) struct WatchRegistration {
    watches: Arc<RunWatches>,
    id: u64,
    signal: Arc<Notify>,
}

#[cfg(unix)]
impl WatchRegistration {
    pub(super) async fn notified(&self) {
        self.signal.notified().await;
    }
}

impl Drop for WatchRegistration {
    fn drop(&mut self) {
        if let Ok(mut open) = self.watches.open.lock() {
            open.remove(&self.id);
        }
    }
}

/// The admission and the reads of the Run and of its Subruns before one event of a watch.
pub(super) trait RunRead {
    /// The admission of the kept request. It sends no statement to the database.
    fn admit(&mut self) -> Result<(), ApiError>;

    fn read(
        &mut self,
    ) -> impl Future<Output = Result<contracts::GetAgentRunResponse, ApiError>> + Send;

    fn read_subrun(
        &mut self,
        subrun_id: &str,
    ) -> impl Future<Output = Result<contracts::GetSubrunResponse, ApiError>> + Send;
}

/// The request that opened the watch, which the Server admits again before each event.
struct KeptRequest {
    state: Arc<ServerState>,
    headers: HeaderMap,
    project_id: String,
    run_id: String,
}

impl RunRead for KeptRequest {
    fn admit(&mut self) -> Result<(), ApiError> {
        admit_agent_run_read(&self.state, &self.headers, &self.project_id).map(drop)
    }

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

    async fn read_subrun(
        &mut self,
        subrun_id: &str,
    ) -> Result<contracts::GetSubrunResponse, ApiError> {
        read_subrun(&self.state, &self.headers, &self.project_id, subrun_id).await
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
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct WatchEnd {
    pub(super) outcome: WatchOutcome,
    pub(super) events: u64,
    pub(super) last_sent_at: Option<SendTime>,
}

/// The record of the end of a watch.
pub(super) type EndRecord = Box<dyn FnOnce(&WatchEnd) + Send>;

/// The record of the Server: the diagnostic line of the end of the watch of this Run.
pub(super) fn diagnostic(project_id: String, run_id: String) -> EndRecord {
    Box::new(move |end| record_end(&project_id, &run_id, end))
}

/// The digest of the answers of one read, without each correlation ID (parent decision D5).
type Mark = [u8; 32];

/// The answer of one read and its mark.
type MarkedRead = (contracts::GetAgentRunResponse, Mark);

/// One open watch. The response body asks for each event after it took the earlier event, and the
/// Server admits the request again at that time. The first event sends the read of the open, and
/// each later event reads the Run at that time. Thus the admission, the send time, and the count
/// follow the response body. The quiet time runs from the last event that the body took.
/// The drop of the watch releases its registration and records its end one time.
pub(super) struct Watch<S: RunRead> {
    source: S,
    /// The read of the open, until the first event sends it (ADR 0113).
    opened: Option<Box<MarkedRead>>,
    /// The time of the quiet read. Each event sets it again.
    next_read_at: Instant,
    /// The mark of the last event.
    mark: Option<Mark>,
    end: WatchEnd,
    record: Option<EndRecord>,
    registration: WatchRegistration,
}

impl<S: RunRead> Watch<S> {
    /// Admits the request, registers the watch in `watches`, and then reads the Run one time
    /// (ADR 0113). The first event sends the answer of this read. A refusal releases the
    /// registration and records no end, because no watch opened.
    pub(super) async fn open(
        mut source: S,
        watches: &Arc<RunWatches>,
        record: EndRecord,
    ) -> Result<Self, ApiError> {
        source.admit()?;
        let registration = RunWatches::register(watches);
        let opened = marked_read(&mut source).await?;
        Ok(Self {
            source,
            opened: Some(Box::new(opened)),
            next_read_at: Instant::now() + QUIET_WATCH,
            mark: None,
            end: WatchEnd {
                outcome: WatchOutcome::ClientClosed,
                events: 0,
                last_sent_at: None,
            },
            record: Some(record),
            registration,
        })
    }

    /// The next event, or `None` when the Run worked no more at the last event or an admission or
    /// a read refused. The first event sends the read of the open after the admission.
    async fn next(mut self) -> Option<(Bytes, Self)> {
        if self.end.outcome == WatchOutcome::Settled {
            return None;
        }
        let read = match self.opened.take() {
            Some(opened) => self.source.admit().map(|()| *opened),
            None => self.examine().await,
        };
        let Ok((answer, mark)) = read else {
            self.end.outcome = WatchOutcome::AdmissionRefused;
            return None;
        };
        self.mark = Some(mark);
        let sent_at = SendTime::at(SystemTime::now());
        let event = event(&sent_at, &answer);
        self.next_read_at = Instant::now() + QUIET_WATCH;
        self.end.events += 1;
        self.end.last_sent_at = Some(sent_at);
        if works_no_more(&answer) {
            self.end.outcome = WatchOutcome::Settled;
        }
        Some((event, self))
    }

    /// The read of the event after the first: at the end of the quiet time, and at each signal. An
    /// examination at a signal gives the event only when the mark changed, and it does not move
    /// the end of the quiet time. The end of the quiet time stops an examination that works.
    async fn examine(&mut self) -> Result<MarkedRead, ApiError> {
        let at = self.next_read_at;
        loop {
            tokio::select! {
                biased;
                () = tokio::time::sleep_until(at) => return marked_read(&mut self.source).await,
                () = self.registration.signal.notified() => {}
            }
            // The end of the quiet time stops an examination that works then, so that the quiet
            // read starts at its time.
            let examined = tokio::select! {
                biased;
                () = tokio::time::sleep_until(at) => None,
                read = marked_read(&mut self.source) => Some(read),
            };
            match examined {
                Some(Ok(read)) if self.mark == Some(read.1) => {}
                Some(read) => return read,
                None => return marked_read(&mut self.source).await,
            }
        }
    }
}

/// The Run answer with the admission, and the mark of that answer and of the Subrun answer of each
/// Subrun that it shows as `working`.
async fn marked_read<S: RunRead>(source: &mut S) -> Result<MarkedRead, ApiError> {
    let mut answer = source.read().await?;
    let working: Vec<String> = (answer.timeline.iter().flatten())
        .filter_map(|item| match item {
            contracts::RunTimelineItemInspect::Subrun { subrun }
                if matches!(subrun.state, contracts::SubrunStateInspect::Working) =>
            {
                Some(subrun.subrun_id.clone())
            }
            _ => None,
        })
        .collect();
    let mut digest = Sha256::new();
    for subrun_id in working {
        let mut subrun = source.read_subrun(&subrun_id).await?;
        subrun.correlation_id.clear();
        digest.update(serde_json::to_vec(&subrun).expect("the Subrun answer serializes"));
    }
    let correlation_id = std::mem::take(&mut answer.correlation_id);
    digest.update(serde_json::to_vec(&answer).expect("the Run read answer serializes"));
    answer.correlation_id = correlation_id;
    Ok((answer, digest.finalize().into()))
}

impl<S: RunRead> Drop for Watch<S> {
    fn drop(&mut self) {
        if let Some(record) = self.record.take() {
            record(&self.end);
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

type NextEvent<S> = Pin<Box<dyn Future<Output = Option<(Bytes, Watch<S>)>> + Send>>;

/// The body of the response. Each poll for the next event continues the watch, and a drop of the
/// body (the client closed the response) drops the watch with its read.
pub(super) struct Events<S: RunRead>(Option<NextEvent<S>>);

impl<S: RunRead + Send + 'static> Events<S> {
    pub(super) fn new(watch: Watch<S>) -> Self {
        Self(Some(Box::pin(watch.next())))
    }
}

impl<S: RunRead + Send + 'static> futures_core::Stream for Events<S> {
    type Item = Result<Bytes, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let Some(next) = self.0.as_mut() else {
            return Poll::Ready(None);
        };
        match next.as_mut().poll(context) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(None) => {
                self.0 = None;
                Poll::Ready(None)
            }
            Poll::Ready(Some((event, watch))) => {
                self.0 = Some(Box::pin(watch.next()));
                Poll::Ready(Some(Ok(event)))
            }
        }
    }
}

#[cfg(test)]
#[path = "run_watch_tests.rs"]
mod tests;
