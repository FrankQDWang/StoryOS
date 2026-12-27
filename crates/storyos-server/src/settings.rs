//! The typed settings of the packaged Server (ADR 0050). The Server never reads the env file or
//! the Agent Plan API key.

use secrecy::ExposeSecret as _;
use secrecy::SecretString;
use serde::Deserialize;
use storyos_settings::{EnvFile, Loaded, SettingsError, optional_number, optional_positive_number};

const KEYS: &[&str] = &[
    "log",
    "database_url",
    "public_origin",
    "bootstrap_sessions",
    "challenge_secret",
    "model_destination",
    "model_qualification_authorization",
    "embedding_destination",
    "worker",
    "export_lease_ttl_secs",
    "database_max_connections",
    "test_allow_multiple_bootstrap_sessions",
    "skills_dir",
    "agent_trace_dir",
];

/// The `STORYOS_` settings of the Server. Each secret is a `SecretString`.
#[derive(Debug, Deserialize)]
pub struct ServerSettings {
    pub log: Option<String>,
    pub database_url: Option<SecretString>,
    pub public_origin: Option<String>,
    pub bootstrap_sessions: Option<String>,
    /// The secret of the Client Session binding and of the activity cursor. Its name comes from the
    /// Command Challenge, which ADR 0165 removed. A new name needs a change of each host.
    pub challenge_secret: Option<SecretString>,
    pub model_destination: Option<String>,
    /// The `https` link to the author authorization of the runtime qualification (ADR 0049).
    pub model_qualification_authorization: Option<String>,
    /// `host_fake` or `volcengine_agent_plan`. An absent value offers no embedding (ADR 0095).
    pub embedding_destination: Option<String>,
    /// `0` turns off the in-process Worker loop.
    pub worker: Option<String>,
    #[serde(default, deserialize_with = "optional_number")]
    pub export_lease_ttl_secs: Option<u64>,
    #[serde(default, deserialize_with = "optional_positive_number")]
    pub database_max_connections: Option<std::num::NonZeroU16>,
    pub test_allow_multiple_bootstrap_sessions: Option<String>,
    /// The Skill directory of the deployment (ADR 0089). An absent value gives no Skill.
    pub skills_dir: Option<std::path::PathBuf>,
    /// A new private directory for the local Agent Trace socket. Absent disables it.
    pub agent_trace_dir: Option<std::path::PathBuf>,
}

impl ServerSettings {
    pub fn load() -> Result<Loaded<Self>, SettingsError> {
        storyos_settings::load(KEYS, EnvFile::Never)
    }

    /// The session secret. A missing secret, or one shorter than 32 bytes, stops startup.
    pub fn required_session_secret(&self) -> Result<SecretString, SettingsError> {
        self.challenge_secret
            .clone()
            .filter(|secret| secret.expose_secret().len() >= 32)
            .ok_or_else(|| SettingsError::new("STORYOS_CHALLENGE_SECRET", /*env_file*/ None))
    }

    /// The deployment model destination (ADR 0048). An absent value offers no assistance.
    pub fn model_destination(
        &self,
    ) -> Result<Option<storyos_core::DeploymentDestination>, SettingsError> {
        let refused = |variable: &str| SettingsError::new(variable, /*env_file*/ None);
        let authorization = self.model_qualification_authorization.clone();
        match (self.model_destination.as_deref(), &authorization) {
            (None, None) => Ok(None),
            (Some("host_fake"), None) => {
                Ok(Some(storyos_core::DeploymentDestination::HostFakeToolLoop))
            }
            (Some("volcengine_agent_plan"), _)
                if authorization.as_deref().is_none_or(|link| {
                    link.starts_with("https://") && (9..=500).contains(&link.len())
                }) =>
            {
                Ok(Some(
                    storyos_core::DeploymentDestination::VolcengineAgentPlan {
                        qualification_authorization: authorization,
                    },
                ))
            }
            (Some("host_fake" | "volcengine_agent_plan"), _) => {
                Err(refused("STORYOS_MODEL_QUALIFICATION_AUTHORIZATION"))
            }
            (_, _) => Err(refused("STORYOS_MODEL_DESTINATION")),
        }
    }

    /// The embedding Registration of the deployment. An absent value gives none. The Agent Plan
    /// embedding needs the Agent Plan model destination.
    pub fn embedding_registration(
        &self,
        model: Option<&storyos_core::DeploymentDestination>,
    ) -> Result<Option<&'static storyos_core::EmbeddingRegistration>, SettingsError> {
        use storyos_core::DestinationKind;
        let Some(value) = self.embedding_destination.as_deref() else {
            return Ok(None);
        };
        match DestinationKind::parse(value) {
            Some(DestinationKind::HostFake) => Ok(Some(storyos_core::EmbeddingRegistration::of(
                DestinationKind::HostFake,
            ))),
            Some(DestinationKind::VolcengineAgentPlan)
                if model.map(storyos_core::DeploymentDestination::kind)
                    == Some(DestinationKind::VolcengineAgentPlan) =>
            {
                Ok(Some(storyos_core::EmbeddingRegistration::of(
                    DestinationKind::VolcengineAgentPlan,
                )))
            }
            _ => Err(SettingsError::new(
                "STORYOS_EMBEDDING_DESTINATION",
                /*env_file*/ None,
            )),
        }
    }

    /// The maximum of each connection pool of the process (ADR 0114).
    pub fn database_max_connections(&self) -> storyos_adapter_postgres::MaxConnections {
        self.database_max_connections
            .map(storyos_adapter_postgres::MaxConnections::new)
            .unwrap_or_default()
    }

    /// The store of the in-process Worker: its own pool with the maximum (ADR 0114).
    pub fn worker_store(
        &self,
        database_url: &str,
    ) -> storyos_adapter_postgres::PostgresProjectReader {
        storyos_adapter_postgres::PostgresProjectReader::new(database_url)
            .with_max_connections(self.database_max_connections())
            .with_readable_export_lease_ttl(storyos_worker::readable_export_lease_ttl(
                self.export_lease_ttl_secs,
            ))
    }

    pub fn in_process_worker(&self) -> bool {
        self.worker.as_deref() != Some("0")
    }
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
