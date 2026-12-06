use storyos_settings::EnvFile;

use super::{KEYS, WorkerSettings};

/// The maximum of the pool of the Worker store from `STORYOS_DATABASE_MAX_CONNECTIONS`, as the
/// Debug text of the store shows it, or the refusal text.
fn max_connections(value: Option<&str>) -> Result<String, String> {
    let environment = value.map(|value| {
        (
            "STORYOS_DATABASE_MAX_CONNECTIONS".to_owned(),
            value.to_owned(),
        )
    });
    storyos_settings::load_from::<WorkerSettings>(environment, KEYS, EnvFile::Never, || None)
        .map(|loaded| {
            let store = loaded
                .settings
                .project_store("postgres://localhost/storyos");
            let debug = format!("{store:?}");
            let (_, maximum) = debug.split_once("maximum: ").unwrap();
            maximum.split([',', ' ']).next().unwrap().to_owned()
        })
        .map_err(|refusal| refusal.to_string())
}

#[test]
fn the_database_max_connections_is_8_or_a_set_number_above_zero() {
    assert_eq!(max_connections(None), Ok("8".to_owned()));
    assert_eq!(max_connections(Some("3")), Ok("3".to_owned()));
    for refused in ["0", "eight"] {
        let message = max_connections(Some(refused)).unwrap_err();
        assert!(
            message.contains("STORYOS_DATABASE_MAX_CONNECTIONS"),
            "{message}"
        );
        assert!(!message.contains(refused), "{message}");
    }
}
