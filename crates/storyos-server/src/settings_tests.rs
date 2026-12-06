use std::num::NonZeroUsize;

use serde_json::json;
use storyos_adapter_postgres::MaxConnections;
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

/// The maximum of the Server pool from `STORYOS_DATABASE_MAX_CONNECTIONS`, and the maximum of the
/// in-process Worker store as its Debug text shows it, or the refusal text.
fn max_connections(value: Option<&str>) -> Result<(MaxConnections, String), String> {
    let environment = value.map(|value| {
        (
            "STORYOS_DATABASE_MAX_CONNECTIONS".to_owned(),
            value.to_owned(),
        )
    });
    storyos_settings::load_from::<ServerSettings>(environment, super::KEYS, EnvFile::Never, || None)
        .map(|loaded| {
            let worker = loaded.settings.worker_store("postgres://localhost/storyos");
            let debug = format!("{worker:?}");
            let (_, worker_maximum) = debug.split_once("maximum: ").unwrap();
            let worker_maximum = worker_maximum.split([',', ' ']).next().unwrap();
            (
                loaded.settings.database_max_connections(),
                worker_maximum.to_owned(),
            )
        })
        .map_err(|refusal| refusal.to_string())
}

#[test]
fn the_database_max_connections_is_8_or_a_set_number_above_zero() {
    let maximum = |value| MaxConnections::new(NonZeroUsize::new(value).unwrap());

    assert_eq!(max_connections(None), Ok((maximum(8), "8".to_owned())));
    assert_eq!(max_connections(Some("3")), Ok((maximum(3), "3".to_owned())));
    for refused in ["0", "eight"] {
        let message = max_connections(Some(refused)).unwrap_err();
        assert!(
            message.contains("STORYOS_DATABASE_MAX_CONNECTIONS"),
            "{message}"
        );
        assert!(!message.contains(refused), "{message}");
    }
}
