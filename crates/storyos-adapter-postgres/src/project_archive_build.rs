use storyos_application::{
    CanonicalSnapshot, ExportOperationPage, PinnedArchiveFamily, ProjectReadError, ProjectScope,
    VerifiedExportArchive,
};
use storyos_core::{
    ARCHIVE_PATH_PROFILE, ARCHIVE_ROOT_DIGEST_PROFILE, ARCHIVE_SERIALIZATION_PROFILE,
    ArchiveEntrySource, PROJECT_EXPORT_ARCHIVE_PROFILE, PROJECT_EXPORT_TABLES,
    ProjectArchiveBuildRefusal, ProjectArchiveRootFacts, build_project_archive, canonical_json,
    classify_export_record, package_verified_project_archive_zip, project_export_table_of_path,
    project_export_table_path, require_delivered_families,
};

use crate::validation_history::{HistoryExtent, history_is_damaged};

/// A failure of one archive build step: a refusal of the archive build or a store fault.
#[derive(Debug)]
pub(crate) enum ArchiveBuildError {
    Refused(ProjectArchiveBuildRefusal),
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for ArchiveBuildError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(_) => formatter.write_str("The Project Export Archive did not complete"),
            Self::Unavailable(_) => {
                formatter.write_str("The Project Export Archive store is unavailable")
            }
        }
    }
}

impl std::error::Error for ArchiveBuildError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unavailable(source) => Some(source.as_ref()),
            Self::Refused(_) => None,
        }
    }
}

/// The families that the admission of the export writes rows to before it pins the families.
const ADMISSION_TABLES: [&str; 2] = ["author_command_admissions", "project_export_operations"];

pub(super) async fn collect_exportable_families(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
) -> Result<Vec<PinnedArchiveFamily>, ArchiveBuildError> {
    if history_is_damaged(client, scope, HistoryExtent::Project)
        .await
        .map_err(|error| archive_table_error("validation_receipts", error))?
    {
        return Err(archive_build_error(
            ProjectArchiveBuildRefusal::InvalidProvenance,
        ));
    }
    let mut families = Vec::with_capacity(PROJECT_EXPORT_TABLES.len());
    for table in &PROJECT_EXPORT_TABLES {
        let rows = load_table_json(client, table.name, scope).await?;
        classify_rows(&rows, scope)?;
        families.push(PinnedArchiveFamily {
            table: table.name.to_owned(),
            path: project_export_table_path(table.name),
            rows_json: canonical_json(&serde_json::Value::Array(rows)),
        });
    }
    Ok(families)
}

/// Reads the families of `ADMISSION_TABLES` again after the Admission and the operation row
/// of the export, so the Pinned Export Source keeps these two rows.
pub(super) async fn reload_admission_families(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    families: &mut [PinnedArchiveFamily],
) -> Result<(), ArchiveBuildError> {
    for family in families
        .iter_mut()
        .filter(|family| ADMISSION_TABLES.contains(&family.table.as_str()))
    {
        let rows = load_table_json(client, &family.table, scope).await?;
        classify_rows(&rows, scope)?;
        family.rows_json = canonical_json(&serde_json::Value::Array(rows));
    }
    Ok(())
}

pub(super) async fn persist_export_archive(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    export_id: &str,
    snapshot: &CanonicalSnapshot,
    created_at: &str,
    families: &[PinnedArchiveFamily],
) -> Result<String, ArchiveBuildError> {
    let mut sources = Vec::with_capacity(families.len());
    let mut present = Vec::with_capacity(families.len());
    let mut counts = Vec::with_capacity(families.len());
    for family in families {
        let rows: Vec<serde_json::Value> = match serde_json::from_str(&family.rows_json) {
            Ok(serde_json::Value::Array(values)) => values,
            _ => {
                return Err(archive_build_error(
                    ProjectArchiveBuildRefusal::InvalidProvenance,
                ));
            }
        };
        classify_rows(&rows, scope)?;
        present.push(family.table.as_str());
        counts.push((family.table.clone(), rows.len().to_string()));
        let bytes = canonical_json(&serde_json::Value::Array(rows)).into_bytes();
        sources.push(ArchiveEntrySource {
            path: family.path.clone(),
            media_type: "application/json".to_owned(),
            payload_schema: format!("storyos.table.{}.v1", family.table),
            bytes,
        });
    }
    require_delivered_families(&present, &PROJECT_EXPORT_TABLES).map_err(archive_build_error)?;
    let built = build_project_archive(
        &archive_root_facts(export_id, scope, snapshot, counts, created_at, &sources)
            .map_err(archive_build_error)?,
        &sources,
    )
    .map_err(archive_build_error)?;
    for descriptor in &built.entries {
        let Some(source) = sources.iter().find(|source| source.path == descriptor.path) else {
            return Err(archive_build_error(
                ProjectArchiveBuildRefusal::InvalidProvenance,
            ));
        };
        client
            .execute(
                "INSERT INTO storyos.project_export_entries
                   (owner_user_id, project_id, export_id, path, media_type, payload_schema,
                    byte_length, digest, payload)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5, $6,
                         $7::text::bigint, $8, $9)",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &export_id,
                    &descriptor.path,
                    &descriptor.media_type,
                    &descriptor.payload_schema,
                    &descriptor.byte_length,
                    &format!("sha256:{}", descriptor.digest_hex),
                    &source.bytes.as_slice(),
                ],
            )
            .await
            .map_err(|error| archive_table_error("project_export_entries", error))?;
    }
    let immutable_root = format!("sha256:{}", built.root_digest_hex);
    let updated = client
        .execute(
            "UPDATE storyos.project_export_manifests
                SET immutable_root = $4
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND export_id = $3::text::uuid AND immutable_root IS NULL",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &export_id,
                &immutable_root,
            ],
        )
        .await
        .map_err(|error| archive_table_error("project_export_manifests", error))?;
    if updated != 1 {
        return Err(ArchiveBuildError::Unavailable(Box::new(
            std::io::Error::other("the admitted export did not persist one immutable root"),
        )));
    }
    Ok(immutable_root)
}

pub(super) async fn package_stored_export(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    page: &ExportOperationPage,
) -> Result<VerifiedExportArchive, ProjectReadError> {
    let immutable_root = page.immutable_root.as_str();
    let created_at = client
        .query_opt(
            "SELECT to_char(receipt.created_at AT TIME ZONE 'UTC',
                            'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
               FROM storyos.project_export_manifests AS export
               JOIN storyos.domain_receipts AS receipt
                 ON receipt.owner_user_id = export.owner_user_id
                AND receipt.project_id = export.project_id
                AND receipt.receipt_id = export.receipt_id
              WHERE export.owner_user_id = $1::text::uuid
                AND export.project_id = $2::text::uuid
                AND export.export_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &page.export_id,
            ],
        )
        .await
        .map_err(ProjectReadError::unavailable)?;
    let Some(created_at) = created_at else {
        return Ok(VerifiedExportArchive::Unsettled);
    };
    let created_at: String = created_at.get(0);
    let rows = client
        .query(
            "SELECT path, media_type, payload_schema, payload
               FROM storyos.project_export_entries
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND export_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &page.export_id,
            ],
        )
        .await
        .map_err(ProjectReadError::unavailable)?;
    if rows.is_empty() {
        return Ok(VerifiedExportArchive::Unsettled);
    }
    let mut sources = Vec::with_capacity(rows.len());
    let mut counts = Vec::with_capacity(rows.len());
    for row in rows {
        let path: String = row.get(0);
        let media_type: String = row.get(1);
        let payload_schema: String = row.get(2);
        let bytes: Vec<u8> = row.get(3);
        let Some(table) = project_export_table_of_path(&path) else {
            return Ok(VerifiedExportArchive::Refused(
                ProjectArchiveBuildRefusal::InvalidProvenance,
            ));
        };
        let count = match serde_json::from_slice::<serde_json::Value>(&bytes) {
            Ok(serde_json::Value::Array(values)) => values.len().to_string(),
            _ => {
                return Ok(VerifiedExportArchive::Refused(
                    ProjectArchiveBuildRefusal::InvalidProvenance,
                ));
            }
        };
        counts.push((table.to_owned(), count));
        sources.push(ArchiveEntrySource {
            path,
            media_type,
            payload_schema,
            bytes,
        });
    }
    let root_facts = match archive_root_facts(
        page.export_id.as_str(),
        scope,
        &page.source_snapshot,
        counts,
        &created_at,
        &sources,
    ) {
        Ok(facts) => facts,
        Err(reason) => return Ok(VerifiedExportArchive::Refused(reason)),
    };
    match package_verified_project_archive_zip(&root_facts, &sources, immutable_root) {
        Ok(bytes) => Ok(VerifiedExportArchive::Ready(bytes)),
        Err(reason) => Ok(VerifiedExportArchive::Refused(reason)),
    }
}

fn archive_root_facts(
    export_id: &str,
    scope: &ProjectScope,
    snapshot: &CanonicalSnapshot,
    table_family_counts: Vec<(String, String)>,
    created_at: &str,
    sources: &[ArchiveEntrySource],
) -> Result<ProjectArchiveRootFacts, ProjectArchiveBuildRefusal> {
    if !crate::validation_history::archive_history_available(|table| {
        let path = project_export_table_path(table);
        let source = sources.iter().find(|source| source.path == path)?;
        serde_json::from_slice(&source.bytes).ok()
    }) {
        return Err(ProjectArchiveBuildRefusal::InvalidProvenance);
    }
    Ok(ProjectArchiveRootFacts {
        archive_profile: PROJECT_EXPORT_ARCHIVE_PROFILE.to_owned(),
        export_id: export_id.to_owned(),
        owner_user_id: scope.owner_user_id.as_ref().to_owned(),
        project_id: scope.project_id.as_ref().to_owned(),
        snapshot_id: snapshot.snapshot_id.clone(),
        project_activity_position: snapshot.project_activity_position.to_string(),
        minimum_reader: "storyos.schema.1".to_owned(),
        maximum_reader: "storyos.schema.1".to_owned(),
        schema_catalog: "storyos.schema-catalog.v1".to_owned(),
        table_family_counts,
        serialization_profile: ARCHIVE_SERIALIZATION_PROFILE.to_owned(),
        archive_path_profile: ARCHIVE_PATH_PROFILE.to_owned(),
        digest_profile: ARCHIVE_ROOT_DIGEST_PROFILE.to_owned(),
        limit_profile_revision: "storyos.foundation.absolute.v1".to_owned(),
        provenance_status: "complete".to_owned(),
        provenance_edge_count: "0".to_owned(),
        known_purged_gaps: Vec::new(),
        created_at: created_at.to_owned(),
    })
}

async fn load_table_json(
    client: &crate::statement_cache::Client,
    table: &str,
    scope: &ProjectScope,
) -> Result<Vec<serde_json::Value>, ArchiveBuildError> {
    let sql = format!(
        "SELECT to_jsonb(source)::text
           FROM storyos.{table} AS source
          WHERE source.owner_user_id = $1::text::uuid
            AND source.project_id = $2::text::uuid"
    );
    let rows = client
        .query(
            &sql,
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(|error| archive_table_error(table, error))?;
    let mut values = Vec::with_capacity(rows.len());
    for row in rows {
        let raw: String = row.get(0);
        let value: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|error| ArchiveBuildError::Unavailable(Box::new(error)))?;
        values.push(value);
    }
    values.sort_by_cached_key(canonical_json);
    Ok(values)
}

fn classify_rows(
    rows: &[serde_json::Value],
    scope: &ProjectScope,
) -> Result<(), ArchiveBuildError> {
    let owner = scope.owner_user_id.as_ref();
    let project = scope.project_id.as_ref();
    for row in rows {
        let Some(object) = row.as_object() else {
            return Err(archive_build_error(
                ProjectArchiveBuildRefusal::InvalidProvenance,
            ));
        };
        let Some(row_owner) = object
            .get("owner_user_id")
            .and_then(serde_json::Value::as_str)
        else {
            return Err(archive_build_error(
                ProjectArchiveBuildRefusal::InvalidProvenance,
            ));
        };
        let Some(row_project) = object.get("project_id").and_then(serde_json::Value::as_str) else {
            return Err(archive_build_error(
                ProjectArchiveBuildRefusal::InvalidProvenance,
            ));
        };
        classify_export_record(
            row_owner,
            row_project,
            owner,
            project,
            /*payload_present*/ true,
            /*gap_documented*/ false,
        )
        .map_err(archive_build_error)?;
    }
    Ok(())
}

fn archive_build_error(reason: ProjectArchiveBuildRefusal) -> ArchiveBuildError {
    ArchiveBuildError::Refused(reason)
}

fn archive_table_error(table: &str, error: tokio_postgres::Error) -> ArchiveBuildError {
    ArchiveBuildError::Unavailable(Box::new(std::io::Error::other(format!("{table}: {error}"))))
}

#[cfg(test)]
#[path = "project_archive_build_tests.rs"]
pub(crate) mod tests;
