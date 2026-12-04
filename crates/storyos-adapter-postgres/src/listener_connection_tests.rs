//! The listener connection with a real database: the signals, the loss and the new session, the
//! liveness statement, the end of the driver, and the listen command.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::mpsc;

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

/// The statements of the sessions of the listener connection: the last statement of each.
async fn listener_statements(admin: &Client) -> Vec<String> {
    let rows = admin
        .query(
            "SELECT query FROM pg_stat_activity WHERE application_name = $1",
            &[&LISTENER_NAME],
        )
        .await
        .unwrap();
    rows.iter().map(|row| row.get(/*idx*/ 0)).collect()
}

/// The kind of a signal, without its time.
fn kind(signal: Option<WakeSignal>) -> &'static str {
    match signal {
        Some(WakeSignal::ListenCompleted { .. }) => "listen_completed",
        Some(WakeSignal::Notification { .. }) => "notification",
        None => "closed",
    }
}

/// A listener on `storyos_work` that keeps each signal and each event.
fn listener(
    liveness: Option<Duration>,
) -> (
    tokio::task::JoinHandle<()>,
    mpsc::UnboundedReceiver<WakeSignal>,
    Arc<Mutex<Vec<ListenerEvent>>>,
) {
    let (signals, wake) = mpsc::unbounded_channel();
    let channels = vec![ListenerChannel {
        channel: WakeChannel::Work,
        signals: Signals::Each(signals),
    }];
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&events);
    let event = move |event| recorded.lock().unwrap().push(event);
    let listener = tokio::spawn(keep(listener_url(), channels, liveness, event));
    (listener, wake, events)
}

/// ADR 0112 section 3: after the end of its session, the listener opens a new connection, completes
/// `LISTEN`, and gives the signal of a completed `LISTEN`. A later Wake Notification arrives. The
/// events record the loss and each completed `LISTEN`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listener_listens_again_after_the_end_of_its_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let (listener, mut wake, events) = listener(None);

    let first = kind(wake.recv().await);
    let ended: i64 = admin
        .query_one(
            "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
              WHERE application_name = $1",
            &[&LISTENER_NAME],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let again = kind(wake.recv().await);
    admin.batch_execute("NOTIFY storyos_work").await.unwrap();
    let notified = kind(wake.recv().await);
    listener.abort();

    let events = events.lock().unwrap().clone();
    assert_eq!(
        (first, ended, again, notified, events),
        (
            "listen_completed",
            1,
            "listen_completed",
            "notification",
            vec![
                ListenerEvent::Listens,
                ListenerEvent::Lost(Loss::ConnectionClosed),
                ListenerEvent::Listens
            ]
        )
    );
}

/// ADR 0112 section 3: the listener sends the liveness statement at each interval, and with no
/// interval it sends nothing after `LISTEN`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listener_sends_the_liveness_statement_only_with_an_interval() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let mut statements = Vec::new();
    for liveness in [Some(Duration::from_millis(100)), None] {
        let (listener, mut wake, _events) = listener(liveness);
        wake.recv().await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        statements.push(listener_statements(&admin).await);
        listener.abort();
        while !listener_statements(&admin).await.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    assert_eq!(
        statements,
        [
            ["SELECT pg_notification_queue_usage()"],
            ["LISTEN storyos_work"]
        ]
    );
}

/// The drop of the driver closes the socket of the listener connection, also while its client
/// stays.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_drop_of_the_listener_driver_ends_its_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let (arrivals, mut arrived) = mpsc::unbounded_channel();
    let (client, driver) = crate::connection_pool::listener(&listener_url(), arrivals)
        .await
        .unwrap();
    let open = listener_statements(&admin).await.len();

    drop(driver);
    let arrivals_ended = arrived.recv().await.is_none();
    while !listener_statements(&admin).await.is_empty() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    assert_eq!((open, arrivals_ended, client.is_closed()), (1, true, true));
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
