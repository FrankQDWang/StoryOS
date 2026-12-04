//! The listener connection of a process (ADR 0112 section 3): one connection outside the
//! connection pool that listens for Wake Notifications and gives a signal to the user of each
//! channel. No command or query uses it, and it opens no transaction.

use std::future::Future;
use std::pin::Pin;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use storyos_application::DiagnosticField;
use tokio::sync::mpsc;

use crate::PostgresProjectReader;
use crate::connection_pool::{Arrival, ListenerDriver};
use crate::statement_cache::Client;

/// The channel of the Wake Notifications for the Worker.
pub const WORK_CHANNEL: &str = "storyos_work";

/// A channel of the Wake Notifications (ADR 0112 section 2).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WakeChannel {
    /// `storyos_work`: work for the Worker can be there.
    Work,
}

impl WakeChannel {
    fn name(self) -> &'static str {
        match self {
            Self::Work => WORK_CHANNEL,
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

/// Keeps the listener connection of `channels` while the caller polls the future, with the
/// connection rule of the connection pool. After a loss it opens a new connection each second.
pub async fn keep_listener_connection(
    database_url: String,
    channels: Vec<ListenerChannel>,
    liveness: Liveness,
) {
    let open = |arrivals| crate::connection_pool::listener(&database_url, arrivals);
    keep(open, channels, liveness, record).await;
}

/// The result of an attempt to open the listener connection.
type Opened = Result<(Client, ListenerDriver), tokio_postgres::Error>;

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
    let (arrivals, mut arrived) = mpsc::unbounded_channel();
    let opened = tokio::time::timeout(TIME_LIMIT, open(arrivals));
    let Ok(Ok((client, _driver))) = opened.await else {
        return Loss::ConnectFailed;
    };
    for channel in channels {
        let listen = match channel.channel {
            WakeChannel::Work => client.batch_execute("LISTEN storyos_work"),
        };
        let listened = tokio::time::timeout(TIME_LIMIT, listen).await;
        // A Wake Notification that arrived before the answer of `LISTEN` gives its signal first,
        // so that the signals keep the order of their times.
        give_arrived(&mut arrived, channels);
        if !matches!(listened, Ok(Ok(()))) {
            return Loss::ListenFailed;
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
        tokio::select! {
            arrival = arrived.recv() => {
                let Some(arrival) = arrival else {
                    return Loss::ConnectionClosed;
                };
                give(channels, arrival);
            }
            _ = async { ticks.as_mut().map(tokio::time::Interval::tick)?.await; Some(()) },
                if ticks.is_some() && statement.is_none() => {
                statement = Some(Box::pin(answer_in_time(liveness_statement(&client))));
            }
            answer = async { statement.as_mut()?.await.into() }, if statement.is_some() => {
                statement = None;
                match answer {
                    Some(Ok(usage)) => queue_use_event(usage).into_iter().for_each(&mut *event),
                    None => {}
                    Some(Err(loss)) => {
                        give_arrived(&mut arrived, channels);
                        return loss;
                    }
                }
            }
        }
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

/// Gives the signal of each Wake Notification that arrived and has no signal yet.
fn give_arrived(arrived: &mut mpsc::UnboundedReceiver<Arrival>, channels: &[ListenerChannel]) {
    while let Ok(arrival) = arrived.try_recv() {
        give(channels, arrival);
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
async fn answer_in_time<T, E>(statement: impl Future<Output = Result<T, E>>) -> Result<T, Loss> {
    match tokio::time::timeout(TIME_LIMIT, statement).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(_)) => Err(Loss::LivenessFailed),
        Err(_) => Err(Loss::LivenessTimeout),
    }
}

/// The listen command stopped before the end of its time: it could not read the use of the
/// notification queue for a Wake Notification in 10 seconds.
#[derive(Debug)]
pub struct QueueUseUnreadable;

impl std::fmt::Display for QueueUseUnreadable {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("the use of the notification queue is not readable")
    }
}

impl std::error::Error for QueueUseUnreadable {}

/// The listen command of the Worker binary: it listens on `storyos_work` for `duration` and gives
/// one line for each completed `LISTEN` and one for each Wake Notification, with the arrival time
/// in UTC and the use of the notification queue. It claims no work.
pub async fn listen_command(
    database_url: &str,
    duration: Duration,
    liveness: Liveness,
    line: impl FnMut(String),
) -> Result<(), QueueUseUnreadable> {
    let open = |arrivals| crate::connection_pool::listener(database_url, arrivals);
    let store = PostgresProjectReader::new(database_url);
    listen(open, duration, liveness, || queue_usage(&store), line).await
}

/// The listen command with the open of its listener connection and the read of the queue use.
/// At the end of `duration`, the listener stops, and the command gives the lines of the signals
/// that it received before. A queue use that it cannot read stops the command with an error.
async fn listen<F, Q>(
    open: impl Fn(mpsc::UnboundedSender<Arrival>) -> F,
    duration: Duration,
    liveness: Liveness,
    read_queue_use: impl Fn() -> Q,
    mut line: impl FnMut(String),
) -> Result<(), QueueUseUnreadable>
where
    F: Future<Output = Opened>,
    Q: Future<Output = Option<String>>,
{
    let (channel, mut wake) = ListenerChannel::each(WakeChannel::Work);
    let mut intake = Box::pin(tokio::time::timeout(
        duration,
        keep(open, vec![channel], liveness, record),
    ));
    let mut output = Box::pin(async {
        while let Some(signal) = wake.recv().await {
            line(signal_line(signal, &read_queue_use).await?);
        }
        Ok(())
    });
    let stopped = tokio::select! {
        _ = &mut intake => None,
        stopped = &mut output => Some(stopped),
    };
    drop(intake);
    match stopped {
        Some(stopped) => stopped,
        None => output.await,
    }
}

/// The line of one signal. The time is the arrival time of the signal, not the time of the line.
async fn signal_line<Q>(
    signal: WakeSignal,
    read_queue_use: impl Fn() -> Q,
) -> Result<String, QueueUseUnreadable>
where
    Q: Future<Output = Option<String>>,
{
    match signal {
        WakeSignal::ListenCompleted { at } => {
            Ok(format!("listen_completed at={}", utc_milliseconds(at)))
        }
        WakeSignal::Notification { at, .. } => {
            let Ok(Some(usage)) = tokio::time::timeout(TIME_LIMIT, read_queue_use()).await else {
                return Err(QueueUseUnreadable);
            };
            Ok(format!(
                "wake_notification at={} queue_usage={usage}",
                utc_milliseconds(at)
            ))
        }
    }
}

/// The use of the notification queue, read on a connection of the pool so that the listener
/// connection sends no statement. `None` when the read fails.
async fn queue_usage(store: &PostgresProjectReader) -> Option<String> {
    let client = store.connect().await.ok()?;
    let row = client
        .query_one("SELECT pg_notification_queue_usage()::text", &[])
        .await
        .ok()?;
    row.try_get(/*idx*/ 0).ok()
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
