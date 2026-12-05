//! A fake PostgreSQL server for the tests of the listener connection. It serves each connection
//! on an in-memory stream, reports each request with its time, and answers only when the test
//! tells it to. With paused time, the clock moves to the next timer when no task can run, also
//! while socket bytes are on their way. An in-memory write makes its reader ready at once.

use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};

use tokio::io::{
    AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _, DuplexStream, ReadBuf, ReadHalf,
};
use tokio::sync::{Mutex, mpsc};
use tokio::time::Instant;

use crate::connection_pool::Arrival;
use crate::connection_pool::listener_support::listener_over;
use crate::listener_connection::OpenedFuture;

/// The one statement text of `LISTEN` that the fake accepts.
const LISTEN: &[u8] = b"LISTEN storyos_work\0";
/// The one statement text of the liveness statement that the fake accepts, between the end byte
/// of the statement name and its own end byte in a `Parse` message.
const LIVENESS: &[u8] = b"\0SELECT pg_notification_queue_usage()\0";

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
    /// Send one Wake Notification and an error for the liveness statement that waits, in one
    /// write.
    FailLiveness,
}

/// Whether the fake server answers the startup message.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Startup {
    Answered,
    Silent,
}

/// Opens a listener connection to the fake server.
pub(crate) type Open = Box<dyn Fn(mpsc::UnboundedSender<Arrival>) -> OpenedFuture + Send + Sync>;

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
        self.open_over(|stream| stream)
    }

    /// As `open`, and the client stream of each connection panics at its next read after the
    /// test sets the returned flag. The panic clears the flag.
    pub(crate) fn open_panicking(&self) -> (Open, Arc<AtomicBool>) {
        let panics = Arc::new(AtomicBool::new(false));
        let armed = Arc::clone(&panics);
        let open = self.open_over(move |stream| PanicAtRead {
            stream,
            panics: Arc::clone(&armed),
        });
        (open, panics)
    }

    fn open_over<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
        &self,
        client_stream: impl Fn(DuplexStream) -> S + Send + Sync + 'static,
    ) -> Open {
        let (startup, reported, told) =
            (self.startup, self.reported.clone(), Arc::clone(&self.told));
        Box::new(move |arrivals| -> OpenedFuture {
            let (client_end, server_end) = tokio::io::duplex(/*max_buf_size*/ 4096);
            tokio::spawn(serve(
                server_end,
                startup,
                reported.clone(),
                Arc::clone(&told),
            ));
            Box::pin(listener_over(client_stream(client_end), arrivals))
        })
    }

    /// The next request and its time since the creation of the server, or `None` when no request
    /// comes in `limit`.
    pub(crate) async fn request_in(
        &mut self,
        limit: std::time::Duration,
    ) -> Option<(Request, std::time::Duration)> {
        let request = tokio::time::timeout(limit, self.requests.recv()).await;
        let request = request.ok().flatten();
        if let Some((Request::Unexpected(text), _)) = &request {
            panic!("the listener sent an unexpected request: {text}");
        }
        request.map(|(request, at)| (request, at - self.start))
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

/// An unexpected request that no test read fails the test at the end.
impl Drop for FakeServer {
    fn drop(&mut self) {
        while let Ok((request, _)) = self.requests.try_recv() {
            if let Request::Unexpected(text) = request
                && !std::thread::panicking()
            {
                panic!("the listener sent an unexpected request: {text}");
            }
        }
    }
}

/// A client stream that panics at its next read after `panics` becomes true.
struct PanicAtRead {
    stream: DuplexStream,
    panics: Arc<AtomicBool>,
}

impl AsyncRead for PanicAtRead {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        assert!(
            !self.panics.swap(false, Ordering::SeqCst),
            "the test stream panics at a read"
        );
        Pin::new(&mut self.stream).poll_read(context, buffer)
    }
}

impl AsyncWrite for PanicAtRead {
    fn poll_write(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(context, bytes)
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(context)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(context)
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
                if !b"QSX".contains(&kind) {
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
                    (Action::FailLiveness, Some(Request::Liveness)) => {
                        waits = None;
                        let error = backend(b'E', b"SERROR\0C57014\0Mcanceled\0\0");
                        [notification(), error, ready()].concat()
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

/// The request of one batch of messages up to a simple query, a `Sync`, or a `Terminate`. A
/// `Bind` is the run of the liveness statement only when it names the prepared statement.
fn classify(batch: &[Message], prepared: &mut Vec<u8>) -> Classified {
    let kinds: Vec<u8> = batch.iter().map(|(kind, _)| *kind).collect();
    // A `Parse` starts with the statement name, and a `Bind` with the portal name and then the
    // statement name, each with its end byte.
    let name = |body: &[u8]| {
        body[..body
            .iter()
            .position(|byte| *byte == 0)
            .map_or(0, |end| end + 1)]
            .to_vec()
    };
    match (kinds.as_slice(), batch) {
        (b"Q", [(_, body)]) if body.as_slice() == LISTEN => Classified::Wait(Request::Listen),
        (b"PDS", [(_, parse), ..])
            if parse.windows(LIVENESS.len()).any(|text| text == LIVENESS) =>
        {
            *prepared = name(parse);
            Classified::Prepare
        }
        (b"BES", [(_, bind), ..])
            if !prepared.is_empty() && name(&bind[name(bind).len()..]) == *prepared =>
        {
            Classified::Wait(Request::Liveness)
        }
        (b"X", _) => Classified::Ignore,
        _ => {
            let text = batch.iter().map(|(kind, body)| {
                format!("{}:{}", char::from(*kind), String::from_utf8_lossy(body))
            });
            Classified::Report(Request::Unexpected(text.collect::<Vec<_>>().join(" ")))
        }
    }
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
    backend(b'A', b"\0\0\0\x01storyos_work\0\0")
}

fn listen_answer() -> Vec<u8> {
    [backend(b'C', b"LISTEN\0"), ready()].concat()
}

/// `ParseComplete`, no parameter, and one column: its name, table 0, column number 0, type 701
/// (`double precision`), size 8, modifier -1, and the text format.
fn prepare_answer() -> Vec<u8> {
    let column =
        b"\0\x01pg_notification_queue_usage\0\0\0\0\0\0\0\0\0\x02\xbd\0\x08\xff\xff\xff\xff\0\0";
    let parameters = backend(b't', b"\0\0");
    [
        backend(b'1', b""),
        parameters,
        backend(b'T', column),
        ready(),
    ]
    .concat()
}

/// `BindComplete`, one row with `usage` in binary form, and the end of the statement.
fn liveness_answer(usage: f64) -> Vec<u8> {
    let row = [&b"\0\x01\0\0\0\x08"[..], &usage.to_be_bytes()].concat();
    let end = backend(b'C', b"SELECT 1\0");
    [backend(b'2', b""), backend(b'D', &row), end, ready()].concat()
}
