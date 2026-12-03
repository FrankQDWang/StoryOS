//! A TCP proxy that counts the client messages of the database protocol, to measure round trips
//! and waits.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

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

/// The state of one connection: for each Sync or simple Query that has no ReadyForQuery yet,
/// whether it is a round trip.
type Unanswered = Arc<Mutex<VecDeque<bool>>>;

/// A TCP proxy in front of the database that counts the client messages of its connections.
pub(crate) fn message_counting_proxy(database_url: &str) -> (String, Arc<Mutex<SentMessages>>) {
    let config = database_url.parse::<tokio_postgres::Config>().unwrap();
    let port = config.get_ports()[0];
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    let messages = Arc::new(Mutex::new(SentMessages::default()));
    let counted = Arc::clone(&messages);
    std::thread::spawn(move || {
        for client in listener.incoming() {
            let (Ok(mut client), Ok(mut server)) =
                (client, TcpStream::connect(("127.0.0.1", port)))
            else {
                return;
            };
            let (mut client_read, mut server_write) =
                (client.try_clone().unwrap(), server.try_clone().unwrap());
            let counted = Arc::clone(&counted);
            let unanswered = Unanswered::default();
            let answered = Arc::clone(&unanswered);
            std::thread::spawn(move || {
                count_and_forward(&mut client_read, &mut server_write, &counted, &unanswered);
                close_both(&client_read, &server_write);
            });
            std::thread::spawn(move || {
                forward_answers(&mut server, &mut client, &answered);
                close_both(&server, &client);
            });
        }
    });
    let proxy_url = database_url.replacen(&format!(":{port}/"), &format!(":{proxy_port}/"), 1);
    (proxy_url, messages)
}

// When one side ends, the other side sees the end too.
fn close_both(first: &TcpStream, second: &TcpStream) {
    let _first = first.shutdown(Shutdown::Both);
    let _second = second.shutdown(Shutdown::Both);
}

// The count goes up before the message goes on, so a client that has its answer sees the count.
fn count_and_forward(
    client: &mut TcpStream,
    server: &mut TcpStream,
    messages: &Mutex<SentMessages>,
    unanswered: &Mutex<VecDeque<bool>>,
) {
    // An SSLRequest can come before the startup message; neither has a type byte.
    loop {
        let mut header = [0; 4];
        let Some(body) = read_message(client, &mut header, 0) else {
            return;
        };
        if server.write_all(&[&header[..], &body].concat()).is_err() {
            return;
        }
        if body.get(..4) != Some(&SSL_REQUEST[..]) {
            break;
        }
    }
    let mut previous = 0;
    loop {
        let mut header = [0; 5];
        let Some(body) = read_message(client, &mut header, 0) else {
            return;
        };
        if let (Ok(mut counts), Ok(mut unanswered)) = (messages.lock(), unanswered.lock()) {
            let mut round_trip = |counts: &mut SentMessages| {
                counts.round_trips += 1;
                if !unanswered.contains(&true) {
                    counts.waits += 1;
                }
                unanswered.push_back(true);
            };
            match header[0] {
                b'Q' => {
                    counts.simple_queries += 1;
                    round_trip(&mut counts);
                }
                b'S' if previous == b'C' => unanswered.push_back(false),
                b'S' => round_trip(&mut counts),
                b'P' => counts.parsed.push(parsed_text(&body)),
                b'E' => counts.executes += 1,
                _ => {}
            }
        }
        previous = header[0];
        if server.write_all(&[&header[..], &body].concat()).is_err() {
            return;
        }
    }
}

// The statement name comes first, then the text; each ends with a zero byte.
fn parsed_text(body: &[u8]) -> String {
    let mut parts = body.split(|byte| *byte == 0);
    let _name = parts.next();
    String::from_utf8_lossy(parts.next().unwrap_or_default()).into_owned()
}

// A ReadyForQuery ends the answer of the oldest unanswered Sync or simple Query. The proxy holds
// it for a moment, so that a request that the client sent before it read this answer arrives
// first and counts as no wait.
fn forward_answers(
    server: &mut TcpStream,
    client: &mut TcpStream,
    unanswered: &Mutex<VecDeque<bool>>,
) {
    // The answer to an SSLRequest is one byte. No other first message of the database starts
    // with `N` or `S`.
    let mut first = [0; 1];
    if server.read_exact(&mut first).is_err() || client.write_all(&first).is_err() {
        return;
    }
    let mut pending = (!matches!(first[0], b'N' | b'S')).then_some(first[0]);
    loop {
        let mut header = [0; 5];
        let start = match pending.take() {
            Some(kind) => {
                header[0] = kind;
                1
            }
            None => 0,
        };
        let Some(body) = read_message(server, &mut header, start) else {
            return;
        };
        if header[0] == b'Z' {
            std::thread::sleep(Duration::from_millis(/*millis*/ 2));
            if let Ok(mut unanswered) = unanswered.lock() {
                unanswered.pop_front();
            }
        }
        // The first byte of the first message went to the client already.
        if client
            .write_all(&[&header[start..], &body].concat())
            .is_err()
        {
            return;
        }
    }
}

// One message whose header bytes before `start` the caller already has.
fn read_message(from: &mut TcpStream, header: &mut [u8], start: usize) -> Option<Vec<u8>> {
    from.read_exact(&mut header[start..]).ok()?;
    let length = u32::from_be_bytes(header[header.len() - 4..].try_into().ok()?);
    let mut body = vec![0; usize::try_from(length).ok()? - 4];
    from.read_exact(&mut body).ok()?;
    Some(body)
}
