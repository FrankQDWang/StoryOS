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

use std::fmt;
use std::future::Future;
use std::num::NonZeroU16;
use std::ops::{Deref, DerefMut};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};
use std::time::SystemTime;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};
use tokio::task::JoinHandle;
use tokio_postgres::config::{Config, SslMode};
use tokio_postgres::{AsyncMessage, Connection, NoTls};

use crate::postgres_tls::VerifiedTls;
use crate::statement_cache::Client;

/// The most connections of one pool, in use and idle (ADR 0114). The default is the value when
/// the deployment sets no `STORYOS_DATABASE_MAX_CONNECTIONS`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MaxConnections(NonZeroU16);

impl MaxConnections {
    pub const fn new(maximum: NonZeroU16) -> Self {
        Self(maximum)
    }
}

impl Default for MaxConnections {
    fn default() -> Self {
        const { Self(NonZeroU16::new(8).unwrap()) }
    }
}

pub(crate) struct ConnectionPool {
    database_url: String,
    maximum: MaxConnections,
    /// One permit for each connection that a checkout holds. A checkout waits for its permit in
    /// the order of arrival, and a checkout whose caller goes away leaves the queue.
    permits: Arc<Semaphore>,
    /// The connections that came back. An idle connection holds no permit, and a checkout opens a
    /// connection only when no connection is idle, so the open sockets stay at the maximum or
    /// below.
    idle: Mutex<Vec<Driven>>,
}

/// The slot of the permit of a connection that does not come back. The task of the connection
/// holds one handle of the slot until it dropped the connection.
type Place = Arc<Mutex<Option<OwnedSemaphorePermit>>>;

/// A connection of the pool, the task that drives it, and the slot of its permit.
struct Driven {
    client: Client,
    driver: JoinHandle<()>,
    place: Place,
}

impl Driven {
    /// Closes the connection. `permit` is free only after the task of the connection dropped the
    /// connection and its socket (ADR 0114): the task holds the other handle of the slot until
    /// then. A task that ended already holds none, so the drop of `self` frees `permit` at once.
    fn discard(self, permit: OwnedSemaphorePermit) {
        *lock(&self.place) = Some(permit);
        self.driver.abort();
    }
}

/// A closed connection and the permit of the checkout that found it. A drop before the end of
/// [`Closing::closed`] discards the connection with the permit.
struct Closing {
    driven: Option<Driven>,
    permit: Option<OwnedSemaphorePermit>,
}

impl Closing {
    fn new(driven: Driven, permit: OwnedSemaphorePermit) -> Self {
        Self {
            driven: Some(driven),
            permit: Some(permit),
        }
    }

    /// Stops the task of the connection, and gives back the permit after the task dropped the
    /// connection and its socket.
    async fn closed(mut self) -> OwnedSemaphorePermit {
        if let Some(driven) = self.driven.as_mut() {
            driven.driver.abort();
            let _ended = (&mut driven.driver).await;
        }
        self.driven = None;
        self.permit
            .take()
            .expect("a closing connection has its permit")
    }
}

impl Drop for Closing {
    fn drop(&mut self) {
        if let (Some(driven), Some(permit)) = (self.driven.take(), self.permit.take()) {
            driven.discard(permit);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ConnectionPool {
    pub(crate) fn new(database_url: String) -> Self {
        Self::with(database_url, MaxConnections::default())
    }

    /// A new pool of the same database with `maximum`.
    pub(crate) fn with_maximum(&self, maximum: MaxConnections) -> Self {
        Self::with(self.database_url.clone(), maximum)
    }

    fn with(database_url: String, maximum: MaxConnections) -> Self {
        Self {
            database_url,
            maximum,
            permits: Arc::new(Semaphore::new(usize::from(maximum.0.get()))),
            idle: Mutex::default(),
        }
    }

    /// Takes a permit, and then an idle connection, or opens one when no connection is idle. At
    /// the maximum it waits, after the earlier waiting checkouts, until a permit comes free.
    pub(crate) async fn checkout(self: &Arc<Self>) -> Result<PooledClient, tokio_postgres::Error> {
        let permit = Arc::clone(&self.permits)
            .acquire_owned()
            .await
            .expect("the pool does not close its semaphore");
        let idle = lock(&self.idle).pop();
        let (driven, permit) = match idle {
            // A connection that closed while it was idle keeps its socket until its task ends.
            // The checkout keeps its permit, so it keeps its turn.
            Some(driven) if driven.client.is_closed() => {
                let permit = Closing::new(driven, permit).closed().await;
                (open_pooled(&self.database_url).await?, permit)
            }
            Some(driven) => (driven, permit),
            // The open future owns the socket and drops it before `permit`: a failed open, and a
            // caller that goes away during the open, free the permit after the close.
            None => (open_pooled(&self.database_url).await?, permit),
        };
        Ok(PooledClient {
            client: Some(driven),
            permit: Some(permit),
            pool: Arc::clone(self),
            in_transaction: AtomicBool::new(false),
        })
    }
}

impl fmt::Debug for ConnectionPool {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ConnectionPool")
            .field("maximum", &self.maximum.0)
            .field("free_permits", &self.permits.available_permits())
            .field("idle", &lock(&self.idle).len())
            .finish_non_exhaustive()
    }
}

/// The entry of the pool and of the startup gate: verified TLS with `sslmode=require`, and a
/// plain connection as before with each other mode (ADR 0104 section 5). `listener` connects with
/// the same rule.
pub(crate) async fn open(database_url: &str) -> Result<Client, tokio_postgres::Error> {
    // The task of the connection stays after its handle drops, until the connection ends.
    let (client, _detached) = open_with(database_url, Notifications::Dropped, None).await?;
    Ok(client)
}

/// Opens a connection of the pool. Its task holds a handle of the slot of its permit.
async fn open_pooled(database_url: &str) -> Result<Driven, tokio_postgres::Error> {
    let place = Place::default();
    let (client, driver) = open_with(
        database_url,
        Notifications::Dropped,
        Some(Arc::clone(&place)),
    )
    .await?;
    Ok(Driven {
        client,
        driver,
        place,
    })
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
    let (client, task) = open_with(database_url, notifications, None).await?;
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
    place: Option<Place>,
) -> Result<(Client, JoinHandle<()>), tokio_postgres::Error> {
    let config = config(database_url)?;
    if config.get_ssl_mode() == SslMode::Require {
        // A boxed connect future keeps each future that opens a connection small on the stack.
        let (client, connection) = Box::pin(config.connect(VerifiedTls::shared())).await?;
        let task = DriverTask {
            drive: Some(Box::pin(drive(connection, notifications))),
            place,
        };
        return Ok((Client::new(client), tokio::spawn(task)));
    }
    let (client, connection) = Box::pin(config.connect(NoTls)).await?;
    let task = DriverTask {
        drive: Some(Box::pin(drive(connection, notifications))),
        place,
    };
    Ok((Client::new(client), tokio::spawn(task)))
}

/// The task of a connection. Its drop, at its end or at its abort, drops the connection first, so
/// that the socket closes, and then its handle of the slot of a permit (ADR 0114).
struct DriverTask<F> {
    drive: Option<Pin<Box<F>>>,
    place: Option<Place>,
}

impl<F: Future<Output = ()>> Future for DriverTask<F> {
    type Output = ();

    fn poll(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<()> {
        match self.get_mut().drive.as_mut() {
            Some(drive) => drive.as_mut().poll(context),
            None => Poll::Ready(()),
        }
    }
}

impl<F> Drop for DriverTask<F> {
    fn drop(&mut self) {
        self.drive = None;
        self.place = None;
    }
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

/// One checked-out connection and its permit; drop returns the connection and its prepared
/// statements to the pool only outside a transaction. Else the drop closes the connection, and
/// the permit is free after the close.
pub(crate) struct PooledClient {
    client: Option<Driven>,
    permit: Option<OwnedSemaphorePermit>,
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
        let (Some(driven), Some(permit)) = (self.client.take(), self.permit.take()) else {
            return;
        };
        // The driver keeps the socket open until a statement in flight ends.
        if self.in_transaction.load(Ordering::Relaxed) || driven.client.is_closed() {
            driven.discard(permit);
            return;
        }
        // The connection is idle before its permit is free, so the next checkout takes it.
        lock(&self.pool.idle).push(driven);
        drop(permit);
    }
}
