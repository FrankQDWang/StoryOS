//! The global Tool Registration rows (ADR 0083). The Tool Gateway quarantines a revision on Tool
//! Contract Drift (`agent_run_tool_authority.rs`) with `quarantine_revision`.

use storyos_core::ToolRegistration;

/// Inserts the global row of the revision, if it is absent.
pub(crate) async fn insert_registration_rows(
    client: &crate::statement_cache::Client,
    registration: &ToolRegistration,
) -> Result<(), tokio_postgres::Error> {
    client
        .execute(
            "INSERT INTO storyos.tool_registration_revisions
                   (tool_registration_revision, registration_kind, server_url, server_name,
                    protocol_revision, adapter_revision)
                 VALUES ($1::text::uuid, $2, $3, $4, $5, $6)
                 ON CONFLICT (tool_registration_revision) DO NOTHING",
            &[
                &registration.revision,
                &registration.kind.as_str(),
                &registration.server_url,
                &registration.server_name,
                &registration.protocol_revision,
                &registration.adapter_revision,
            ],
        )
        .await?;
    Ok(())
}

/// Moves an active revision to quarantined with the stored form of its Tool Contract Drift
/// differences. A revision that is already unavailable, or an unknown revision, does not change.
/// The result is the number of changed rows: 1 or 0.
pub(crate) async fn quarantine_revision(
    client: &crate::statement_cache::Client,
    revision: &str,
    differences: &serde_json::Value,
) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            "UPDATE storyos.tool_registration_revisions
                SET lifecycle = 'quarantined', quarantine_differences = $2::text::jsonb,
                    quarantined_at = clock_timestamp()
              WHERE tool_registration_revision = $1::text::uuid AND lifecycle = 'active'",
            &[&revision, &differences.to_string()],
        )
        .await
}

/// Inserts the global row of a Host Tool Registration, if it is absent. It has no server.
pub(crate) async fn insert_host_registration_row(
    client: &crate::statement_cache::Client,
    registration: &storyos_core::HostToolRegistration,
) -> Result<(), tokio_postgres::Error> {
    client
        .execute(
            "INSERT INTO storyos.tool_registration_revisions
                   (tool_registration_revision, registration_kind, adapter_revision)
                 VALUES ($1::text::uuid, $2, $3)
                 ON CONFLICT (tool_registration_revision) DO NOTHING",
            &[
                &registration.revision,
                &registration.kind.as_str(),
                &registration.adapter_revision,
            ],
        )
        .await?;
    Ok(())
}

#[cfg(test)]
#[path = "tool_registration_tests.rs"]
mod tests;
