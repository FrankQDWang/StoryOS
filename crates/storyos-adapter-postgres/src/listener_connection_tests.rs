//! The listener connection: with a real database, the signals, the loss and the new session, and
//! the listen command; with a fake server and paused time, each time limit and each concurrent
//! path.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::DuplexStream;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::statement_cache::Client;

/// The application name that the tests give to the listener connection, so that the admin
/// connection finds only that session.
const LISTENER_NAME: &str = "storyos_listener_test";

fn listener_url() -> String {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let separator = if runtime_url.contains('?') { '&' } else { '?' };
    format!("{runtime_url}{separator}application_name={LISTENER_NAME}")
}

/// The kind of a signal, without its time: the channel of a Wake Notification.
fn kind(signal: Option<WakeSignal>) -> &'static str {
    match signal {
        Some(WakeSignal::ListenCompleted { .. }) => "listen_completed",
        Some(WakeSignal::Notification { channel, .. }) => channel.name(),
        None => "closed",
    }
}

/// A listener on `storyos_work` that keeps each signal and each event.
fn listener(
    open: Open,
    liveness: Option<Duration>,
) -> (
    tokio::task::JoinHandle<()>,
    mpsc::UnboundedReceiver<WakeSignal>,
    Arc<Mutex<Vec<ListenerEvent>>>,
) {
    let (channels, wake) = work_channel();
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&events);
    let event = move |event| recorded.lock().unwrap().push(event);
    let listener = tokio::spawn(keep(open, channels, liveness, event));
    (listener, wake, events)
}

/// Opens a listener connection to the test database.
fn open_database(url: String) -> Open {
    Box::new(move |arrivals| {
        let url = url.clone();
        Box::pin(async move { crate::connection_pool::listener(&url, arrivals).await })
    })
}

/// Opens a listener connection that gives each notification to its sender.
type Open = Box<dyn Fn(mpsc::UnboundedSender<Arrival>) -> OpenFuture + Send + Sync>;
type OpenFuture = Pin<Box<dyn Future<Output = Opened> + Send>>;

/// ADR 0112 section 3, with two connections: the listener gives a signal for a Wake Notification
/// on its channel after the commit, and none for a transaction that rolls back. After the end of
/// its session, it opens a new connection, completes `LISTEN`, gives the signal of a completed
/// `LISTEN`, and gets a later Wake Notification. The events record the loss and each `LISTEN`.
/// The signals come in order, so a signal of the rollback would show before the second `LISTEN`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listener_gives_each_committed_notification_and_listens_again_after_a_loss() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let (listener, mut wake, events) = listener(open_database(listener_url()), None);

    let mut signals = vec![kind(wake.recv().await)];
    let rolled_back = "BEGIN; NOTIFY storyos_work; ROLLBACK";
    admin.batch_execute(rolled_back).await.unwrap();
    admin.batch_execute("NOTIFY storyos_work").await.unwrap();
    signals.push(kind(wake.recv().await));
    let ended: i64 = admin
        .query_one(
            "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
              WHERE application_name = $1",
            &[&LISTENER_NAME],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    signals.push(kind(wake.recv().await));
    admin.batch_execute("NOTIFY storyos_work").await.unwrap();
    signals.push(kind(wake.recv().await));
    listener.abort();

    let events = events.lock().unwrap().clone();
    assert_eq!(
        (signals, ended, events),
        (
            vec![
                "listen_completed",
                "storyos_work",
                "listen_completed",
                "storyos_work"
            ],
            1,
            vec![
                ListenerEvent::Listens,
                ListenerEvent::Lost(Loss::ConnectionClosed),
                ListenerEvent::Listens
            ]
        )
    );
}

/// What the fake server does after it reads the startup message.
#[derive(Clone, Copy, PartialEq)]
enum Script {
    /// It answers nothing.
    Silent,
    /// It completes the startup and answers no statement.
    Startup,
    /// It completes the startup and answers each `LISTEN`.
    Listen,
}

/// A fake PostgreSQL server for one connection. It gives the type of each message after the
/// startup to `received` (except an answered `LISTEN`), and `0` at the end of the connection.
/// After the first message that is not a simple query, it sends one Wake Notification on
/// `storyos_work`, and it never answers that message.
///
/// The connection is an in-memory stream and not a socket. With paused time, the clock moves to
/// the next timer when no task can run, also while socket bytes are on their way. A write to an
/// in-memory stream makes its reader ready at once, so each time in the tests is exact.
struct FakeServer {
    /// Opens the listener connection to the server one time. A second attempt never ends.
    open: Open,
    received: mpsc::UnboundedReceiver<u8>,
}

const READY: &[u8] = b"Z\0\0\0\x05I";
const NOTIFICATION: &[u8] = b"A\0\0\0\x16\0\0\0\x01storyos_work\0\0";

fn fake_server(script: Script) -> FakeServer {
    let (client_end, mut stream) = tokio::io::duplex(/*max_buf_size*/ 4096);
    let client_end = Mutex::new(Some(client_end));
    let open = move |arrivals| -> OpenFuture {
        let client_end = client_end.lock().unwrap().take();
        Box::pin(async move {
            match client_end {
                Some(client_end) => {
                    crate::connection_pool::listener_over(client_end, arrivals).await
                }
                None => std::future::pending().await,
            }
        })
    };
    let (sent, received) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let length = stream.read_u32().await.unwrap();
        let mut startup = vec![0; usize::try_from(length).unwrap() - 4];
        stream.read_exact(&mut startup).await.unwrap();
        if script == Script::Silent {
            return std::future::pending().await;
        }
        stream.write_all(b"R\0\0\0\x08\0\0\0\0").await.unwrap();
        stream.write_all(READY).await.unwrap();
        let mut notified = false;
        while let Some(kind) = message(&mut stream).await {
            if kind == b'Q' && script == Script::Listen {
                stream.write_all(b"C\0\0\0\x0bLISTEN\0").await.unwrap();
                stream.write_all(READY).await.unwrap();
                continue;
            }
            sent.send(kind).unwrap();
            if kind != b'Q' && !notified {
                notified = true;
                stream.write_all(NOTIFICATION).await.unwrap();
            }
        }
        sent.send(0).unwrap();
    });
    FakeServer {
        open: Box::new(open),
        received,
    }
}

/// The type of the next message of the client, or `None` at the end of the connection.
async fn message(stream: &mut DuplexStream) -> Option<u8> {
    let kind = stream.read_u8().await.ok()?;
    let length = stream.read_u32().await.ok()?;
    let mut body = vec![0; usize::try_from(length).ok()? - 4];
    stream.read_exact(&mut body).await.ok()?;
    Some(kind)
}

fn work_channel() -> (Vec<ListenerChannel>, mpsc::UnboundedReceiver<WakeSignal>) {
    let (signals, wake) = mpsc::unbounded_channel();
    let channel = ListenerChannel {
        channel: WakeChannel::Work,
        signals: Signals::Each(signals),
    };
    (vec![channel], wake)
}

/// A connect with no answer in 10 seconds is a loss.
#[tokio::test(start_paused = true)]
async fn a_connect_with_no_answer_in_10_seconds_is_a_loss() {
    let server = fake_server(Script::Silent);
    let start = Instant::now();

    let loss = session(&server.open, &[], None, &mut |_| {}).await;

    assert_eq!(
        (loss, start.elapsed()),
        (Loss::ConnectFailed, Duration::from_secs(10))
    );
}

/// A `LISTEN` with no answer in 10 seconds is a loss.
#[tokio::test(start_paused = true)]
async fn a_listen_with_no_answer_in_10_seconds_is_a_loss() {
    let mut server = fake_server(Script::Startup);
    let (channels, _wake) = work_channel();
    let start = Instant::now();

    let loss = session(&server.open, &channels, None, &mut |_| {}).await;

    assert_eq!(
        (loss, start.elapsed(), server.received.recv().await),
        (Loss::ListenFailed, Duration::from_secs(10), Some(b'Q'))
    );
}

/// A Wake Notification that arrives while the liveness statement waits gives its signal at once.
/// The statement with no answer is a loss after 10 seconds.
#[tokio::test(start_paused = true)]
async fn a_notification_arrives_while_the_liveness_statement_waits() {
    let mut server = fake_server(Script::Listen);
    let (channels, mut wake) = work_channel();
    let mut events = Vec::new();
    let start = Instant::now();
    let loss = session(
        &server.open,
        &channels,
        Some(LIVENESS_INTERVAL),
        &mut |event| events.push(event),
    )
    .await;
    let ended = start.elapsed();
    let mut signals = Vec::new();
    while let Ok(signal) = wake.try_recv() {
        signals.push(kind(Some(signal)));
    }

    assert_eq!(
        (loss, ended, events, signals, server.received.recv().await),
        (
            Loss::LivenessTimeout,
            Duration::from_secs(40),
            vec![ListenerEvent::Listens],
            vec!["listen_completed", "storyos_work"],
            Some(b'P')
        )
    );
}

/// The listener sends the liveness statement 30 seconds after `LISTEN` with an interval, and with
/// no interval it sends no statement.
#[tokio::test(start_paused = true)]
async fn the_listener_sends_the_liveness_statement_only_with_an_interval() {
    let mut first = Vec::new();
    for liveness in [Some(LIVENESS_INTERVAL), None] {
        let mut server = fake_server(Script::Listen);
        let (listener, mut wake, _events) = listener(server.open, liveness);
        wake.recv().await;
        let start = Instant::now();
        let statement = tokio::time::timeout(Duration::from_secs(95), server.received.recv());
        first.push(statement.await.ok().map(|kind| (kind, start.elapsed())));
        listener.abort();
    }

    assert_eq!(first, [Some((Some(b'P'), Duration::from_secs(30))), None]);
}

/// The drop of the driver closes the listener connection, also while its client
/// stays.
#[tokio::test(start_paused = true)]
async fn the_drop_of_the_listener_driver_closes_its_connection() {
    let mut server = fake_server(Script::Startup);
    let (arrivals, mut arrived) = mpsc::unbounded_channel();
    let (_client, driver) = (server.open)(arrivals).await.unwrap();

    drop(driver);
    let closed = tokio::time::timeout(Duration::from_secs(10), server.received.recv()).await;

    assert_eq!((closed, arrived.recv().await), (Ok(Some(0)), None));
}

/// ADR 0112 section 3: a liveness statement with no answer in 10 seconds is a loss.
#[tokio::test(start_paused = true)]
async fn a_liveness_statement_with_no_answer_in_10_seconds_is_a_loss() {
    let start = tokio::time::Instant::now();

    let answer = answer_in_time(std::future::pending::<Result<f64, ()>>()).await;

    assert_eq!(
        (answer, start.elapsed()),
        (Err(Loss::LivenessTimeout), Duration::from_secs(10))
    );
}

/// ADR 0112 section 3: each measured use of the notification queue above 0.1 gives an event.
#[test]
fn each_queue_use_above_0_1_gives_an_event() {
    let events: Vec<_> = [0.0, 0.1, 0.1004, 0.5]
        .into_iter()
        .map(queue_use_event)
        .collect();

    assert_eq!(
        events,
        [
            None,
            None,
            Some(ListenerEvent::QueueUseHigh(0.1004)),
            Some(ListenerEvent::QueueUseHigh(0.5))
        ]
    );
}

/// The lines of the listen command until its first line and `count` Wake Notifications.
async fn listen_lines(admin: &Client, liveness: Liveness, count: usize) -> Vec<String> {
    let url = listener_url();
    let (printed, mut lines) = mpsc::unbounded_channel();
    let command = listen_command(&url, Duration::from_secs(600), liveness, move |line| {
        printed.send(line).unwrap();
    });
    let driver = async {
        let mut received = vec![lines.recv().await.unwrap()];
        for _ in 0..count {
            admin.batch_execute("NOTIFY storyos_work").await.unwrap();
        }
        for _ in 0..count {
            received.push(lines.recv().await.unwrap());
        }
        received
    };
    tokio::select! {
        () = command => unreachable!("the command listens for 600 seconds"),
        received = driver => received,
    }
}

/// The shape of a line of the listen command: each digit of the arrival time is `0`, and the use
/// of the notification queue, when the line has it, is a number.
fn shape(line: &str) -> (String, Option<bool>) {
    let (head, usage) = line
        .split_once(" queue_usage=")
        .map_or((line, None), |(head, usage)| (head, Some(usage)));
    let digits = head.chars().map(|character| match character {
        '0'..='9' => '0',
        other => other,
    });
    (
        digits.collect(),
        usage.map(|usage| usage.parse::<f64>().is_ok()),
    )
}

/// The listen command gives one line for the completed `LISTEN` and one line for each of 100 Wake
/// Notifications in separate transactions, with and without the liveness statement. Each line of
/// a Wake Notification has the use of the queue.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listen_command_prints_one_line_for_each_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let mut shapes = Vec::new();
    for liveness in [Liveness::Statements, Liveness::NoStatement] {
        let lines = listen_lines(&admin, liveness, 100).await;
        let mut counted: Vec<((String, Option<bool>), usize)> = Vec::new();
        for line in &lines {
            match counted.last_mut() {
                Some((last, count)) if *last == shape(line) => *count += 1,
                _ => counted.push((shape(line), 1)),
            }
        }
        shapes.push(counted);
    }

    let at = "at=0000-00-00T00:00:00.000Z";
    let lines = vec![
        ((format!("listen_completed {at}"), None), 1),
        ((format!("wake_notification {at}"), Some(true)), 100),
    ];
    assert_eq!(shapes, [lines.clone(), lines]);
}
