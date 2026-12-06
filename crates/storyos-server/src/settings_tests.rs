use std::future::Future;
use std::num::NonZeroUsize;
use std::time::Duration;

use serde_json::json;
use storyos_adapter_postgres::{MaxConnections, PostgresProjectReader};
use storyos_core::{
    AGENT_PLAN_EMBEDDING_REGISTRATION, DeploymentDestination, HOST_FAKE_EMBEDDING_REGISTRATION,
};
use storyos_settings::EnvFile;

use super::ServerSettings;

fn settings(embedding: Option<&str>) -> ServerSettings {
    serde_json::from_value(json!({"embedding_destination": embedding})).unwrap()
}

#[test]
fn the_embedding_destination_is_a_known_value_with_its_model_destination() {
    let fake = DeploymentDestination::HostFakeToolLoop;
    let plan = DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    };
    let refused = |embedding, model: Option<&DeploymentDestination>| {
        settings(embedding)
            .embedding_registration(model)
            .unwrap_err()
            .to_string()
    };

    assert_eq!(settings(None).embedding_registration(Some(&plan)), Ok(None));
    assert_eq!(
        settings(Some("host_fake")).embedding_registration(None),
        Ok(Some(&HOST_FAKE_EMBEDDING_REGISTRATION))
    );
    assert_eq!(
        settings(Some("volcengine_agent_plan")).embedding_registration(Some(&plan)),
        Ok(Some(&AGENT_PLAN_EMBEDDING_REGISTRATION))
    );
    for (embedding, model) in [
        (Some("volcengine_agent_plan"), Some(&fake)),
        (Some("volcengine_agent_plan"), None),
        (Some("openai"), Some(&plan)),
    ] {
        let message = refused(embedding, model);
        assert!(message.contains("STORYOS_EMBEDDING_DESTINATION"));
        assert!(!message.contains("openai"));
    }
}

/// The settings from `STORYOS_DATABASE_MAX_CONNECTIONS`, or the refusal text.
fn pool_settings(value: Option<&str>) -> Result<ServerSettings, String> {
    let environment = value.map(|value| {
        (
            "STORYOS_DATABASE_MAX_CONNECTIONS".to_owned(),
            value.to_owned(),
        )
    });
    storyos_settings::load_from::<ServerSettings>(environment, super::KEYS, EnvFile::Never, || None)
        .map(|loaded| loaded.settings)
        .map_err(|refusal| refusal.to_string())
}

#[test]
fn the_database_max_connections_is_8_or_a_set_number_above_zero() {
    let maximum = |value| MaxConnections::new(NonZeroUsize::new(value).unwrap());
    let max_connections =
        |value| pool_settings(value).map(|loaded| loaded.database_max_connections());

    assert_eq!(max_connections(None), Ok(maximum(8)));
    assert_eq!(max_connections(Some("3")), Ok(maximum(3)));
    for refused in ["0", "eight"] {
        let message = max_connections(Some(refused)).unwrap_err();
        assert!(
            message.contains("STORYOS_DATABASE_MAX_CONNECTIONS"),
            "{message}"
        );
        assert!(!message.contains(refused), "{message}");
    }
}

/// True when `checkout` did not complete at one poll.
async fn pending<F: Future + Unpin>(checkout: &mut F) -> bool {
    tokio::select! {
        biased;
        _ = checkout => false,
        () = std::future::ready(()) => true,
    }
}

/// True when the store of `store_of` opens `maximum` connections for `maximum` + 2 reads at one
/// time, and opens one more only when an open fails and frees its place. A fake database accepts
/// each connection and never answers, so each open keeps its place, and each read above the
/// maximum waits for a place.
async fn opens_only(maximum: usize, store_of: impl FnOnce(&str) -> PostgresProjectReader) -> bool {
    let database = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = database.local_addr().unwrap().port();
    let store = store_of(&format!("postgres://storyos@127.0.0.1:{port}/storyos"));
    let mut reads = Vec::new();
    for _ in 0..maximum + 2 {
        let store = store.clone();
        let mut read =
            Box::pin(async move { store.require_release1_storage_activation_proof().await });
        // The first poll takes a place and starts the open, or it starts to wait.
        assert!(pending(&mut read).await);
        reads.push(tokio::spawn(read));
    }
    let mut opened = Vec::new();
    for _ in 0..maximum {
        let accepted = tokio::time::timeout(Duration::from_secs(10), database.accept()).await;
        opened.push(
            accepted
                .expect("the store opened fewer connections")
                .unwrap(),
        );
    }
    tokio::task::yield_now().await;
    let waits = pending(&mut Box::pin(database.accept())).await;
    // The close of one accepted connection fails its open, and a waiting read takes the place.
    drop(opened.pop());
    let next = tokio::time::timeout(Duration::from_secs(10), database.accept()).await;
    opened.push(next.expect("no waiting read took the free place").unwrap());
    tokio::task::yield_now().await;
    let one_more = pending(&mut Box::pin(database.accept())).await;
    reads.iter().for_each(tokio::task::JoinHandle::abort);
    waits && one_more
}

#[tokio::test(flavor = "current_thread")]
async fn the_store_of_the_in_process_worker_opens_only_the_maximum_of_its_settings() {
    let set = pool_settings(Some("3")).unwrap();
    let default = pool_settings(None).unwrap();

    assert!(opens_only(3, |url| set.worker_store(url)).await);
    assert!(opens_only(8, |url| default.worker_store(url)).await);
}
