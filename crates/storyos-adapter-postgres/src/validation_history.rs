use storyos_application::ProjectScope;
use storyos_core::AcceptanceTargetResolution;

/// The Proposal Revisions whose applied Acceptances a read examines.
#[derive(Clone, Copy)]
pub(super) enum HistoryExtent<'a> {
    /// The present Revision of this Proposal.
    PresentRevision(&'a str),
    Project,
}

/// Whether the evidence of an applied Acceptance of `extent` is damaged.
pub(super) async fn history_is_damaged(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    extent: HistoryExtent<'_>,
) -> Result<bool, tokio_postgres::Error> {
    let proposal_id = match extent {
        HistoryExtent::PresentRevision(proposal_id) => Some(proposal_id),
        HistoryExtent::Project => None,
    };
    let row = client
        .query_one(
            "SELECT EXISTS (SELECT 1
               FROM storyos.acceptance_receipts AS acceptance
               JOIN storyos.domain_receipts AS domain
                 ON (domain.owner_user_id, domain.project_id, domain.receipt_id) =
                    (acceptance.owner_user_id, acceptance.project_id, acceptance.acceptance_receipt_id)
               LEFT JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.proposal_id, revision.revision_id) =
                    (acceptance.owner_user_id, acceptance.project_id, acceptance.proposal_id, acceptance.proposal_revision_id)
               LEFT JOIN storyos.validation_receipts AS validation
                 ON (validation.owner_user_id, validation.project_id, validation.validation_receipt_id,
                     validation.proposal_id, validation.proposal_revision_id) =
                    (acceptance.owner_user_id, acceptance.project_id, acceptance.validation_receipt_id,
                     acceptance.proposal_id, acceptance.proposal_revision_id)
              WHERE acceptance.owner_user_id = $1::text::uuid
                AND acceptance.project_id = $2::text::uuid AND acceptance.result = 'authoritative_applied'
                AND ($3::text IS NULL OR (acceptance.proposal_id = $3::text::uuid
                  AND acceptance.proposal_revision_id =
                  (SELECT current_revision_id FROM storyos.proposal_heads
                    WHERE (owner_user_id, project_id, proposal_id) =
                          ($1::text::uuid, $2::text::uuid, $3::text::uuid))))
                AND (revision.revision_id IS NULL OR validation.validation_receipt_id IS NULL
                  OR validation.reservation_state <> 'unresolved'
                  OR domain.prior_heads <> ARRAY[acceptance.applied_authoritative_revision_id]
                  OR (acceptance.target_resolution = 'exact_base') <>
                     (acceptance.applied_authoritative_revision_id = revision.base_authoritative_revision_id)
                  OR validation.base_authoritative_revision_id <> revision.base_authoritative_revision_id))",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref(), &proposal_id],
        )
        .await?;
    Ok(row.get(/*idx*/ 0))
}

pub(super) fn archive_history_available(
    load_rows: impl Fn(&str) -> Option<Vec<serde_json::Value>>,
) -> bool {
    let available = || -> Option<()> {
        let key = |row: &serde_json::Value, field: &str| {
            Some((
                row.get("owner_user_id")?.as_str()?.to_owned(),
                row.get("project_id")?.as_str()?.to_owned(),
                row.get(field)?.as_str()?.to_owned(),
            ))
        };
        let index = |rows: Vec<serde_json::Value>, field: &str| {
            let count = rows.len();
            let indexed = rows
                .into_iter()
                .map(|row| Some((key(&row, field)?, row)))
                .collect::<Option<std::collections::BTreeMap<_, _>>>()?;
            (indexed.len() == count).then_some(indexed)
        };
        let revisions = index(load_rows("proposal_revisions")?, "revision_id")?;
        let validations = index(load_rows("validation_receipts")?, "validation_receipt_id")?;
        let domains = index(load_rows("domain_receipts")?, "receipt_id")?;
        for acceptance in load_rows("acceptance_receipts")? {
            if acceptance.get("result")?.as_str()? != "authoritative_applied" {
                continue;
            }
            let revision = revisions.get(&key(&acceptance, "proposal_revision_id")?)?;
            let validation = validations.get(&key(&acceptance, "validation_receipt_id")?)?;
            let domain = domains.get(&key(&acceptance, "acceptance_receipt_id")?)?;
            let base = revision.get("base_authoritative_revision_id")?.as_str()?;
            let applied = acceptance
                .get("applied_authoritative_revision_id")?
                .as_str()?;
            let resolution = AcceptanceTargetResolution::from_code(
                acceptance.get("target_resolution")?.as_str()?,
            )?;
            if domain.get("prior_heads")? != &serde_json::json!([applied])
                || (resolution == AcceptanceTargetResolution::ExactBase) != (applied == base)
                || validation.get("base_authoritative_revision_id")?.as_str()? != base
                || validation.get("reservation_state")?.as_str()? != "unresolved"
                || validation.get("proposal_revision_id")?
                    != acceptance.get("proposal_revision_id")?
                || validation.get("proposal_id")? != acceptance.get("proposal_id")?
            {
                return None;
            }
        }
        Some(())
    };
    available().is_some()
}
