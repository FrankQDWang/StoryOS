//! A TCP proxy that counts the client messages of the database protocol, to measure round trips
//! and waits.

use std::collections::VecDeque;
use std::io::ErrorKind;
use std::sync::{Arc, Mutex};

use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

const SSL_REQUEST: [u8; 4] = 80_877_103_u32.to_be_bytes();

/// The client messages that went through a [`message_counting_proxy`]. A round trip is a Sync or
/// a simple Query, which wait for an answer. The Sync after the Close of a dropped statement waits
/// for nothing, so it is no round trip. One Execute runs one statement; one simple Query can run
/// more than one.
///
/// A wait is a round trip that the client sends when the database answered each earlier round
/// trip: the client read an answer before it sent this request. Requests that the client sends
/// together, with no read of an answer between them, are one wait.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct SentMessages {
    pub(crate) round_trips: usize,
    pub(crate) waits: usize,
    pub(crate) simple_queries: usize,
    /// The text of each Parse, in order: each statement that is new on its connection.
    pub(crate) parsed: Vec<String>,
    pub(crate) executes: usize,
}

/// A TCP proxy in front of the database that counts the client messages of its connections.
pub(crate) fn message_counting_proxy(database_url: &str) -> (String, Arc<Mutex<SentMessages>>) {
    let config = database_url.parse::<tokio_postgres::Config>().unwrap();
    let port = config.get_ports()[0];
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    let messages = Arc::new(Mutex::new(SentMessages::default()));
    let counted = Arc::clone(&messages);
    // The proxy has its own runtime, so it does not depend on the runtime of the test.
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .build()
            .unwrap();
        runtime.block_on(async move {
            let listener = TcpListener::from_std(listener).unwrap();
            while let Ok((client, _)) = listener.accept().await {
                let Ok(server) = TcpStream::connect(("127.0.0.1", port)).await else {
                    return;
                };
                tokio::spawn(forward(client, server, Arc::clone(&counted)));
            }
        });
    });
    let proxy_url = database_url.replacen(&format!(":{port}/"), &format!(":{proxy_port}/"), 1);
    (proxy_url, messages)
}

/// The state of one connection of the proxy.
#[derive(Default)]
struct Connection {
    /// The bytes that the proxy read from each side and did not forward yet.
    from_client: Vec<u8>,
    from_server: Vec<u8>,
    /// Whether the client sent its startup message. The messages before it have no type byte.
    started: bool,
    /// Whether the database owes the one-byte answer of an SSLRequest.
    ssl_answer: bool,
    /// The type of the last client message.
    previous: u8,
    /// For each Sync or simple Query that has no ReadyForQuery yet: whether it is a round trip.
    unanswered: VecDeque<bool>,
}

/// Forwards the messages of one connection in both directions and counts the client messages.
///
/// The proxy reads the database first and the client second, and it reads the rest of a client
/// message that is there in part. Thus each client message that the client started to send
/// before an answer came is counted before that answer. The client sent such a message before it
/// read the answer, so the message is no wait.
///
/// The count does not depend on the order in which threads run, or on how the socket delivers
/// the bytes of one write. It depends only on the writes of the client: the futures of one
/// `tokio::join!` queue their requests in one poll of the task, and the connection task of
/// `tokio-postgres` writes each queued request before it flushes. So each request of a group
/// starts to arrive before the database can answer the first one.
async fn forward(mut client: TcpStream, mut server: TcpStream, messages: Arc<Mutex<SentMessages>>) {
    let mut connection = Connection::default();
    loop {
        let ready = tokio::select! {
            ready = client.readable() => ready,
            ready = server.readable() => ready,
        };
        if ready.is_err()
            || !read_available(&server, &mut connection.from_server)
            || !read_available(&client, &mut connection.from_client)
        {
            return;
        }
        let mut to_server = connection.client_messages(&messages);
        while !connection.from_client.is_empty() {
            if client.readable().await.is_err()
                || !read_available(&client, &mut connection.from_client)
            {
                return;
            }
            to_server.extend(connection.client_messages(&messages));
        }
        let to_client = connection.server_messages();
        if server.write_all(&to_server).await.is_err()
            || client.write_all(&to_client).await.is_err()
        {
            return;
        }
    }
}

/// Adds each byte that `stream` has now to `into`. Gives false when the stream ended.
fn read_available(stream: &TcpStream, into: &mut Vec<u8>) -> bool {
    let mut chunk = [0; 8192];
    loop {
        match stream.try_read(&mut chunk) {
            Ok(0) => return false,
            Ok(read) => into.extend_from_slice(&chunk[..read]),
            Err(error) if error.kind() == ErrorKind::WouldBlock => return true,
            Err(_) => return false,
        }
    }
}

impl Connection {
    /// Counts each whole client message and gives their bytes.
    fn client_messages(&mut self, messages: &Mutex<SentMessages>) -> Vec<u8> {
        let mut sent = Vec::new();
        // An SSLRequest can come before the startup message; neither has a type byte.
        while let Some(message) = next_message(&mut self.from_client, self.started) {
            if !self.started {
                if message.get(4..8) == Some(&SSL_REQUEST[..]) {
                    self.ssl_answer = true;
                } else {
                    self.started = true;
                }
            } else if let Ok(mut counts) = messages.lock() {
                self.count(&mut counts, message[0], &message[5..]);
            }
            sent.extend_from_slice(&message);
        }
        sent
    }

    fn count(&mut self, counts: &mut SentMessages, kind: u8, body: &[u8]) {
        let unanswered = &mut self.unanswered;
        let mut round_trip = |counts: &mut SentMessages| {
            counts.round_trips += 1;
            if !unanswered.contains(&true) {
                counts.waits += 1;
            }
            unanswered.push_back(true);
        };
        match kind {
            b'Q' => {
                counts.simple_queries += 1;
                round_trip(counts);
            }
            b'S' if self.previous == b'C' => unanswered.push_back(false),
            b'S' => round_trip(counts),
            b'P' => counts.parsed.push(parsed_text(body)),
            b'E' => counts.executes += 1,
            _ => {}
        }
        self.previous = kind;
    }

    /// Gives the bytes of each whole message of the database. A ReadyForQuery ends the answer of
    /// the oldest unanswered Sync or simple Query.
    fn server_messages(&mut self) -> Vec<u8> {
        let mut sent = Vec::new();
        // The answer to an SSLRequest is one byte.
        if self.ssl_answer && !self.from_server.is_empty() {
            self.ssl_answer = false;
            sent.push(self.from_server.remove(0));
        }
        while let Some(message) = next_message(&mut self.from_server, true) {
            if message[0] == b'Z' {
                self.unanswered.pop_front();
            }
            sent.extend_from_slice(&message);
        }
        sent
    }
}

/// Removes the first whole message from `buffer` and gives it, with its type byte when `typed`.
fn next_message(buffer: &mut Vec<u8>, typed: bool) -> Option<Vec<u8>> {
    let start = usize::from(typed);
    let length = u32::from_be_bytes(buffer.get(start..start + 4)?.try_into().ok()?);
    let end = start + usize::try_from(length).ok()?;
    (buffer.len() >= end).then(|| buffer.drain(..end).collect())
}

// The statement name comes first, then the text; each ends with a zero byte.
fn parsed_text(body: &[u8]) -> String {
    let mut parts = body.split(|byte| *byte == 0);
    let _name = parts.next();
    String::from_utf8_lossy(parts.next().unwrap_or_default()).into_owned()
}
