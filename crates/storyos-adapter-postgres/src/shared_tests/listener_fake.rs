//! A fake PostgreSQL server for the tests of the listener connection. It serves each connection
//! on an in-memory stream, reports each request of the client with its time, and answers only
//! when the test tells it to.
//!
//! The streams are in memory and not sockets. With paused time, the clock moves to the next timer
//! when no task can run, also while socket bytes are on their way. A write to an in-memory stream
//! makes its reader ready at once, so each time in the tests is exact.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _, DuplexStream, ReadHalf};
use tokio::sync::{Mutex, mpsc};
use tokio::time::Instant;
use tokio_postgres::{Config, NoTls};

use crate::connection_pool::{Arrival, ListenerDriver, listener_driver};
use crate::statement_cache::Client;

/// The one statement text of `LISTEN` that the fake accepts.
const LISTEN: &[u8] = b"LISTEN storyos_work\0";
/// The one statement text of the liveness statement that the fake accepts.
const LIVENESS: &[u8] = b"SELECT pg_notification_queue_usage()\0";

/// A request of the client, as the fake server reports it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Request {
    /// A new connection sent its startup message.
    Connect,
    /// `LISTEN storyos_work`.
    Listen,
    /// The run of the liveness statement. The fake answers its preparation at once.
    Liveness,
    /// The client ended the connection.
    End,
    /// A message that the listener must not send.
    Unexpected(String),
}

/// What the test tells the fake server to do on the current connection.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Action {
    /// Send one Wake Notification on `storyos_work`.
    Notify,
    /// Answer the `LISTEN` that waits.
    AnswerListen,
    /// Answer the liveness statement that waits with this use of the queue.
    AnswerLiveness(f64),
}

/// Whether the fake server answers the startup message.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Startup {
    Answered,
    Silent,
}

pub(crate) type OpenFuture =
    Pin<Box<dyn Future<Output = Result<(Client, ListenerDriver), tokio_postgres::Error>> + Send>>;
/// Opens a listener connection to the fake server.
pub(crate) type Open = Box<dyn Fn(mpsc::UnboundedSender<Arrival>) -> OpenFuture + Send + Sync>;

pub(crate) struct FakeServer {
    startup: Startup,
    reported: mpsc::UnboundedSender<(Request, Instant)>,
    requests: mpsc::UnboundedReceiver<(Request, Instant)>,
    actions: mpsc::UnboundedSender<Action>,
    told: Arc<Mutex<mpsc::UnboundedReceiver<Action>>>,
    start: Instant,
}

impl FakeServer {
    pub(crate) fn new(startup: Startup) -> Self {
        let (reported, requests) = mpsc::unbounded_channel();
        let (actions, told) = mpsc::unbounded_channel();
        Self {
            startup,
            reported,
            requests,
            actions,
            told: Arc::new(Mutex::new(told)),
            start: Instant::now(),
        }
    }

    /// Each call of the returned function opens a new connection to the fake server.
    pub(crate) fn open(&self) -> Open {
        let (startup, reported, told) =
            (self.startup, self.reported.clone(), Arc::clone(&self.told));
        Box::new(move |arrivals| -> OpenFuture {
            let (client_end, server_end) = tokio::io::duplex(/*max_buf_size*/ 4096);
            tokio::spawn(serve(
                server_end,
                startup,
                reported.clone(),
                Arc::clone(&told),
            ));
            Box::pin(async move {
                let config = Config::new().user("storyos").clone();
                let (client, connection) = config.connect_raw(client_end, NoTls).await?;
                Ok((Client::new(client), listener_driver(connection, arrivals)))
            })
        })
    }

    /// The next request and its time since the creation of the server, or `None` when no request
    /// comes in `limit`.
    pub(crate) async fn request_in(
        &mut self,
        limit: std::time::Duration,
    ) -> Option<(Request, std::time::Duration)> {
        let request = tokio::time::timeout(limit, self.requests.recv()).await;
        request
            .ok()
            .flatten()
            .map(|(request, at)| (request, at - self.start))
    }

    /// The next request and its time since the creation of the server.
    pub(crate) async fn request(&mut self) -> (Request, std::time::Duration) {
        self.request_in(std::time::Duration::from_secs(3600))
            .await
            .expect("a request of the client")
    }

    pub(crate) fn act(&self, action: Action) {
        self.actions.send(action).unwrap();
    }
}

/// One message of the client: its type and its body.
type Message = (u8, Vec<u8>);

async fn serve(
    stream: DuplexStream,
    startup: Startup,
    reported: mpsc::UnboundedSender<(Request, Instant)>,
    told: Arc<Mutex<mpsc::UnboundedReceiver<Action>>>,
) {
    let (mut reader, mut writer) = tokio::io::split(stream);
    let length = reader.read_u32().await.unwrap();
    let mut body = vec![0; usize::try_from(length).unwrap() - 4];
    reader.read_exact(&mut body).await.unwrap();
    let report = |request| reported.send((request, Instant::now())).unwrap();
    report(Request::Connect);
    if startup == Startup::Silent {
        return std::future::pending().await;
    }
    writer
        .write_all(&backend(b'R', &0_i32.to_be_bytes()))
        .await
        .unwrap();
    writer.write_all(&ready()).await.unwrap();
    let (sent, mut messages) = mpsc::unbounded_channel();
    tokio::spawn(read_messages(reader, sent));
    let mut told = told.lock().await;
    let mut batch = Vec::new();
    let mut waits = None;
    let mut prepared = Vec::new();
    loop {
        tokio::select! {
            message = messages.recv() => {
                let Some((kind, body)) = message else {
                    report(Request::End);
                    return;
                };
                batch.push((kind, body));
                if ![b'Q', b'S', b'X'].contains(&kind) {
                    continue;
                }
                match classify(&std::mem::take(&mut batch), &mut prepared) {
                    Classified::Prepare => writer.write_all(&prepare_answer()).await.unwrap(),
                    Classified::Wait(request) => {
                        waits = Some(request.clone());
                        report(request);
                    }
                    Classified::Report(request) => report(request),
                    Classified::Ignore => {}
                }
            }
            action = told.recv() => {
                let bytes = match (action.unwrap(), waits.clone()) {
                    (Action::Notify, _) => notification(),
                    (Action::AnswerListen, Some(Request::Listen)) => {
                        waits = None;
                        listen_answer()
                    }
                    (Action::AnswerLiveness(usage), Some(Request::Liveness)) => {
                        waits = None;
                        liveness_answer(usage)
                    }
                    (action, waits) => {
                        report(Request::Unexpected(format!("{action:?} with {waits:?}")));
                        continue;
                    }
                };
                writer.write_all(&bytes).await.unwrap();
            }
        }
    }
}

async fn read_messages(mut reader: ReadHalf<DuplexStream>, sent: mpsc::UnboundedSender<Message>) {
    loop {
        let Ok(kind) = reader.read_u8().await else {
            return;
        };
        let length = reader.read_u32().await.unwrap();
        let mut body = vec![0; usize::try_from(length).unwrap() - 4];
        reader.read_exact(&mut body).await.unwrap();
        if sent.send((kind, body)).is_err() {
            return;
        }
    }
}

enum Classified {
    /// The preparation of the liveness statement: the fake answers it at once.
    Prepare,
    /// A request that waits for the answer that the test gives.
    Wait(Request),
    /// A request with no answer.
    Report(Request),
    /// The `Terminate` message before the end of the connection, which reports `End`.
    Ignore,
}

/// The request of one batch of messages up to a simple query, a `Sync`, or a `Terminate`.
fn classify(batch: &[Message], prepared: &mut Vec<u8>) -> Classified {
    let kinds: Vec<u8> = batch.iter().map(|(kind, _)| *kind).collect();
    match (kinds.as_slice(), batch) {
        (b"Q", [(_, body)]) if body.as_slice() == LISTEN => Classified::Wait(Request::Listen),
        (b"PDS", [(_, parse), ..]) if statement_text(parse) == Some(LIVENESS) => {
            *prepared = name(parse).to_vec();
            Classified::Prepare
        }
        (b"BES", [(_, bind), ..])
            if !prepared.is_empty() && bind_statement(bind) == prepared.as_slice() =>
        {
            Classified::Wait(Request::Liveness)
        }
        (b"X", _) => Classified::Ignore,
        _ => Classified::Report(unexpected(batch)),
    }
}

fn unexpected(batch: &[Message]) -> Request {
    let text = batch
        .iter()
        .map(|(kind, body)| format!("{}:{}", char::from(*kind), String::from_utf8_lossy(body)))
        .collect::<Vec<_>>()
        .join(" ");
    Request::Unexpected(text)
}

/// The name of a `Parse` message, with its end byte.
fn name(parse: &[u8]) -> &[u8] {
    let end = parse
        .iter()
        .position(|byte| *byte == 0)
        .map_or(0, |end| end + 1);
    &parse[..end]
}

/// The statement text of a `Parse` message, with its end byte.
fn statement_text(parse: &[u8]) -> Option<&[u8]> {
    let rest = &parse[name(parse).len()..];
    let end = rest.iter().position(|byte| *byte == 0)?;
    Some(&rest[..=end])
}

/// The statement name of a `Bind` message (after the portal name), with its end byte.
fn bind_statement(bind: &[u8]) -> &[u8] {
    let rest = &bind[name(bind).len()..];
    name(rest)
}

/// One message of the server with its type and length.
fn backend(kind: u8, body: &[u8]) -> Vec<u8> {
    let length = u32::try_from(body.len() + 4).unwrap();
    [&[kind][..], &length.to_be_bytes(), body].concat()
}

fn ready() -> Vec<u8> {
    backend(b'Z', b"I")
}

fn notification() -> Vec<u8> {
    backend(
        b'A',
        &[&1_i32.to_be_bytes()[..], b"storyos_work\0\0"].concat(),
    )
}

fn listen_answer() -> Vec<u8> {
    [backend(b'C', b"LISTEN\0"), ready()].concat()
}

/// `ParseComplete`, no parameter, and one `double precision` column (type 701).
fn prepare_answer() -> Vec<u8> {
    let column = [
        &b"pg_notification_queue_usage\0"[..],
        &0_i32.to_be_bytes(),
        &0_i16.to_be_bytes(),
        &701_i32.to_be_bytes(),
        &8_i16.to_be_bytes(),
        &(-1_i32).to_be_bytes(),
        &0_i16.to_be_bytes(),
    ]
    .concat();
    [
        backend(b'1', b""),
        backend(b't', &0_i16.to_be_bytes()),
        backend(b'T', &[&1_i16.to_be_bytes()[..], &column].concat()),
        ready(),
    ]
    .concat()
}

/// `BindComplete`, one row with `usage` in binary form, and the end of the statement.
fn liveness_answer(usage: f64) -> Vec<u8> {
    let row = [
        &1_i16.to_be_bytes()[..],
        &8_i32.to_be_bytes(),
        &usage.to_be_bytes(),
    ]
    .concat();
    [
        backend(b'2', b""),
        backend(b'D', &row),
        backend(b'C', b"SELECT 1\0"),
        ready(),
    ]
    .concat()
}
