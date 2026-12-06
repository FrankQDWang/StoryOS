//! The listener connection of a process (ADR 0112 section 3): one connection outside the
//! connection pool that listens for Wake Notifications and gives a signal to the user of each
//! channel. No command or query uses it, and it opens no transaction.

use std::future::Future;
use std::pin::Pin;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use storyos_application::DiagnosticField;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::PostgresProjectReader;
use crate::connection_pool::{Arrival, ListenerDriver};
use crate::statement_cache::Client;

/// The channel of the Wake Notifications for the Worker.
pub const WORK_CHANNEL: &str = "storyos_work";
/// The channel of the Wake Notifications for the Run Watch of the Server.
pub const RUN_CHANNEL: &str = "storyos_run";

/// A channel of the Wake Notifications (ADR 0112 section 2).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WakeChannel {
    /// `storyos_work`: work for the Worker can be there.
    Work,
    /// `storyos_run`: the Run read of a Run that works can give a new answer.
    Run,
}

impl WakeChannel {
    fn name(self) -> &'static str {
        match self {
            Self::Work => WORK_CHANNEL,
            Self::Run => RUN_CHANNEL,
        }
    }
}

impl DiagnosticField for WakeChannel {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        self.name()
    }
}

/// The wait before a new connection after a loss.
const RETRY_WAIT: Duration = Duration::from_secs(1);
/// The time between two liveness statements.
const LIVENESS_INTERVAL: Duration = Duration::from_secs(30);
/// The time limit of the connect, of each `LISTEN`, of one liveness statement, and of one read of
/// the queue use by the listen command.
const TIME_LIMIT: Duration = Duration::from_secs(10);
/// The use of the notification queue above which the listener records an event.
const QUEUE_USE_LIMIT: f64 = 0.1;

/// A signal of the listener connection to the user of one channel, with the time at which the
/// connection received the Wake Notification or the answer of `LISTEN`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WakeSignal {
    /// A Wake Notification on `channel` arrived.
    Notification {
        channel: WakeChannel,
        at: SystemTime,
    },
    /// A `LISTEN` completed, at the start or after a loss. The user reads the rows again.
    ListenCompleted { at: SystemTime },
}

/// How a channel gives its signals to its user.
enum Signals {
    Coalesced(mpsc::Sender<WakeSignal>),
    Each(mpsc::UnboundedSender<WakeSignal>),
}

/// One channel of a listener connection and the signals to its user.
pub struct ListenerChannel {
    channel: WakeChannel,
    signals: Signals,
}

impl ListenerChannel {
    /// One slot: the signals coalesce, and a user that was not waiting sees one signal at its next
    /// wait. For the Worker.
    pub fn coalesced(channel: WakeChannel) -> (Self, mpsc::Receiver<WakeSignal>) {
        let (signals, receiver) = mpsc::channel(/*buffer*/ 1);
        let signals = Signals::Coalesced(signals);
        (Self { channel, signals }, receiver)
    }

    /// Each signal in order. For the listen command.
    pub fn each(channel: WakeChannel) -> (Self, mpsc::UnboundedReceiver<WakeSignal>) {
        let (signals, receiver) = mpsc::unbounded_channel();
        let signals = Signals::Each(signals);
        (Self { channel, signals }, receiver)
    }

    fn give(&self, signal: WakeSignal) {
        match &self.signals {
            Signals::Coalesced(signals) => {
                let _coalesced = signals.try_send(signal);
            }
            Signals::Each(signals) => {
                let _user_ended = signals.send(signal);
            }
        }
    }
}

/// Whether the listener connection sends the liveness statement each 30 seconds.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Liveness {
    Statements,
    NoStatement,
}

/// Why a listener connection is lost. A static category for the diagnostic event. A connect or a
/// `LISTEN` with no answer in 10 seconds is a failure of that step.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Loss {
    ConnectFailed,
    ListenFailed,
    ConnectionClosed,
    LivenessFailed,
    LivenessTimeout,
}

impl DiagnosticField for Loss {
    type Value<'a> = &'static str;

    fn diagnostic(&self) -> Self::Value<'_> {
        match self {
            Self::ConnectFailed => "connect_failed",
            Self::ListenFailed => "listen_failed",
            Self::ConnectionClosed => "connection_closed",
            Self::LivenessFailed => "liveness_failed",
            Self::LivenessTimeout => "liveness_timeout",
        }
    }
}

/// An event of the listener connection for its diagnostic line (ADR 0047).
#[derive(Clone, Copy, Debug, PartialEq)]
enum ListenerEvent {
    Listens(WakeChannel),
    Lost(Loss),
    QueueUseHigh(f64),
}

/// Writes the diagnostic line of `event`. The event has no parent span, also when the caller
/// polls the listener inside a span.
fn record(event: ListenerEvent) {
    match event {
        ListenerEvent::Listens(channel) => {
            tracing::info!(parent: None, channel = channel.diagnostic(), "listener connection listens");
        }
        ListenerEvent::Lost(loss) => {
            tracing::warn!(parent: None, reason = loss.diagnostic(), "listener connection lost");
        }
        ListenerEvent::QueueUseHigh(usage) => {
            let permille = (usage * 1000.0).round() as u64;
            tracing::warn!(
                parent: None,
                queue_usage_permille = permille.diagnostic(),
                "notification queue use is high"
            );
        }
    }
}

/// Starts the listener connection of `channels` in its own task, with the connection rule of the
/// connection pool. After a loss it opens a new connection each second. The drop of the handle
/// leaves the task; its abort ends the signals. The task runs in no span of the caller, so its
/// events have no span.
pub fn start_listener_connection(
    database_url: String,
    channels: Vec<ListenerChannel>,
    liveness: Liveness,
) -> JoinHandle<()> {
    spawn_listener(database_open(database_url), channels, liveness)
}

/// Starts the listener connection of the Worker on `storyos_work`, with the liveness statement.
/// The Worker binary and the in-process Worker of the Server give the returned signals to
/// `storyos_worker::run`. When the Worker ends and drops the signals, the listener ends.
pub fn start_work_listener(database_url: &str) -> mpsc::Receiver<WakeSignal> {
    let (_stops_with_the_worker, wake) = work_listener(database_open(database_url.to_owned()));
    wake
}

/// The listener of the Worker through `open`: one coalesced channel `storyos_work`, with the
/// liveness statement. A second task aborts the listener when the user drops the receiver.
fn work_listener<F>(
    open: impl Fn(mpsc::UnboundedSender<Arrival>) -> F + Send + Sync + 'static,
) -> (JoinHandle<()>, mpsc::Receiver<WakeSignal>)
where
    F: Future<Output = Opened> + Send + 'static,
{
    let (signals, wake) = mpsc::channel(/*buffer*/ 1);
    let user = signals.clone();
    let channel = ListenerChannel {
        channel: WakeChannel::Work,
        signals: Signals::Coalesced(signals),
    };
    let listener = spawn_listener(open, vec![channel], Liveness::Statements).abort_handle();
    let stop = tokio::spawn(async move {
        user.closed().await;
        listener.abort();
    });
    (stop, wake)
}

/// The connect of a listener connection to `database_url`.
fn database_open(
    database_url: String,
) -> impl Fn(mpsc::UnboundedSender<Arrival>) -> OpenedFuture + Send + Sync + 'static {
    move |arrivals| {
        let database_url = database_url.clone();
        Box::pin(async move { crate::connection_pool::listener(&database_url, arrivals).await })
    }
}

fn spawn_listener<F>(
    open: impl Fn(mpsc::UnboundedSender<Arrival>) -> F + Send + Sync + 'static,
    channels: Vec<ListenerChannel>,
    liveness: Liveness,
) -> JoinHandle<()>
where
    F: Future<Output = Opened> + Send + 'static,
{
    tokio::spawn(keep(open, channels, liveness, record))
}

/// The result of an attempt to open the listener connection.
type Opened = Result<(Client, ListenerDriver), tokio_postgres::Error>;
pub(crate) type OpenedFuture = Pin<Box<dyn Future<Output = Opened> + Send>>;

/// Keeps the listener connection that `open` opens: after each loss, it waits and opens a new one.
/// The drop of the future drops `channels`, and thus ends the signals to their users.
async fn keep<F: Future<Output = Opened>>(
    open: impl Fn(mpsc::UnboundedSender<Arrival>) -> F,
    channels: Vec<ListenerChannel>,
    liveness: Liveness,
    mut event: impl FnMut(ListenerEvent),
) {
    loop {
        let loss = session(&open, &channels, liveness, &mut event).await;
        event(ListenerEvent::Lost(loss));
        tokio::time::sleep(RETRY_WAIT).await;
    }
}

/// The answer of a liveness statement.
type LivenessAnswer<'a> = Pin<Box<dyn Future<Output = Result<f64, Loss>> + Send + 'a>>;

/// One database session of the listener connection, until its loss. The return drops the
/// connection and stops its driver.
async fn session<F: Future<Output = Opened>>(
    open: &impl Fn(mpsc::UnboundedSender<Arrival>) -> F,
    channels: &[ListenerChannel],
    liveness: Liveness,
    event: &mut impl FnMut(ListenerEvent),
) -> Loss {
    let (arrivals, receiver) = mpsc::unbounded_channel();
    // Declared before the driver, so that the driver stops before the drop of `arrived`.
    let mut arrived = Arrived { receiver, channels };
    let opened = tokio::time::timeout(TIME_LIMIT, open(arrivals));
    let Ok(Ok((client, _driver))) = opened.await else {
        return Loss::ConnectFailed;
    };
    for channel in channels {
        let listen = match channel.channel {
            WakeChannel::Work => client.batch_execute("LISTEN storyos_work"),
            WakeChannel::Run => client.batch_execute("LISTEN storyos_run"),
        };
        let listened = tokio::time::timeout(TIME_LIMIT, listen).await;
        // A Wake Notification that arrived before the answer of `LISTEN` gives its signal first,
        // so that the signals keep the order of their times.
        arrived.give_all();
        match listened {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return statement_loss(&error, Loss::ListenFailed),
            Err(_) => return Loss::ListenFailed,
        }
        event(ListenerEvent::Listens(channel.channel));
        channel.give(WakeSignal::ListenCompleted {
            at: SystemTime::now(),
        });
    }
    let mut ticks = match liveness {
        Liveness::Statements => {
            let first = tokio::time::Instant::now() + LIVENESS_INTERVAL;
            let mut ticks = tokio::time::interval_at(first, LIVENESS_INTERVAL);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            Some(ticks)
        }
        Liveness::NoStatement => None,
    };
    let mut statement: Option<LivenessAnswer<'_>> = None;
    loop {
        // The answer comes first: a loss then leaves each arrival in `arrived`, and its drop gives
        // their signals. A due statement comes before the arrivals, so that they cannot delay it.
        tokio::select! {
            biased;
            answer = async { statement.as_mut()?.await.into() }, if statement.is_some() => {
                statement = None;
                match answer {
                    Some(Ok(usage)) => queue_use_event(usage).into_iter().for_each(&mut *event),
                    None => {}
                    Some(Err(loss)) => return loss,
                }
            }
            _ = async { ticks.as_mut().map(tokio::time::Interval::tick)?.await; Some(()) },
                if ticks.is_some() && statement.is_none() => {
                statement = Some(Box::pin(answer_in_time(liveness_statement(&client))));
            }
            arrival = arrived.receiver.recv() => {
                let Some(arrival) = arrival else {
                    return Loss::ConnectionClosed;
                };
                give(channels, arrival);
            }
        }
    }
}

/// The Wake Notifications that the driver of one session accepted. The drop, at the end of the
/// session or at the drop of the listener, gives the signal of each one that has none yet.
struct Arrived<'a> {
    receiver: mpsc::UnboundedReceiver<Arrival>,
    channels: &'a [ListenerChannel],
}

impl Arrived<'_> {
    fn give_all(&mut self) {
        while let Ok(arrival) = self.receiver.try_recv() {
            give(self.channels, arrival);
        }
    }
}

impl Drop for Arrived<'_> {
    fn drop(&mut self) {
        self.give_all();
    }
}

/// Gives the signal of a Wake Notification to the user of its channel.
fn give(channels: &[ListenerChannel], (name, at): Arrival) {
    for channel in channels
        .iter()
        .filter(|channel| channel.channel.name() == name)
    {
        channel.give(WakeSignal::Notification {
            channel: channel.channel,
            at,
        });
    }
}

/// The liveness statement: the use of the notification queue (`double precision`).
async fn liveness_statement(client: &Client) -> Result<f64, tokio_postgres::Error> {
    let row = client
        .query_one("SELECT pg_notification_queue_usage()", &[])
        .await?;
    row.try_get(/*idx*/ 0)
}

/// The event of a measured use of the notification queue: one for each use above 0.1.
fn queue_use_event(usage: f64) -> Option<ListenerEvent> {
    (usage > QUEUE_USE_LIMIT).then_some(ListenerEvent::QueueUseHigh(usage))
}

/// The answer of a liveness statement in `TIME_LIMIT`. A failure or no answer is a loss.
async fn answer_in_time<T>(
    statement: impl Future<Output = Result<T, tokio_postgres::Error>>,
) -> Result<T, Loss> {
    match tokio::time::timeout(TIME_LIMIT, statement).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(error)) => Err(statement_loss(&error, Loss::LivenessFailed)),
        Err(_) => Err(Loss::LivenessTimeout),
    }
}

/// The loss of a statement that failed: `connection_closed` when the connection closed before
/// the answer, also at a panic of the driver task, and `refused` for each other failure.
fn statement_loss(error: &tokio_postgres::Error, refused: Loss) -> Loss {
    if error.is_closed() {
        Loss::ConnectionClosed
    } else {
        refused
    }
}

/// Why the listen command stopped before the end of its time.
#[derive(Debug)]
pub enum ListenFailure {
    /// The read of the queue use for a Wake Notification failed.
    QueueUseRead(Box<dyn std::error::Error + Send + Sync>),
    /// The read of the queue use for a Wake Notification had no answer in 10 seconds.
    QueueUseTimeout,
}

impl std::fmt::Display for ListenFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::QueueUseRead(_) => "the read of the notification queue use failed",
            Self::QueueUseTimeout => "the read of the notification queue use had no answer",
        })
    }
}

impl std::error::Error for ListenFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::QueueUseRead(error) => Some(&**error),
            Self::QueueUseTimeout => None,
        }
    }
}

/// The listen command of the Worker binary: it listens on `storyos_work` for `duration` and gives
/// one line for each completed `LISTEN` and one for each Wake Notification, with the arrival time
/// in UTC and the use of the notification queue. It claims no work. It reads the queue use on a
/// connection of the pool of `store`, so the command keeps the maximum of the Worker (ADR 0114).
pub async fn listen_command(
    store: &PostgresProjectReader,
    database_url: &str,
    duration: Duration,
    liveness: Liveness,
    line: impl FnMut(String),
) -> Result<(), ListenFailure> {
    let end = tokio::time::sleep(duration);
    listen_until(store, database_url, end, liveness, line).await
}

/// The listen command until `end`.
pub(crate) async fn listen_until(
    store: &PostgresProjectReader,
    database_url: &str,
    end: impl Future<Output = ()> + Send + 'static,
    liveness: Liveness,
    line: impl FnMut(String),
) -> Result<(), ListenFailure> {
    let open = database_open(database_url.to_owned());
    listen(open, liveness, end, || queue_usage(store), line).await
}

/// The listen command with the connect of its listener and the read of the queue use. At `end`,
/// the listener stops, also while a line waits for its output, and the command gives the lines of
/// the signals of each Wake Notification that the listener accepted before. A queue use that it
/// cannot read stops the command with an error.
async fn listen<F, Q, E>(
    open: impl Fn(mpsc::UnboundedSender<Arrival>) -> F + Send + Sync + 'static,
    liveness: Liveness,
    end: impl Future<Output = ()> + Send + 'static,
    read_queue_use: impl Fn() -> Q,
    mut line: impl FnMut(String),
) -> Result<(), ListenFailure>
where
    F: Future<Output = Opened> + Send + 'static,
    Q: Future<Output = Result<String, E>>,
    E: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let (channel, mut wake) = ListenerChannel::each(WakeChannel::Work);
    let listener = spawn_listener(open, vec![channel], liveness);
    let stop = listener.abort_handle();
    let deadline = tokio::spawn(async move {
        end.await;
        stop.abort();
    });
    let output = async {
        while let Some(signal) = wake.recv().await {
            line(signal_line(signal, &read_queue_use).await?);
        }
        Ok(())
    };
    let stopped = output.await;
    listener.abort();
    deadline.abort();
    stopped
}

/// The line of one signal. The time is the arrival time of the signal, not the time of the line.
async fn signal_line<Q, E>(
    signal: WakeSignal,
    read_queue_use: impl Fn() -> Q,
) -> Result<String, ListenFailure>
where
    Q: Future<Output = Result<String, E>>,
    E: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    match signal {
        WakeSignal::ListenCompleted { at } => {
            Ok(format!("listen_completed at={}", utc_milliseconds(at)))
        }
        WakeSignal::Notification { at, .. } => {
            let read = tokio::time::timeout(TIME_LIMIT, read_queue_use()).await;
            let usage = read
                .map_err(|_| ListenFailure::QueueUseTimeout)?
                .map_err(|error| ListenFailure::QueueUseRead(error.into()))?;
            Ok(format!(
                "wake_notification at={} queue_usage={usage}",
                utc_milliseconds(at)
            ))
        }
    }
}

/// The use of the notification queue, read on a connection of the pool so that the listener
/// connection sends no statement.
async fn queue_usage(
    store: &PostgresProjectReader,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let client = store.connect().await?;
    let row = client
        .query_one("SELECT pg_notification_queue_usage()::text", &[])
        .await?;
    Ok(row.try_get(/*idx*/ 0)?)
}

/// `time` in UTC with milliseconds, for example `2026-12-04T09:30:00.250Z`.
fn utc_milliseconds(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let (days, seconds) = (since.as_secs() / 86_400, since.as_secs() % 86_400);
    // The civil date of a day count (H. Hinnant), for the eras after 1970.
    let shifted = days + 719_468;
    let (era, day_of_era) = (shifted / 146_097, shifted % 146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = era * 400 + year_of_era + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        seconds / 3600,
        seconds % 3600 / 60,
        seconds % 60,
        since.subsec_millis()
    )
}

#[cfg(test)]
#[path = "listener_connection_tests.rs"]
mod tests;
