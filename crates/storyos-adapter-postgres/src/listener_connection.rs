//! The listener connection of a process (ADR 0112 section 3): one connection outside the
//! connection pool that listens for Wake Notifications and gives a signal to the user of each
//! channel. No command or query uses it, and it opens no transaction.

use std::future::Future;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use storyos_application::DiagnosticField;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio_postgres::config::SslMode;
use tokio_postgres::{AsyncMessage, Connection, NoTls};

use crate::postgres_tls::VerifiedTls;

/// The channel of the Wake Notifications for the Worker.
pub const WORK_CHANNEL: &str = "storyos_work";

/// The wait before a new connection after a loss.
const RETRY_WAIT: Duration = Duration::from_secs(1);
/// The time between two liveness statements.
const LIVENESS_INTERVAL: Duration = Duration::from_secs(30);
/// The time limit of one liveness statement.
const LIVENESS_LIMIT: Duration = Duration::from_secs(10);
/// The use of the notification queue above which the listener records an event, in per mille.
const QUEUE_USE_LIMIT_PERMILLE: u64 = 100;

/// A signal of the listener connection to the user of one channel. The signals of a channel
/// coalesce: a user that was not waiting sees one signal at its next wait.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WakeSignal {
    /// A Wake Notification on the channel arrived.
    Notification,
    /// A `LISTEN` completed, at the start or after a loss. The user reads the rows again.
    ListenCompleted,
}

/// Whether the listener connection sends the liveness statement each 30 seconds.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Liveness {
    Statements,
    NoStatement,
}

/// One channel of a listener connection and the signals to its user.
pub struct ListenerChannel {
    pub name: &'static str,
    pub signals: mpsc::Sender<WakeSignal>,
}

/// Why a listener connection is lost. A static category for the diagnostic event.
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

/// Keeps the listener connection of `channels` while the caller polls the future, with the
/// connection rule of the connection pool. After a loss it opens a new connection each second.
pub async fn keep_listener_connection(
    database_url: String,
    channels: Vec<ListenerChannel>,
    liveness: Liveness,
) {
    loop {
        let loss = session(&database_url, &channels, liveness).await;
        tracing::warn!(reason = loss.diagnostic(), "listener connection lost");
        tokio::time::sleep(RETRY_WAIT).await;
    }
}

/// One database session of the listener connection, until its loss.
async fn session(database_url: &str, channels: &[ListenerChannel], liveness: Liveness) -> Loss {
    let (arrivals, mut arrived) = mpsc::unbounded_channel();
    let Ok(client) = connect(database_url, arrivals).await else {
        return Loss::ConnectFailed;
    };
    let listen: String = channels
        .iter()
        .map(|channel| format!("LISTEN {};", channel.name))
        .collect();
    if client.batch_execute(&listen).await.is_err() {
        return Loss::ListenFailed;
    }
    tracing::info!("listener connection listens");
    for channel in channels {
        let _coalesced = channel.signals.try_send(WakeSignal::ListenCompleted);
    }
    let mut next_liveness = tokio::time::interval_at(
        tokio::time::Instant::now() + LIVENESS_INTERVAL,
        LIVENESS_INTERVAL,
    );
    loop {
        tokio::select! {
            arrival = arrived.recv() => {
                let Some(name) = arrival else {
                    return Loss::ConnectionClosed;
                };
                for channel in channels.iter().filter(|channel| channel.name == name) {
                    let _coalesced = channel.signals.try_send(WakeSignal::Notification);
                }
            }
            _ = next_liveness.tick(), if liveness == Liveness::Statements => {
                let usage = answer_in_time(
                    client.query_one("SELECT pg_notification_queue_usage()", &[]),
                )
                .await;
                match usage {
                    Ok(row) => record_queue_use(row.get(/*idx*/ 0)),
                    Err(loss) => return loss,
                }
            }
        }
    }
}

/// The answer of a liveness statement in `LIVENESS_LIMIT`. A failure or no answer is a loss.
async fn answer_in_time<T, E>(statement: impl Future<Output = Result<T, E>>) -> Result<T, Loss> {
    match tokio::time::timeout(LIVENESS_LIMIT, statement).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(_)) => Err(Loss::LivenessFailed),
        Err(_) => Err(Loss::LivenessTimeout),
    }
}

fn record_queue_use(usage: f64) {
    let permille = (usage * 1000.0).round() as u64;
    if permille > QUEUE_USE_LIMIT_PERMILLE {
        tracing::warn!(
            queue_usage_permille = permille.diagnostic(),
            "notification queue use is high"
        );
    }
}

/// Opens one connection with the database URL and the TLS rule of the connection pool. A task
/// keeps the `Connection` and gives the channel of each notification to `arrivals`.
pub(crate) async fn connect(
    database_url: &str,
    arrivals: mpsc::UnboundedSender<String>,
) -> Result<tokio_postgres::Client, tokio_postgres::Error> {
    let config = crate::connection_pool::config(database_url)?;
    if config.get_ssl_mode() == SslMode::Require {
        let (client, connection) = Box::pin(config.connect(VerifiedTls::shared())).await?;
        tokio::spawn(forward_notifications(connection, arrivals));
        return Ok(client);
    }
    let (client, connection) = Box::pin(config.connect(NoTls)).await?;
    tokio::spawn(forward_notifications(connection, arrivals));
    Ok(client)
}

/// Drives `connection` until it ends. The end drops `arrivals`, and the session sees the loss.
async fn forward_notifications<S, T>(
    mut connection: Connection<S, T>,
    arrivals: mpsc::UnboundedSender<String>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
    T: AsyncRead + AsyncWrite + Unpin,
{
    while let Some(Ok(message)) =
        std::future::poll_fn(|context| connection.poll_message(context)).await
    {
        if let AsyncMessage::Notification(notification) = message
            && arrivals.send(notification.channel().to_owned()).is_err()
        {
            return;
        }
    }
}

/// The listen command of the Worker binary: it listens on `storyos_work` for `duration` and gives
/// one line for each completed `LISTEN` and one for each Wake Notification, with the arrival time
/// in UTC and the use of the notification queue. It claims no work.
pub async fn listen_command(
    database_url: &str,
    duration: Duration,
    liveness: Liveness,
    mut line: impl FnMut(String),
) {
    let (signals, mut wake) = mpsc::channel(/*buffer*/ 64);
    let channels = vec![ListenerChannel {
        name: WORK_CHANNEL,
        signals,
    }];
    let listener = keep_listener_connection(database_url.to_owned(), channels, liveness);
    let lines = async {
        while let Some(signal) = wake.recv().await {
            let at = utc_milliseconds(SystemTime::now());
            match signal {
                WakeSignal::ListenCompleted => line(format!("listen_completed at={at}")),
                WakeSignal::Notification => line(format!(
                    "wake_notification at={at} queue_usage={}",
                    queue_usage(database_url).await
                )),
            }
        }
    };
    let _duration_ended = tokio::time::timeout(duration, async {
        tokio::select! {
            () = listener => {}
            () = lines => {}
        }
    })
    .await;
}

/// The use of the notification queue, read on a new connection so that the listener connection
/// sends no statement.
async fn queue_usage(database_url: &str) -> String {
    let Ok(client) = crate::connection_pool::open(database_url).await else {
        return "unavailable".to_owned();
    };
    client
        .query_one("SELECT pg_notification_queue_usage()::text", &[])
        .await
        .map_or_else(|_| "unavailable".to_owned(), |row| row.get(/*idx*/ 0))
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
