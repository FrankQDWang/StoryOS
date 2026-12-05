//! A second connection that listens on one channel of the Wake Notification, for the tests of the
//! Wake Notification (ADR 0112 section 2).

use tokio::sync::mpsc;

use crate::connection_pool::{Arrival, ListenerDriver, listener};
use crate::statement_cache::Client;

/// The channel of the marker that ends one read of the probe.
const MARKER: &str = "storyos_wake_probe";

/// A connection that listens on one channel and on the marker channel.
pub(crate) struct WakeProbe {
    client: Client,
    _driver: ListenerDriver,
    arrived: mpsc::UnboundedReceiver<Arrival>,
}

impl WakeProbe {
    /// A probe of `storyos_work`.
    pub(crate) async fn listen() -> Self {
        Self::listen_to(crate::listener_connection::WORK_CHANNEL).await
    }

    pub(crate) async fn listen_to(channel: &str) -> Self {
        let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh");
        let (arrivals, arrived) = mpsc::unbounded_channel();
        let (client, driver) = listener(&runtime_url, arrivals).await.unwrap();
        client
            .batch_execute(&format!("LISTEN {channel}; LISTEN {MARKER};"))
            .await
            .unwrap();
        Self {
            client,
            _driver: driver,
            arrived,
        }
    }

    /// The channels of the notifications that arrived after the last read. The probe sends a
    /// marker after the commits of the caller: PostgreSQL delivers the notifications in the order
    /// of their commits, so each earlier notification arrives before the marker.
    pub(crate) async fn arrived(&mut self) -> Vec<String> {
        self.client
            .batch_execute("NOTIFY storyos_wake_probe")
            .await
            .unwrap();
        let mut channels = Vec::new();
        loop {
            let (channel, _at) = self.arrived.recv().await.expect("the probe listens");
            if channel == MARKER {
                return channels;
            }
            channels.push(channel);
        }
    }
}

/// Parks the work that a wake test leaves in `projects`, at the end of the test: each queued Run
/// becomes paused, each cancelled Run loses its wake-up mark, each Memory work row loses its due
/// time, and each passage index row waits 1 day. A later test that claims the next work of the
/// database then claims its own work. These writes send no Wake Notification on `storyos_work`.
pub(crate) async fn park_work_of(admin: &Client, projects: &[&storyos_application::ProjectScope]) {
    let project_ids: Vec<&str> = projects
        .iter()
        .map(|scope| scope.project_id.as_ref())
        .collect();
    let parked = "UPDATE storyos.agent_runs
                     SET status = 'paused', lease_expires_at = NULL, wakeup_pending = false
                   WHERE project_id = ANY($1::text[]::uuid[]) AND status = 'queued';
                  UPDATE storyos.agent_runs SET wakeup_pending = false
                   WHERE project_id = ANY($1::text[]::uuid[]) AND status = 'cancelled';
                  UPDATE storyos.memory_work_schedules SET due_at = NULL
                   WHERE project_id = ANY($1::text[]::uuid[]);
                  UPDATE storyos.passage_index_work
                     SET not_before = clock_timestamp() + interval '1 day'
                   WHERE project_id = ANY($1::text[]::uuid[])";
    for statement in parked.split_inclusive(';') {
        admin.execute(statement, &[&project_ids]).await.unwrap();
    }
}
