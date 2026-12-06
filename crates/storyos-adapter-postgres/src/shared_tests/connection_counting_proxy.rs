//! A TCP proxy in front of the database that counts the connections that it accepted, so that a
//! test counts the connections of a pool outside the pool.

use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// The connections of a [`connection_counting_proxy`].
#[derive(Debug, Default)]
pub(crate) struct Connections {
    accepted: AtomicUsize,
    refused: AtomicBool,
}

impl Connections {
    /// The connections that the proxy accepted and sent on to the database.
    pub(crate) fn accepted(&self) -> usize {
        self.accepted.load(Ordering::SeqCst)
    }

    /// While `refused` is true, the proxy closes each new connection at once, so its open fails.
    pub(crate) fn refuse_new(&self, refused: bool) {
        self.refused.store(refused, Ordering::SeqCst);
    }
}

/// The URL of a proxy in front of `database_url`, and its connections.
pub(crate) fn connection_counting_proxy(database_url: &str) -> (String, Arc<Connections>) {
    let config = database_url.parse::<tokio_postgres::Config>().unwrap();
    let port = config.get_ports()[0];
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    let connections = Arc::new(Connections::default());
    let counted = Arc::clone(&connections);
    std::thread::spawn(move || {
        for client in listener.incoming() {
            let Ok(client) = client else { return };
            if counted.refused.load(Ordering::SeqCst) {
                let _closed = client.shutdown(Shutdown::Both);
                continue;
            }
            let Ok(server) = TcpStream::connect(("127.0.0.1", port)) else {
                return;
            };
            // The count goes up before the first byte goes on, so an open checkout sees it.
            counted.accepted.fetch_add(1, Ordering::SeqCst);
            forward(&client, &server);
            forward(&server, &client);
        }
    });
    let proxy_url = database_url.replacen(&format!(":{port}/"), &format!(":{proxy_port}/"), 1);
    (proxy_url, connections)
}

// When one side ends, the other side sees the end too.
fn forward(from: &TcpStream, to: &TcpStream) {
    let (mut from, mut to) = (from.try_clone().unwrap(), to.try_clone().unwrap());
    std::thread::spawn(move || {
        let _copied = std::io::copy(&mut from, &mut to);
        let _from = from.shutdown(Shutdown::Both);
        let _to = to.shutdown(Shutdown::Both);
    });
}
