//! A TCP proxy in front of the database that counts the connections that it accepted and the
//! most connections that were open at one time, so that a test counts the connections of a pool
//! outside the pool.

use std::ops::Deref;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread::JoinHandle;

use tokio::io::AsyncWriteExt as _;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

/// The connections of a [`ConnectionCountingProxy`].
#[derive(Debug, Default)]
pub(crate) struct Connections {
    accepted: AtomicUsize,
    open: AtomicUsize,
    most_open: AtomicUsize,
    refused: AtomicBool,
}

impl Connections {
    /// The connections that the proxy accepted and sent on to the database.
    pub(crate) fn accepted(&self) -> usize {
        self.accepted.load(Ordering::SeqCst)
    }

    /// The most connections that were open at one time. A connection is open from its accept
    /// until its client closes it.
    pub(crate) fn most_open(&self) -> usize {
        self.most_open.load(Ordering::SeqCst)
    }

    /// While `refused` is true, the proxy closes each new connection at once, so its open fails.
    pub(crate) fn refuse_new(&self, refused: bool) {
        self.refused.store(refused, Ordering::SeqCst);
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
        let connections = Arc::new(Connections::default());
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

async fn accept_each(listener: TcpListener, port: u16, counted: Arc<Connections>) {
    while let Ok((client, _)) = listener.accept().await {
        if counted.refused.load(Ordering::SeqCst) {
            drop(client);
            continue;
        }
        let Ok(server) = TcpStream::connect(("127.0.0.1", port)).await else {
            return;
        };
        // A client that closed its connection before this one came closed it before this
        // accept, so the task of that connection runs before this count.
        tokio::task::yield_now().await;
        counted.accepted.fetch_add(1, Ordering::SeqCst);
        let open = counted.open.fetch_add(1, Ordering::SeqCst) + 1;
        counted.most_open.fetch_max(open, Ordering::SeqCst);
        let (client_read, client_write) = client.into_split();
        let (server_read, server_write) = server.into_split();
        tokio::spawn(forward(
            client_read,
            server_write,
            Some(Arc::clone(&counted)),
        ));
        tokio::spawn(forward(server_read, client_write, None));
    }
}

/// Copies one direction. When one side ends, the other side sees the end too. The end of the
/// client side closes the connection for the count.
async fn forward(
    mut from: OwnedReadHalf,
    mut to: OwnedWriteHalf,
    counted: Option<Arc<Connections>>,
) {
    let _copied = tokio::io::copy(&mut from, &mut to).await;
    if let Some(counted) = counted {
        counted.open.fetch_sub(1, Ordering::SeqCst);
    }
    let _shut = to.shutdown().await;
}
