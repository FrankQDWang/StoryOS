use std::collections::HashMap;
use std::env;
use std::io::{self, Write as _};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use secrecy::ExposeSecret as _;
use storyos_adapter_diagnostics::or_exit;
use storyos_adapter_postgres::{
    ListenerChannel, Liveness, WakeChannel, require_release1_storage_activation_proof,
};
use storyos_application::{DiagnosticField as _, UserId};
use tokio::net::TcpListener;
use uuid::Uuid;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let settings = storyos_server::ServerSettings::load()?.settings;
    storyos_adapter_diagnostics::install(settings.log.as_deref())?;
    storyos_application::register_sql_state(storyos_adapter_postgres::sql_state);
    let arguments = env::args().skip(/*n*/ 1).collect::<Vec<_>>();
    if let [flag, root] = arguments.as_slice()
        && flag == "--check-web-root"
    {
        storyos_server::WebAssetSet::load(Path::new(root))?;
        return Ok(());
    }
    let (bind_address, web_root) = server_options(&arguments)?;
    let transport =
        storyos_server::packaged_transport_plan(settings.public_origin.as_deref(), bind_address)
            .map_err(|error| error.to_string())?;
    let multiple_mapping_allowance =
        if settings.test_allow_multiple_bootstrap_sessions.as_deref() == Some("1") {
            storyos_server::MultipleMappingAllowance::IsolationTestsDisableIssuance
        } else {
            storyos_server::MultipleMappingAllowance::Refuse
        };
    let (session_users, trusted_local_session_bootstrap) =
        storyos_server::packaged_session_mappings(
            settings.bootstrap_sessions.as_deref(),
            multiple_mapping_allowance,
        )
        .map_err(|_| {
            storyos_settings::SettingsError::new(
                "STORYOS_BOOTSTRAP_SESSIONS",
                /*env_file*/ None,
            )
        })?;
    let challenge_secret = settings.required_challenge_secret()?;
    let database_url = settings.database_url.clone().ok_or_else(|| {
        "STORYOS_DATABASE_URL is required for Release 1 Storage Activation".to_owned()
    })?;
    if let Err(refusal) = storyos_adapter_postgres::check_database_url(database_url.expose_secret())
    {
        return Err(storyos_settings::SettingsError::new(
            "STORYOS_DATABASE_URL",
            /*env_file*/ None,
        )
        .with_rule(refusal.rule())
        .into());
    }
    let model_destination = settings.model_destination()?;
    let embedding = settings.embedding_registration(model_destination.as_ref())?;
    let skills = storyos_server::read_skill_directory(settings.skills_dir.as_deref())?;
    let assets = storyos_server::WebAssetSet::load(web_root)?;
    or_exit(
        require_release1_storage_activation_proof(database_url.expose_secret()).await,
        "storage_activation",
    );
    let listener = or_exit(TcpListener::bind(bind_address).await, "bind");
    let address = or_exit(listener.local_addr(), "bind");
    let (allowed_host, allowed_origin, printed_server_url) = match &transport {
        storyos_server::PackagedTransportPlan::LocalHttp => {
            let host = address.to_string();
            (
                host.clone(),
                format!("http://{host}"),
                format!("http://{address}"),
            )
        }
        storyos_server::PackagedTransportPlan::PublicHttps(public) => (
            public.allowed_host.clone(),
            public.allowed_origin.clone(),
            public.allowed_origin.clone(),
        ),
    };
    let issued_at_unix_seconds = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let expires_at_unix_seconds = issued_at_unix_seconds
        .checked_add(storyos_server::CLIENT_SESSION_BINDING_LIFETIME_SECS)
        .ok_or("Client Session Binding lifetime overflow")?;
    let current_session_generation = 1;
    let client_contract_revision = storyos_contracts::release1_protocol_profile()
        .release_identity
        .web_client_contract_revision;
    let security_policy_revision = storyos_server::RELEASE_1_SECURITY_POLICY_REVISION.to_owned();
    let session_bindings = session_users
        .into_iter()
        .map(|(handle, owner_user_id)| {
            Uuid::parse_str(&owner_user_id)?;
            let binding = storyos_server::ClientSessionBinding {
                owner_user_id: UserId::new(owner_user_id),
                allowed_host: allowed_host.clone(),
                allowed_origin: allowed_origin.clone(),
                session_generation: current_session_generation,
                issued_at_unix_seconds,
                expires_at_unix_seconds,
                client_contract_revision: client_contract_revision.clone(),
                security_policy_revision: security_policy_revision.clone(),
            };
            Ok((handle, binding))
        })
        .collect::<Result<HashMap<_, _>, uuid::Error>>()?;
    let config = storyos_server::ServerConfig {
        database_url: Some(database_url),
        database_max_connections: settings.database_max_connections(),
        session_bindings,
        current_session_generation,
        accepted_client_contract_revision: Some(client_contract_revision),
        accepted_security_policy_revision: Some(security_policy_revision),
        allowed_host: Some(allowed_host),
        allowed_origin: Some(allowed_origin),
        project_command_challenge_secret: Some(challenge_secret),
        trusted_local_session_bootstrap,
        session_cookie_secure: match transport {
            storyos_server::PackagedTransportPlan::LocalHttp => {
                storyos_server::SessionCookieSecure::Omit
            }
            storyos_server::PackagedTransportPlan::PublicHttps(_) => {
                storyos_server::SessionCookieSecure::Include
            }
        },
        model_destination,
        embedding,
        skills: std::sync::Arc::new(skills),
        run_watches: std::sync::Arc::default(),
    };
    let run_watches = std::sync::Arc::clone(&config.run_watches);
    let router = match settings.agent_trace_dir.as_deref() {
        None => storyos_server::router_with_web(config, assets),
        #[cfg(unix)]
        Some(directory) => storyos_server::router_with_agent_trace(config, assets, directory),
        #[cfg(not(unix))]
        Some(_) => {
            tracing::warn!("the Agent Trace listener is unavailable");
            storyos_server::router_with_web(config, assets)
        }
    };
    println!("STORYOS_SERVER_URL={printed_server_url}");
    or_exit(io::stdout().flush(), "startup_line");
    // The one listener connection of the process: `storyos_run` for the Run Watches, and
    // `storyos_work` for the Worker when it runs in the process (ADR 0112).
    let (run_channel, run_signals) = ListenerChannel::coalesced(WakeChannel::Run);
    let mut channels = vec![run_channel];
    tokio::spawn(storyos_server::signal_run_watches(run_watches, run_signals));
    if settings.in_process_worker()
        && let Some(database_url) = settings.database_url.as_ref()
    {
        let store = settings
            .worker_store(database_url.expose_secret())
            .with_embedding_registration(embedding);
        let destination = storyos_worker::ModelDestination {
            adapter: storyos_adapter_fake_destination::FakeDestination,
            observer: storyos_application::NoContractFaults,
            tools: storyos_application::NoToolDestination,
            // The in-process Worker takes only the fake embedding adapter (ADR 0039).
            embeddings: storyos_adapter_fake_destination::FakeEmbeddings,
        };
        let (work_channel, wake) = ListenerChannel::coalesced(WakeChannel::Work);
        channels.push(work_channel);
        let worker = tokio::spawn(storyos_worker::run(store, destination, wake));
        tokio::spawn(async move {
            let stop = match worker.await {
                Err(error) if error.is_panic() => "panic",
                _ => "exit",
            };
            tracing::error!(
                stop = stop.diagnostic(),
                "the in-process Worker loop stopped"
            );
        });
    }
    if let Some(database_url) = settings.database_url.as_ref() {
        storyos_adapter_postgres::start_listener_connection(
            database_url.expose_secret().to_owned(),
            channels,
            Liveness::Statements,
        );
    }
    or_exit(axum::serve(listener, router).await, "serve");
    Ok(())
}

fn server_options(arguments: &[String]) -> Result<(&str, &Path), String> {
    match arguments {
        [flag, root] if flag == "--web-root" => Ok(("127.0.0.1:3000", Path::new(root))),
        [bind_flag, address, root_flag, root] if bind_flag == "--bind" && root_flag == "--web-root" => {
            Ok((address, Path::new(root)))
        }
        [root_flag, root, bind_flag, address] if root_flag == "--web-root" && bind_flag == "--bind" => {
            Ok((address, Path::new(root)))
        }
        _ => Err(
            "usage: storyos-server --web-root <directory> [--bind <address>] | --check-web-root <directory>".to_owned(),
        ),
    }
}
