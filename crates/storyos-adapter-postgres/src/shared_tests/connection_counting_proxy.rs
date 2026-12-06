//! A TCP proxy in front of the database that counts the connections that it accepted and the
//! most connections that were open at one time, so that a test counts the connections of a pool
//! outside the pool.

use std::io::ErrorKind;
use std::ops::Deref;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread::JoinHandle;

use tokio::io::AsyncWriteExt as _;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};

/// The connections of a [`ConnectionCountingProxy`].
#[derive(Debug)]
pub(crate) struct Connections {
    accepted: AtomicUsize,
    most_open: AtomicUsize,
    answers_held: AtomicUsize,
    refused: AtomicBool,
    held: watch::Sender<bool>,
}

impl Connections {
    /// The connections that the proxy accepted, also each connection that it refused.
    pub(crate) fn accepted(&self) -> usize {
        self.accepted.load(Ordering::SeqCst)
    }

    /// The most connections that were open at one time. The proxy counts at each accept, before
    /// it waits for a thing: a connection is open until its client closed it. A connection with
    /// bytes from its client that the proxy did not send on yet counts as open.
    pub(crate) fn most_open(&self) -> usize {
        self.most_open.load(Ordering::SeqCst)
    }

    /// The connections whose first answer of the database the proxy holds.
    pub(crate) fn answers_held(&self) -> usize {
        self.answers_held.load(Ordering::SeqCst)
    }

    /// While `refused` is true, the proxy closes each new connection at once, so its open fails.
    pub(crate) fn refuse_new(&self, refused: bool) {
        self.refused.store(refused, Ordering::SeqCst);
    }

    /// While `held` is true, the proxy holds the answers of the database, so an open waits.
    pub(crate) fn hold_new(&self, held: bool) {
        self.held.send_replace(held);
    }
}

/// A proxy in front of the database on its own thread. Its drop stops the proxy, closes each
/// connection, and waits for the thread.
pub(crate) struct ConnectionCountingProxy {
    url: String,
    connections: Arc<Connections>,
    stop: Option<oneshot::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl ConnectionCountingProxy {
    /// A proxy in front of `database_url`.
    pub(crate) fn new(database_url: &str) -> Self {
        let config = database_url.parse::<tokio_postgres::Config>().unwrap();
        let port = config.get_ports()[0];
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let proxy_port = listener.local_addr().unwrap().port();
        let connections = Arc::new(Connections {
            accepted: AtomicUsize::new(0),
            most_open: AtomicUsize::new(0),
            answers_held: AtomicUsize::new(0),
            refused: AtomicBool::new(false),
            held: watch::Sender::new(false),
        });
        let counted = Arc::clone(&connections);
        let (stop, stopped) = oneshot::channel::<()>();
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_io()
                .build()
                .unwrap();
            runtime.block_on(async move {
                let listener = TcpListener::from_std(listener).unwrap();
                tokio::select! {
                    _ = stopped => {}
                    () = accept_each(listener, port, counted) => {}
                }
            });
        });
        let url = database_url.replacen(&format!(":{port}/"), &format!(":{proxy_port}/"), 1);
        Self {
            url,
            connections,
            stop: Some(stop),
            thread: Some(thread),
        }
    }

    /// The database URL through the proxy.
    pub(crate) fn url(&self) -> &str {
        &self.url
    }
}

impl Deref for ConnectionCountingProxy {
    type Target = Connections;

    fn deref(&self) -> &Connections {
        &self.connections
    }
}

impl Drop for ConnectionCountingProxy {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _sent = stop.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _joined = thread.join();
        }
    }
}

/// An accepted connection: a second handle of its client socket, and the mark of its end.
struct Accepted {
    client: std::net::TcpStream,
    ended: Arc<AtomicBool>,
}

impl Accepted {
    /// False when the client closed its socket before now. The check does not wait: the end of
    /// stream of a closed socket is in its receive queue after the bytes that came before it.
    fn is_open(&self) -> bool {
        if self.ended.load(Ordering::SeqCst) {
            return false;
        }
        match self.client.peek(&mut [0; 1]) {
            Ok(0) => false,
            Ok(_) => true,
            Err(error) => error.kind() == ErrorKind::WouldBlock,
        }
    }
}

async fn accept_each(listener: TcpListener, port: u16, counted: Arc<Connections>) {
    let mut accepted: Vec<Accepted> = Vec::new();
    while let Ok((client, _)) = listener.accept().await {
        counted.accepted.fetch_add(1, Ordering::SeqCst);
        if counted.refused.load(Ordering::SeqCst) {
            drop(client);
            continue;
        }
        let client = client.into_std().unwrap();
        let ended = Arc::new(AtomicBool::new(false));
        accepted.retain(Accepted::is_open);
        accepted.push(Accepted {
            client: client.try_clone().unwrap(),
            ended: Arc::clone(&ended),
        });
        counted
            .most_open
            .fetch_max(accepted.len(), Ordering::SeqCst);
        let client = TcpStream::from_std(client).unwrap();
        tokio::spawn(connect(client, port, ended, Arc::clone(&counted)));
    }
}

async fn connect(client: TcpStream, port: u16, ended: Arc<AtomicBool>, counted: Arc<Connections>) {
    let Ok(server) = TcpStream::connect(("127.0.0.1", port)).await else {
        ended.store(true, Ordering::SeqCst);
        return;
    };
    let (client_read, client_write) = client.into_split();
    let (server_read, server_write) = server.into_split();
    tokio::spawn(async move {
        forward(client_read, server_write).await;
        ended.store(true, Ordering::SeqCst);
    });
    let mut held = counted.held.subscribe();
    let _readable = server_read.readable().await;
    if *held.borrow_and_update() {
        counted.answers_held.fetch_add(1, Ordering::SeqCst);
        let _released = held.wait_for(|held| !held).await;
    }
    forward(server_read, client_write).await;
}

/// Copies one direction. When one side ends, the other side sees the end too.
async fn forward(mut from: OwnedReadHalf, mut to: OwnedWriteHalf) {
    let _copied = tokio::io::copy(&mut from, &mut to).await;
    let _shut = to.shutdown().await;
}
