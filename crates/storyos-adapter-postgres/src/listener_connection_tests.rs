//! The listener connection with a real database: the signals, the loss and the new session, and
//! the listen command. Test prefix lead `3f`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::statement_cache::Client;

/// The application name that the tests give to the listener connection, so that the admin
/// connection ends only that session.
const LISTENER_NAME: &str = "storyos_listener_test";

fn listener_url() -> String {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let separator = if runtime_url.contains('?') { '&' } else { '?' };
    format!("{runtime_url}{separator}application_name={LISTENER_NAME}")
}

/// The diagnostic lines of the test, in memory. The test output gets none.
#[derive(Clone, Default)]
struct Lines(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Lines {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Lines {
    /// The message and the reason of each event.
    fn events(&self) -> Vec<(String, Option<String>)> {
        let bytes = self.0.lock().unwrap().clone();
        let text = String::from_utf8(bytes).unwrap();
        let event = |line: &str| {
            let fields = serde_json::from_str::<Value>(line).unwrap()["fields"].clone();
            let text = |name: &str| fields[name].as_str().map(str::to_owned);
            (text("message").unwrap(), text("reason"))
        };
        text.lines().map(event).collect()
    }
}

/// ADR 0112 section 3: after the end of its session, the listener opens a new connection, completes
/// `LISTEN`, and gives the signal of a completed `LISTEN`. A later Wake Notification arrives. The
/// diagnostic events record the loss and each completed `LISTEN`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listener_listens_again_after_the_end_of_its_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let lines = Lines::default();
    let writer = lines.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_writer(move || writer.clone())
        .finish();
    let _default = tracing::subscriber::set_default(subscriber);
    let (signals, mut wake) = mpsc::channel(4);
    let channels = vec![ListenerChannel {
        channel: WakeChannel::Work,
        signals,
    }];
    let listener = keep_listener_connection(listener_url(), channels, Liveness::NoStatement);
    let listener = tokio::spawn(listener);

    let first = wake.recv().await;
    let ended: i64 = admin
        .query_one(
            "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
              WHERE application_name = $1",
            &[&LISTENER_NAME],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let again = wake.recv().await;
    admin.batch_execute("NOTIFY storyos_work").await.unwrap();
    let notified = wake.recv().await;
    listener.abort();

    let listens = ("listener connection listens".to_owned(), None);
    let lost = (
        "listener connection lost".to_owned(),
        Some("connection_closed".to_owned()),
    );
    assert_eq!(
        (first, ended, again, notified, lines.events()),
        (
            Some(WakeSignal::ListenCompleted),
            1,
            Some(WakeSignal::ListenCompleted),
            Some(WakeSignal::Notification),
            vec![listens.clone(), lost, listens]
        )
    );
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

/// The lines of the listen command until its first line and two Wake Notifications.
async fn listen_lines(admin: &Client, liveness: Liveness) -> Vec<String> {
    let url = listener_url();
    let (printed, mut lines) = mpsc::unbounded_channel();
    let command = listen_command(&url, Duration::from_secs(600), liveness, move |line| {
        printed.send(line).unwrap();
    });
    let driver = async {
        let mut received = vec![lines.recv().await.unwrap()];
        for _ in 0..2 {
            admin.batch_execute("NOTIFY storyos_work").await.unwrap();
        }
        received.push(lines.recv().await.unwrap());
        received.push(lines.recv().await.unwrap());
        received
    };
    tokio::select! {
        () = command => unreachable!("the command listens for 600 seconds"),
        received = driver => received,
    }
}

/// The shape of a line of the listen command: each digit of the arrival time is `0`, and the use
/// of the notification queue is a number.
fn shape(line: &str) -> (String, bool) {
    let (head, usage) = line.split_once(" queue_usage=").unwrap_or((line, "0"));
    let digits = head.chars().map(|character| match character {
        '0'..='9' => '0',
        other => other,
    });
    (digits.collect(), usage.parse::<f64>().is_ok())
}

/// The listen command gives one line for the completed `LISTEN` and one line for each Wake
/// Notification, with and without the liveness statement.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listen_command_prints_one_line_for_each_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let mut shapes = Vec::new();
    for liveness in [Liveness::Statements, Liveness::NoStatement] {
        let lines = listen_lines(&admin, liveness).await;
        shapes.push(lines.iter().map(|line| shape(line)).collect::<Vec<_>>());
    }

    let at = "at=0000-00-00T00:00:00.000Z";
    let lines = vec![
        (format!("listen_completed {at}"), true),
        (format!("wake_notification {at}"), true),
        (format!("wake_notification {at}"), true),
    ];
    assert_eq!(shapes, [lines.clone(), lines]);
}
