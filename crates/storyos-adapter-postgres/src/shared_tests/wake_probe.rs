//! A second connection that listens on `storyos_work`, for the tests of the Wake Notification
//! (ADR 0112 section 2).

use tokio::sync::mpsc;

use crate::listener_connection::{WORK_CHANNEL, connect};

/// The channel of the marker that ends one read of the probe.
const MARKER: &str = "storyos_wake_probe";

/// A connection that listens on `storyos_work` and on the marker channel.
pub(crate) struct WakeProbe {
    client: tokio_postgres::Client,
    arrived: mpsc::UnboundedReceiver<String>,
}

impl WakeProbe {
    pub(crate) async fn listen() -> Self {
        let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh");
        let (arrivals, arrived) = mpsc::unbounded_channel();
        let client = connect(&runtime_url, arrivals).await.unwrap();
        client
            .batch_execute(&format!("LISTEN {WORK_CHANNEL}; LISTEN {MARKER};"))
            .await
            .unwrap();
        Self { client, arrived }
    }

    /// The channels of the notifications that arrived after the last read. The probe sends a
    /// marker after the commits of the caller: PostgreSQL delivers the notifications in the order
    /// of their commits, so each earlier notification arrives before the marker.
    pub(crate) async fn arrived(&mut self) -> Vec<String> {
        self.client
            .batch_execute(&format!("NOTIFY {MARKER}"))
            .await
            .unwrap();
        let mut channels = Vec::new();
        loop {
            let channel = self.arrived.recv().await.expect("the probe listens");
            if channel == MARKER {
                return channels;
            }
            channels.push(channel);
        }
    }
}
