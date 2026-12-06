use secrecy::{ExposeSecret as _, SecretString};
use serde::Deserialize;
use storyos_adapter_postgres::{MaxConnections, PostgresProjectReader};
use storyos_settings::{EnvFile, Loaded, SettingsError, optional_number, optional_positive_number};

const KEYS: &[&str] = &[
    "log",
    "database_url",
    "export_lease_ttl_secs",
    "database_max_connections",
    "agent_plan_api_key",
    "exa_api_key",
    "model_destination",
    "embedding_destination",
];

/// The `STORYOS_` settings of the Worker (ADR 0050). Each secret is a `SecretString`.
#[derive(Debug, Deserialize)]
pub(crate) struct WorkerSettings {
    pub(crate) log: Option<String>,
    pub(crate) database_url: Option<SecretString>,
    #[serde(default, deserialize_with = "optional_number")]
    pub(crate) export_lease_ttl_secs: Option<u64>,
    #[serde(default, deserialize_with = "optional_positive_number")]
    pub(crate) database_max_connections: Option<std::num::NonZeroUsize>,
    /// The operator-quota key of the Agent Plan route. Only the Worker takes it.
    pub(crate) agent_plan_api_key: Option<SecretString>,
    /// The operator key of the Exa MCP server (ADR 0083). Only the Worker takes it.
    pub(crate) exa_api_key: Option<SecretString>,
    /// `volcengine_agent_plan` marks a real-route run, which needs the key.
    pub(crate) model_destination: Option<String>,
    /// `host_fake`, or `volcengine_agent_plan` with the same model destination (ADR 0095).
    pub(crate) embedding_destination: Option<String>,
}

impl WorkerSettings {
    /// Loads the settings. A real-route run without the key refuses with the env file that it
    /// read.
    pub(crate) fn load() -> Result<Loaded<Self>, SettingsError> {
        let loaded: Loaded<Self> = storyos_settings::load(KEYS, EnvFile::RealRoute)?;
        let refused =
            |variable: &str| Err(SettingsError::new(variable, loaded.env_file.as_deref()));
        let key = loaded
            .settings
            .agent_plan_api_key
            .as_ref()
            .map(|key| key.expose_secret().trim().is_empty());
        match (loaded.settings.model_destination.as_deref(), key) {
            (_, Some(true)) | (Some("volcengine_agent_plan"), None) => {
                return refused("STORYOS_AGENT_PLAN_API_KEY");
            }
            (None | Some("host_fake" | "volcengine_agent_plan"), _) => {}
            (Some(_), _) => return refused("STORYOS_MODEL_DESTINATION"),
        }
        match (
            loaded.settings.embedding_destination.as_deref(),
            loaded.settings.model_destination.as_deref(),
        ) {
            (None | Some("host_fake"), _)
            | (Some("volcengine_agent_plan"), Some("volcengine_agent_plan")) => {}
            (Some(_), _) => return refused("STORYOS_EMBEDDING_DESTINATION"),
        }
        if loaded
            .settings
            .exa_api_key
            .as_ref()
            .is_some_and(|key| key.expose_secret().trim().is_empty())
        {
            return refused("STORYOS_EXA_API_KEY");
        }
        if let Some(Err(refusal)) = loaded
            .settings
            .database_url
            .as_ref()
            .map(|url| storyos_adapter_postgres::check_database_url(url.expose_secret()))
        {
            return Err(
                SettingsError::new("STORYOS_DATABASE_URL", loaded.env_file.as_deref())
                    .with_rule(refusal.rule()),
            );
        }
        Ok(loaded)
    }

    /// The maximum of the connection pool (ADR 0114).
    pub(crate) fn database_max_connections(&self) -> MaxConnections {
        self.database_max_connections
            .map(MaxConnections::new)
            .unwrap_or_default()
    }

    /// The store of the Worker: its pool has the maximum of the settings (ADR 0114).
    pub(crate) fn project_store(&self, database_url: &str) -> PostgresProjectReader {
        PostgresProjectReader::new(database_url)
            .with_max_connections(self.database_max_connections())
            .with_readable_export_lease_ttl(storyos_worker::readable_export_lease_ttl(
                self.export_lease_ttl_secs,
            ))
    }

    /// The Embedding Registration of the deployment, or `None` when the deployment has no
    /// embedding configuration. `load` refused each other value.
    pub(crate) fn embedding_registration(
        &self,
    ) -> Option<&'static storyos_core::EmbeddingRegistration> {
        let destination =
            storyos_core::DestinationKind::parse(self.embedding_destination.as_deref()?)?;
        Some(storyos_core::EmbeddingRegistration::of(destination))
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
