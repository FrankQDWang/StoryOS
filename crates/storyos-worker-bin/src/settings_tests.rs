use std::num::NonZeroUsize;

use storyos_adapter_postgres::MaxConnections;
use storyos_settings::EnvFile;

use super::{KEYS, WorkerSettings};

/// The maximum of the pool of the Worker store from `STORYOS_DATABASE_MAX_CONNECTIONS`, or the
/// refusal text.
fn max_connections(value: Option<&str>) -> Result<MaxConnections, String> {
    let environment = value.map(|value| {
        (
            "STORYOS_DATABASE_MAX_CONNECTIONS".to_owned(),
            value.to_owned(),
        )
    });
    storyos_settings::load_from::<WorkerSettings>(environment, KEYS, EnvFile::Never, || None)
        .map(|loaded| {
            loaded
                .settings
                .project_store("postgres://localhost/storyos")
                .max_connections()
        })
        .map_err(|refusal| refusal.to_string())
}

#[test]
fn the_database_max_connections_is_8_or_a_set_number_above_zero() {
    let maximum = |value| MaxConnections::new(NonZeroUsize::new(value).unwrap());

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
