//! Idle `storyos_runtime` connections reused inside one process (ADR 0031).

#[cfg(test)]
#[path = "connection_pool_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "connection_pool_listener_tests.rs"]
pub(crate) mod listener_support;

use std::fmt;
use std::ops::{Deref, DerefMut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_postgres::config::{Config, SslMode};
use tokio_postgres::{AsyncMessage, Connection, NoTls};

use crate::postgres_tls::VerifiedTls;
use crate::statement_cache::Client;

const IDLE_CAPACITY: usize = 8;

pub(crate) struct ConnectionPool {
    database_url: String,
    idle: Mutex<Vec<Client>>,
}

impl ConnectionPool {
    pub(crate) fn new(database_url: String) -> Self {
        Self {
            database_url,
            idle: Mutex::new(Vec::new()),
        }
    }

    pub(crate) async fn checkout(self: &Arc<Self>) -> Result<PooledClient, tokio_postgres::Error> {
        let client = loop {
            let idle = self.idle.lock().ok().and_then(|mut idle| idle.pop());
            match idle {
                Some(client) if client.is_closed() => continue,
                Some(client) => break client,
                None => break open(&self.database_url).await?,
            }
        };
        Ok(PooledClient {
            client: Some(client),
            pool: Arc::clone(self),
            in_transaction: AtomicBool::new(false),
        })
    }
}

impl fmt::Debug for ConnectionPool {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let idle = self.idle.lock().map(|idle| idle.len()).unwrap_or_default();
        formatter
            .debug_struct("ConnectionPool")
            .field("idle", &idle)
            .finish_non_exhaustive()
    }
}

/// The entry of the pool and of the startup gate: verified TLS with `sslmode=require`, and a
/// plain connection as before with each other mode (ADR 0104 section 5). `listener` connects with
/// the same rule.
pub(crate) async fn open(database_url: &str) -> Result<Client, tokio_postgres::Error> {
    // The task of a pool connection stays after its handle drops, until the connection ends.
    let (client, _detached) = open_with(database_url, Notifications::Dropped).await?;
    Ok(client)
}

/// A notification that arrived on a listener connection: its channel and its arrival time.
pub(crate) type Arrival = (String, SystemTime);

/// The sender of the arrivals of a listener connection. The driver sends while it holds the lock.
type ArrivalSender = Arc<Mutex<Option<mpsc::UnboundedSender<Arrival>>>>;

/// The task that drives a listener connection. Its drop stops the task and closes the connection,
/// also while a statement waits for an answer. The abort of the task does not wait for the task,
/// so the drop also removes the sender: after the drop, no arrival comes.
pub(crate) struct ListenerDriver(JoinHandle<()>, ArrivalSender);

impl Drop for ListenerDriver {
    fn drop(&mut self) {
        self.0.abort();
        self.1.lock().map(|mut arrivals| arrivals.take()).ok();
    }
}

/// Opens the listener connection of ADR 0112 section 3 with the rule of `open`. It is not a
/// connection of the pool. Each notification goes to `arrivals`, and the end of the connection
/// drops `arrivals`.
pub(crate) async fn listener(
    database_url: &str,
    arrivals: mpsc::UnboundedSender<Arrival>,
) -> Result<(Client, ListenerDriver), tokio_postgres::Error> {
    let arrivals = Arc::new(Mutex::new(Some(arrivals)));
    let notifications = Notifications::Forwarded(Arc::clone(&arrivals));
    let (client, task) = open_with(database_url, notifications).await?;
    Ok((client, ListenerDriver(task, arrivals)))
}

/// What the driver of a connection does with its notifications.
enum Notifications {
    /// A connection of the pool listens to no channel.
    Dropped,
    /// A listener connection gives each notification with its arrival time.
    Forwarded(ArrivalSender),
}

impl Drop for Notifications {
    fn drop(&mut self) {
        if let Self::Forwarded(arrivals) = self {
            arrivals
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
        }
    }
}

async fn open_with(
    database_url: &str,
    notifications: Notifications,
) -> Result<(Client, JoinHandle<()>), tokio_postgres::Error> {
    let config = config(database_url)?;
    if config.get_ssl_mode() == SslMode::Require {
        // A boxed connect future keeps each future that opens a connection small on the stack.
        let (client, connection) = Box::pin(config.connect(VerifiedTls::shared())).await?;
        return Ok((
            Client::new(client),
            tokio::spawn(drive(connection, notifications)),
        ));
    }
    let (client, connection) = Box::pin(config.connect(NoTls)).await?;
    Ok((
        Client::new(client),
        tokio::spawn(drive(connection, notifications)),
    ))
}

/// Drives `connection` until it ends, and gives each notification to `arrivals`. Each end of the
/// task drops `notifications`, also a panic, and the drop removes the sender, so that the
/// receiver sees the end.
async fn drive<S, T>(mut connection: Connection<S, T>, notifications: Notifications)
where
    S: AsyncRead + AsyncWrite + Unpin,
    T: AsyncRead + AsyncWrite + Unpin,
{
    while let Some(Ok(message)) =
        std::future::poll_fn(|context| connection.poll_message(context)).await
    {
        if let (AsyncMessage::Notification(notification), Notifications::Forwarded(arrivals)) =
            (message, &notifications)
        {
            let arrival = (notification.channel().to_owned(), SystemTime::now());
            let arrivals = arrivals.lock();
            let sender = arrivals
                .as_ref()
                .ok()
                .and_then(|arrivals| arrivals.as_ref());
            if sender.is_none_or(|sender| sender.send(arrival).is_err()) {
                break;
            }
        }
    }
}

/// The connect configuration of `database_url`. With `sslmode=require` and only `hostaddr`, the
/// driver gives the TLS connector no name, so the address is the name.
fn config(database_url: &str) -> Result<Config, tokio_postgres::Error> {
    let mut config = database_url.parse::<Config>()?;
    if config.get_ssl_mode() == SslMode::Require && config.get_hosts().is_empty() {
        for address in config.get_hostaddrs().to_vec() {
            config.host(address.to_string());
        }
    }
    Ok(config)
}

/// One checked-out connection; drop returns it and its prepared statements to the pool only
/// outside a transaction.
pub(crate) struct PooledClient {
    client: Option<Client>,
    pool: Arc<ConnectionPool>,
    // Atomic only so a future that holds `&PooledClient` stays `Send`.
    in_transaction: AtomicBool,
}

impl PooledClient {
    /// Shadows `Client::batch_execute`; marks before `BEGIN` and clears only after a confirmed end.
    pub(crate) async fn batch_execute(&self, statement: &str) -> Result<(), tokio_postgres::Error> {
        let control = transaction_control(statement);
        if control == Some(TransactionControl::Begin) {
            self.in_transaction.store(true, Ordering::Relaxed);
        }
        let result = self.deref().batch_execute(statement).await;
        if control == Some(TransactionControl::End) && result.is_ok() {
            self.in_transaction.store(false, Ordering::Relaxed);
        }
        result
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum TransactionControl {
    Begin,
    End,
}

fn transaction_control(statement: &str) -> Option<TransactionControl> {
    let mut words = statement
        .split_whitespace()
        .map(|word| word.trim_end_matches(';').to_ascii_uppercase());
    match (words.next().as_deref(), words.next().as_deref()) {
        (Some("BEGIN"), _)
        | (Some("START"), Some("TRANSACTION"))
        | (Some("COMMIT" | "END" | "ROLLBACK" | "ABORT"), Some("AND")) => {
            Some(TransactionControl::Begin)
        }
        (Some("ROLLBACK"), Some("TO")) => None,
        (Some("COMMIT" | "END" | "ROLLBACK" | "ABORT"), _) => Some(TransactionControl::End),
        _ => None,
    }
}

impl Deref for PooledClient {
    type Target = Client;

    fn deref(&self) -> &Self::Target {
        self.client
            .as_ref()
            .expect("a pooled client is present until drop")
    }
}

impl DerefMut for PooledClient {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.client
            .as_mut()
            .expect("a pooled client is present until drop")
    }
}

impl Drop for PooledClient {
    fn drop(&mut self) {
        let Some(client) = self.client.take() else {
            return;
        };
        if self.in_transaction.load(Ordering::Relaxed) || client.is_closed() {
            return;
        }
        if let Ok(mut idle) = self.pool.idle.lock()
            && idle.len() < IDLE_CAPACITY
        {
            idle.push(client);
        }
    }
}
