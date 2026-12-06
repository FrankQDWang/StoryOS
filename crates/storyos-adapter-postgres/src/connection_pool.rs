//! The `storyos_runtime` connections of one process (ADR 0031): at most the maximum of the pool
//! (ADR 0114), each in use or idle.

#[cfg(test)]
#[path = "connection_pool_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "connection_pool_maximum_tests.rs"]
mod maximum_tests;

#[cfg(test)]
#[path = "connection_pool_listener_tests.rs"]
pub(crate) mod listener_support;

use std::collections::VecDeque;
use std::fmt;
use std::num::NonZeroUsize;
use std::ops::{Deref, DerefMut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio_postgres::config::{Config, SslMode};
use tokio_postgres::{AsyncMessage, Connection, NoTls};

use crate::postgres_tls::VerifiedTls;
use crate::statement_cache::Client;

/// The most connections of one pool, in use and idle (ADR 0114). The default is the value when
/// the deployment sets no `STORYOS_DATABASE_MAX_CONNECTIONS`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MaxConnections(NonZeroUsize);

impl MaxConnections {
    pub const fn new(maximum: NonZeroUsize) -> Self {
        Self(maximum)
    }
}

impl Default for MaxConnections {
    fn default() -> Self {
        const { Self(NonZeroUsize::new(8).unwrap()) }
    }
}

pub(crate) struct ConnectionPool {
    database_url: String,
    maximum: MaxConnections,
    state: Mutex<PoolState>,
}

/// A connection of the pool and the task that drives it.
struct Driven {
    client: Client,
    driver: JoinHandle<()>,
}

#[derive(Default)]
struct PoolState {
    idle: Vec<Driven>,
    /// Each connection of the pool: in use, idle, or in its open.
    places: usize,
    /// The waiting checkouts, the oldest first.
    waiting: VecDeque<oneshot::Sender<Handed>>,
}

/// What a checkout gets: an idle connection, or a place to open one.
enum Handed {
    Connection(Box<Driven>),
    Place,
}

impl ConnectionPool {
    pub(crate) fn new(database_url: String) -> Self {
        Self {
            database_url,
            maximum: MaxConnections::default(),
            state: Mutex::default(),
        }
    }

    /// A new pool of the same database with `maximum`.
    pub(crate) fn with_maximum(&self, maximum: MaxConnections) -> Self {
        Self {
            maximum,
            ..Self::new(self.database_url.clone())
        }
    }

    fn state(&self) -> MutexGuard<'_, PoolState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes an idle connection, or opens one below the maximum. At the maximum it waits, after
    /// the earlier waiting checkouts, until a connection or a place comes free.
    pub(crate) async fn checkout(self: &Arc<Self>) -> Result<PooledClient, tokio_postgres::Error> {
        let handed = loop {
            match self.take_or_wait() {
                Ok(handed) => break handed,
                Err(receiver) => {
                    if let Some(handed) = (Waiting {
                        pool: self,
                        receiver,
                    })
                    .handed()
                    .await
                    {
                        break handed;
                    }
                }
            }
        };
        // The checkout owns one place from here, and the drop of `pooled` gives it back.
        let mut pooled = PooledClient {
            client: None,
            pool: Arc::clone(self),
            in_transaction: AtomicBool::new(false),
        };
        pooled.client = Some(match handed {
            Handed::Connection(driven) if !driven.client.is_closed() => *driven,
            Handed::Connection(_) | Handed::Place => {
                let (client, driver) =
                    open_with(&self.database_url, Notifications::Dropped).await?;
                Driven { client, driver }
            }
        });
        Ok(pooled)
    }

    fn take_or_wait(&self) -> Result<Handed, oneshot::Receiver<Handed>> {
        let mut state = self.state();
        while let Some(driven) = state.idle.pop() {
            if !driven.client.is_closed() {
                return Ok(Handed::Connection(Box::new(driven)));
            }
            // A closed connection has no socket, so its place is free.
            state.places -= 1;
        }
        if state.places < self.maximum.0.get() {
            state.places += 1;
            return Ok(Handed::Place);
        }
        let (sender, receiver) = oneshot::channel();
        // `release` skips the sender of a checkout that went away.
        state.waiting.push_back(sender);
        Err(receiver)
    }

    /// Gives a connection that can serve again, or else its place, to the oldest waiting
    /// checkout. With none, the connection becomes idle and keeps its place, or the place is free.
    fn release(&self, driven: Option<Driven>) {
        let mut handed = match driven {
            Some(driven) if !driven.client.is_closed() => Handed::Connection(Box::new(driven)),
            Some(_) | None => Handed::Place,
        };
        let mut state = self.state();
        while let Some(waiting) = state.waiting.pop_front() {
            match waiting.send(handed) {
                Ok(()) => return,
                Err(refused) => handed = refused,
            }
        }
        match handed {
            Handed::Connection(driven) => state.idle.push(*driven),
            Handed::Place => state.places -= 1,
        }
    }
}

/// A waiting checkout. Its drop before the handoff gives back what came too late.
struct Waiting<'pool> {
    pool: &'pool ConnectionPool,
    receiver: oneshot::Receiver<Handed>,
}

impl Waiting<'_> {
    async fn handed(mut self) -> Option<Handed> {
        (&mut self.receiver).await.ok()
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.receiver.close();
        if let Ok(handed) = self.receiver.try_recv() {
            self.pool.release(match handed {
                Handed::Connection(driven) => Some(*driven),
                Handed::Place => None,
            });
        }
    }
}

impl fmt::Debug for ConnectionPool {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let state = self.state();
        formatter
            .debug_struct("ConnectionPool")
            .field("maximum", &self.maximum.0)
            .field("places", &state.places)
            .field("idle", &state.idle.len())
            .field("waiting", &state.waiting.len())
            .finish_non_exhaustive()
    }
}

/// The entry of the pool and of the startup gate: verified TLS with `sslmode=require`, and a
/// plain connection as before with each other mode (ADR 0104 section 5). `listener` connects with
/// the same rule.
pub(crate) async fn open(database_url: &str) -> Result<Client, tokio_postgres::Error> {
    // The task of the connection stays after its handle drops, until the connection ends.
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
/// outside a transaction. Else the drop closes the connection and then frees its place.
pub(crate) struct PooledClient {
    client: Option<Driven>,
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
        &self
            .client
            .as_ref()
            .expect("a pooled client is present until drop")
            .client
    }
}

impl DerefMut for PooledClient {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self
            .client
            .as_mut()
            .expect("a pooled client is present until drop")
            .client
    }
}

impl Drop for PooledClient {
    fn drop(&mut self) {
        let in_transaction = self.in_transaction.load(Ordering::Relaxed);
        match self.client.take() {
            Some(Driven { client, driver }) if in_transaction && !client.is_closed() => {
                // The driver keeps the socket open until the statement in flight ends, so the
                // place is free only after the abort of the driver closed it (ADR 0114).
                drop(client);
                driver.abort();
                let pool = Arc::clone(&self.pool);
                match tokio::runtime::Handle::try_current() {
                    Ok(runtime) => {
                        runtime.spawn(async move {
                            let _ended = driver.await;
                            pool.release(None);
                        });
                    }
                    // With no runtime, no task drives the connection.
                    Err(_) => pool.release(None),
                }
            }
            Some(_) if in_transaction => self.pool.release(None),
            returned => self.pool.release(returned),
        }
    }
}
