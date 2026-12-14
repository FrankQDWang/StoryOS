use std::collections::BTreeMap;
use std::fmt::Debug;
use std::future::Future;
use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AdmittedProjectCommand, ArchiveExportOperation, ArchiveExportRefusal, ArchiveExportWorkStore,
    ClaimedArchiveExport, ClaimedReadableExport, CompleteArchiveExport, CompleteReadableExport,
    ExportHumanReadableManuscriptInput, ExportOperationReader, ExportProjectArchiveInput,
    PROJECT_EXPORT_ARCHIVE_PATH_PROFILE, PROJECT_EXPORT_ARCHIVE_PROFILE, ProjectCommandEnvelope,
    ProjectCommandError, ReadableExportOperation, ReadableExportWorkStore, RefusableCommandError,
    VerifiedExportArchive,
};
use storyos_core::ProjectArchiveBuildRefusal;
use uuid::Uuid;

use crate::PostgresProjectReader;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, SequenceError, issued, run_without_foreign_keys, seed_project, stores,
    with_new_request_ids,
};

/// The result of one Worker settlement of an admitted export.
#[derive(Debug, PartialEq)]
enum Settled {
    Ready,
    Failed,
}

type Admitted<E> = AdmittedProjectCommand<<E as ExportInput>::Work>;
type Admit<E> = Result<Admitted<E>, <E as ExportInput>::Error>;

/// The input of one export of the admit step, with the export facts that the contract rows use.
trait ExportInput: Clone + Sized {
    type Work: Clone + Debug + PartialEq;
    type Error: SequenceError + Debug;
    const ROUTE: Route;
    /// The table of the admitted operation row.
    const OPERATIONS: &'static str;

    fn new(export_id: String) -> Self;
    fn export_id(&self) -> &str;
    /// The admitted work of a first use that pins the Snapshot of `admitted`.
    fn work(&self, admitted: &Self::Work) -> Self::Work;
    fn snapshot_id(work: &Self::Work) -> &str;
    fn admit(
        &self,
        store: &PostgresProjectReader,
        envelope: &ProjectCommandEnvelope,
    ) -> impl Future<Output = Admit<Self>> + Send;
    /// Settles the admitted export through the Worker store. The settlement clears its wakeup.
    fn settle(
        store: &PostgresProjectReader,
        envelope: &ProjectCommandEnvelope,
        admitted: &Admitted<Self>,
    ) -> impl Future<Output = Settled> + Send;
}

/// The Worker claim of one admitted export. Both exports have the same claim fields.
macro_rules! claim {
    ($claim:ident, $envelope:expr, $admitted:expr) => {
        $claim {
            project_scope: $envelope.project_scope.clone(),
            export_id: $admitted.work.export_id.clone(),
            fence_token: 0,
            source_snapshot_id: $admitted.work.source_snapshot.snapshot_id.clone(),
            author_command_admission_id: $admitted.author_command_admission_id.clone(),
            command_id: $admitted.command_id.clone(),
            idempotency_key: $envelope.challenge_binding.idempotency_key.clone(),
        }
    };
}

impl ExportInput for ExportHumanReadableManuscriptInput {
    type Work = ReadableExportOperation;
    type Error = ProjectCommandError;
    const ROUTE: Route = Route {
        kind: CommandKind::ExportHumanReadableManuscript,
        method: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_METHOD,
        path: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_PATH,
        schema: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_REQUEST_SCHEMA_ID,
    };
    const OPERATIONS: &'static str = "human_readable_manuscript_export_operations";

    fn new(export_id: String) -> Self {
        Self { export_id }
    }

    fn export_id(&self) -> &str {
        &self.export_id
    }

    fn work(&self, admitted: &ReadableExportOperation) -> ReadableExportOperation {
        ReadableExportOperation {
            export_id: self.export_id.clone(),
            source_snapshot: admitted.source_snapshot.clone(),
        }
    }

    fn snapshot_id(work: &ReadableExportOperation) -> &str {
        &work.source_snapshot.snapshot_id
    }

    async fn admit(
        &self,
        store: &PostgresProjectReader,
        envelope: &ProjectCommandEnvelope,
    ) -> Admit<Self> {
        store.export_human_readable_manuscript(envelope, self).await
    }

    async fn settle(
        store: &PostgresProjectReader,
        envelope: &ProjectCommandEnvelope,
        admitted: &Admitted<Self>,
    ) -> Settled {
        let claim = claim!(ClaimedReadableExport, envelope, admitted);
        match store.complete_readable_export(&claim).await.unwrap() {
            CompleteReadableExport::SettledReady => Settled::Ready,
            CompleteReadableExport::SettledFailed => Settled::Failed,
            CompleteReadableExport::AlreadySettled => panic!("the export was already settled"),
        }
    }
}

impl ExportInput for ExportProjectArchiveInput {
    type Work = ArchiveExportOperation;
    type Error = RefusableCommandError<ArchiveExportRefusal>;
    const ROUTE: Route = Route {
        kind: CommandKind::ExportProjectArchive,
        method: storyos_contracts::EXPORT_PROJECT_ARCHIVE_METHOD,
        path: storyos_contracts::EXPORT_PROJECT_ARCHIVE_PATH,
        schema: storyos_contracts::EXPORT_PROJECT_ARCHIVE_REQUEST_SCHEMA_ID,
    };
    const OPERATIONS: &'static str = "project_export_operations";

    fn new(export_id: String) -> Self {
        Self { export_id }
    }

    fn export_id(&self) -> &str {
        &self.export_id
    }

    fn work(&self, admitted: &ArchiveExportOperation) -> ArchiveExportOperation {
        ArchiveExportOperation {
            export_id: self.export_id.clone(),
            archive_profile: PROJECT_EXPORT_ARCHIVE_PROFILE.to_owned(),
            archive_path_profile: PROJECT_EXPORT_ARCHIVE_PATH_PROFILE.to_owned(),
            source_snapshot: admitted.source_snapshot.clone(),
        }
    }

    fn snapshot_id(work: &ArchiveExportOperation) -> &str {
        &work.source_snapshot.snapshot_id
    }

    async fn admit(
        &self,
        store: &PostgresProjectReader,
        envelope: &ProjectCommandEnvelope,
    ) -> Admit<Self> {
        store.export_project_archive(envelope, self).await
    }

    async fn settle(
        store: &PostgresProjectReader,
        envelope: &ProjectCommandEnvelope,
        admitted: &Admitted<Self>,
    ) -> Settled {
        let claim = claim!(ClaimedArchiveExport, envelope, admitted);
        match store.complete_archive_export(&claim).await.unwrap() {
            CompleteArchiveExport::SettledReady => Settled::Ready,
            CompleteArchiveExport::SettledFailed => Settled::Failed,
            CompleteArchiveExport::AlreadySettled => panic!("the export was already settled"),
        }
    }
}

async fn export<E: ExportInput>(
    store: &PostgresProjectReader,
    call: &CommandCall<E>,
) -> Result<Admitted<E>, ProjectCommandError> {
    call.input
        .admit(store, &call.envelope)
        .await
        .map_err(SequenceError::sequence)
}

/// One export of a new Project.
async fn export_call<E: ExportInput>(store: &PostgresProjectReader, base: u16) -> CommandCall<E> {
    let scope = seed_project(store, &format!("{base:04x}")).await;
    issued(
        store,
        &scope,
        base + 9,
        &E::ROUTE,
        E::new(Uuid::now_v7().to_string()),
    )
    .await
}

/// An exact retry with new request and export identities, as the Server sends it.
fn retry<E: ExportInput>(call: &CommandCall<E>) -> CommandCall<E> {
    let mut retry = with_new_request_ids(call);
    retry.input = E::new(Uuid::now_v7().to_string());
    retry
}

async fn settle<E: ExportInput>(
    store: &PostgresProjectReader,
    call: &CommandCall<E>,
    admitted: &Admitted<E>,
) -> Settled {
    E::settle(store, &call.envelope, admitted).await
}

/// Counts the Admission, operation, Pinned Export Source, Receipt, and Project Activity rows of
/// one call, and reads its fence state and its unused Challenge count.
async fn admitted_rows<E: ExportInput>(
    admin: &Client,
    call: &CommandCall<E>,
) -> ([i64; 6], Option<String>) {
    let row = admin
        .query_one(
            &format!(
                "SELECT (SELECT count(*) FROM storyos.author_command_admissions
                      WHERE idempotency_key = $1::text::uuid
                        AND action_class = 'explicit_project_command'),
                    (SELECT count(*) FROM storyos.{}
                      WHERE idempotency_key = $1::text::uuid),
                    (SELECT count(*) FROM storyos.pinned_export_sources
                      WHERE export_id = $2::text::uuid),
                    (SELECT count(*) FROM storyos.domain_receipts
                      WHERE idempotency_key = $1::text::uuid),
                    (SELECT count(*) FROM storyos.project_activity_event_payloads
                      WHERE project_id = $3::text::uuid),
                    (SELECT count(*) FROM storyos.project_command_challenges
                      WHERE idempotency_key = $1::text::uuid AND consumed_at IS NULL),
                    (SELECT outcome_kind || ' ' || coalesce(acknowledgement_format, 'none')
                       FROM storyos.command_idempotency WHERE idempotency_key = $1::text::uuid)",
                E::OPERATIONS
            ),
            &[
                &call.envelope.challenge_binding.idempotency_key,
                &call.input.export_id(),
                &call.envelope.project_scope.project_id.as_ref(),
            ],
        )
        .await
        .unwrap();
    (
        [0, 1, 2, 3, 4, 5].map(|index| row.get(index)),
        row.get(/*idx*/ 6),
    )
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_admit_step_keeps_the_fence_open_and_replays_the_first_admission() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    keeps_the_fence_open::<ExportHumanReadableManuscriptInput>(/*base*/ 0xe600).await;
    keeps_the_fence_open::<ExportProjectArchiveInput>(/*base*/ 0xc600).await;
}

async fn keeps_the_fence_open<E: ExportInput>(base: u16) {
    let (store, admin) = stores().await;
    let ready = export_call::<E>(&store, base).await;
    let ([.., activity_before, _], _) = admitted_rows(&admin, &ready).await;
    let first = export(&store, &ready).await.unwrap();
    let open = admitted_rows(&admin, &ready).await;
    let in_progress = export(&store, &retry(&ready)).await.unwrap();
    let ready_settlement = settle(&store, &ready, &first).await;
    let after_ready = export(&store, &retry(&ready)).await.unwrap();

    let refused = export_call::<E>(&store, base + 0x10).await;
    let refused_first = export(&store, &refused).await.unwrap();
    run_without_foreign_keys(
        &admin,
        &format!(
            "DELETE FROM storyos.pinned_export_sources WHERE export_id = '{}'",
            refused.input.export_id()
        ),
    )
    .await;
    let refused_settlement = settle(&store, &refused, &refused_first).await;
    let after_refusal = export(&store, &retry(&refused)).await.unwrap();
    let key = &refused.envelope.challenge_binding.idempotency_key;
    // The Receipt shape check refuses these settlements, so the row is written without it.
    let shape = admin
        .query_one(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint
              WHERE conname = 'domain_receipts_result_shape'",
            &[],
        )
        .await
        .unwrap()
        .get::<_, String>(/*idx*/ 0);
    admin
        .batch_execute(
            "ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape",
        )
        .await
        .unwrap();
    let mut unknown = Vec::new();
    for (result_kind, reason) in [
        ("refused", "unknown_reason"),
        // The removed one-way archive command had this settlement reason, so an old Receipt of it does not decode.
        ("refused", "archived_project"),
        ("conflicted", "pinned_export_source_unavailable"),
        ("refused", "pinned_export_source_unavailable"),
    ] {
        run_without_foreign_keys(
            &admin,
            &format!(
                "UPDATE storyos.domain_receipts
                    SET result_kind = '{result_kind}',
                        result_payload = '{{\"reason\":\"{reason}\"}}'::jsonb
                  WHERE idempotency_key = '{key}'"
            ),
        )
        .await;
        unknown.push(export(&store, &retry(&refused)).await);
    }
    admin
        .batch_execute(&format!(
            "ALTER TABLE storyos.domain_receipts
               ADD CONSTRAINT domain_receipts_result_shape {shape}"
        ))
        .await
        .unwrap();
    let restored = unknown.pop().unwrap().unwrap();

    assert_eq!(
        first,
        AdmittedProjectCommand {
            command_id: ready.envelope.ids.command_id.clone(),
            author_command_admission_id: ready.envelope.ids.author_command_admission_id.clone(),
            work: ready.input.work(&first.work),
            response: first.response.clone(),
        }
    );
    assert_eq!(
        open,
        (
            [1, 1, 1, 0, activity_before, 0],
            Some("in_progress command_response_project.v1".to_owned())
        )
    );
    assert_eq!(in_progress, first);
    assert_eq!(ready_settlement, Settled::Ready);
    assert_eq!(after_ready, first);
    assert_eq!(refused_settlement, Settled::Failed);
    assert_eq!(after_refusal, refused_first);
    assert_eq!(restored, refused_first);
    assert!(
        unknown
            .iter()
            .all(|retry| matches!(retry, Err(ProjectCommandError::BindingConflict))),
        "an unknown settlement must give a binding conflict: {unknown:?}"
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_admission_writes_no_row_and_keeps_the_challenge_unused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    writes_no_row::<ExportHumanReadableManuscriptInput>(/*base*/ 0xe620).await;
    writes_no_row::<ExportProjectArchiveInput>(/*base*/ 0xc620).await;
}

async fn writes_no_row<E: ExportInput>(base: u16) {
    let (store, admin) = stores().await;
    let failing = export_call::<E>(&store, base).await;
    let ([.., activity_before, _], _) = admitted_rows(&admin, &failing).await;
    // A Pinned Export Source with the export identity fails the last work row insert.
    let scope = &failing.envelope.project_scope;
    let conflicting = format!(
        "INSERT INTO storyos.pinned_export_sources
           (owner_user_id, project_id, export_id, source_snapshot_id, completeness_profile,
            facts, facts_sha256)
         VALUES ('{}', '{}', '{}', '{}', 'human_readable_manuscript', '{{}}', repeat('0', 64))",
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        failing.input.export_id(),
        Uuid::now_v7(),
    );
    run_without_foreign_keys(&admin, &conflicting).await;
    let failed = failing.input.admit(&store, &failing.envelope).await;
    run_without_foreign_keys(
        &admin,
        &format!(
            "DELETE FROM storyos.pinned_export_sources WHERE export_id = '{}'",
            failing.input.export_id()
        ),
    )
    .await;
    let failed = failed.map_err(SequenceError::sequence);
    let failed_rows = admitted_rows(&admin, &failing).await;
    let after_failure = export(&store, &failing).await.unwrap();
    settle(&store, &failing, &after_failure).await;

    assert!(
        matches!(failed, Err(ProjectCommandError::Unavailable(_))),
        "a failed work row insert must give a store fault: {failed:?}"
    );
    assert_eq!(
        failed_rows,
        (
            [0, 0, 0, 0, activity_before, 1],
            Some("pending none".to_owned())
        )
    );
    assert_eq!(after_failure.work, failing.input.work(&after_failure.work));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn pre_capture_and_damaged_admission_evidence_give_different_errors() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    damaged_evidence::<ExportHumanReadableManuscriptInput>(/*first_base*/ 0xe640).await;
    damaged_evidence::<ExportProjectArchiveInput>(/*first_base*/ 0xc640).await;
}

async fn damaged_evidence<E: ExportInput>(first_base: u16) {
    let (store, admin) = stores().await;
    let mut faults = Vec::new();
    for (base, settled) in [(first_base, false), (first_base + 0x10, true)] {
        let call = export_call::<E>(&store, base).await;
        let first = export(&store, &call).await.unwrap();
        if settled {
            settle(&store, &call, &first).await;
        }
        let key = &call.envelope.challenge_binding.idempotency_key;
        let captured = admin
            .query_one(
                "SELECT response_project::text FROM storyos.command_idempotency
                  WHERE idempotency_key = $1::text::uuid",
                &[key],
            )
            .await
            .unwrap()
            .get::<_, String>(/*idx*/ 0);
        let fence = format!(
            "UPDATE storyos.command_idempotency
                SET acknowledgement_format = 'command_response_project.v1',
                    response_project = '{captured}'::jsonb"
        );
        let operation = format!(
            "UPDATE storyos.{}
                SET source_snapshot_id = '{}'",
            E::OPERATIONS,
            E::snapshot_id(&first.work)
        );
        for (damage, restore) in [
            (
                "UPDATE storyos.command_idempotency
                    SET acknowledgement_format = NULL, response_project = NULL"
                    .to_owned(),
                &fence,
            ),
            (
                "UPDATE storyos.command_idempotency
                    SET response_project = '{\"broken\":true}'::jsonb"
                    .to_owned(),
                &fence,
            ),
            (
                format!(
                    "UPDATE storyos.{}
                        SET source_snapshot_id = '{}'",
                    E::OPERATIONS,
                    Uuid::now_v7()
                ),
                &operation,
            ),
        ] {
            let at_key = format!(" WHERE idempotency_key = '{key}'");
            run_without_foreign_keys(&admin, &format!("{damage}{at_key}")).await;
            faults.push(match export(&store, &retry(&call)).await {
                Err(ProjectCommandError::HistoricalAcknowledgementUnavailable) => "historical",
                Err(ProjectCommandError::Unavailable(_)) => "damaged",
                other => panic!("unexpected retry result {other:?}"),
            });
            run_without_foreign_keys(&admin, &format!("{restore}{at_key}")).await;
        }
        faults.push(match export(&store, &retry(&call)).await {
            Ok(retried) if retried == first => "restored",
            other => panic!("unexpected retry result {other:?}"),
        });
        if !settled {
            settle(&store, &call, &first).await;
        }
    }

    assert_eq!(
        faults,
        ["historical", "damaged", "damaged", "restored"].repeat(2)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_archive_build_refusal_writes_no_row_and_the_archive_pins_its_own_admission() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = export_call::<ExportProjectArchiveInput>(&store, /*base*/ 0xc660).await;
    let scope = &call.envelope.project_scope;
    // An applied Acceptance of a missing Proposal Revision has no valid provenance.
    let acceptance = format!(
        "INSERT INTO storyos.acceptance_receipts
           (owner_user_id, project_id, acceptance_receipt_id, proposal_id, proposal_revision_id,
            validation_receipt_id, selected_operation_id, selected_operation_ids, result,
            applied_authoritative_revision_id, target_resolution)
         SELECT owner_user_id, project_id, receipt_id, '{proposal}', '{revision}', '{validation}',
                '{operation}', ARRAY['{operation}']::uuid[], 'authoritative_applied',
                '{revision}', 'exact_base'
           FROM storyos.domain_receipts WHERE project_id = '{project}' LIMIT 1",
        project = scope.project_id.as_ref(),
        proposal = Uuid::now_v7(),
        revision = Uuid::now_v7(),
        validation = Uuid::now_v7(),
        operation = Uuid::now_v7(),
    );
    run_without_foreign_keys(&admin, &acceptance).await;
    let refused = call.input.admit(&store, &call.envelope).await;
    let ([admissions, operations, sources, receipts, _, unused], fence) =
        admitted_rows(&admin, &call).await;
    run_without_foreign_keys(
        &admin,
        &format!(
            "DELETE FROM storyos.acceptance_receipts WHERE project_id = '{}'",
            scope.project_id.as_ref()
        ),
    )
    .await;
    let admitted = export(&store, &call).await.unwrap();
    let pinned: i64 = admin
        .query_one(
            "SELECT count(*)
               FROM storyos.pinned_export_sources AS source,
                    jsonb_array_elements(source.facts->'families') AS family,
                    jsonb_array_elements(family->'rows') AS family_row
              WHERE source.export_id = $1::text::uuid
                AND ((family->>'table' = 'author_command_admissions'
                      AND family_row->>'author_command_admission_id' = $2)
                  OR (family->>'table' = 'project_export_operations'
                      AND family_row->>'export_id' = $1))",
            &[
                &admitted.work.export_id,
                &admitted.author_command_admission_id,
            ],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    settle(&store, &call, &admitted).await;

    assert!(
        matches!(
            refused,
            Err(RefusableCommandError::RefusedBeforeAdmission(
                ArchiveExportRefusal::ArchiveBuild(ProjectArchiveBuildRefusal::InvalidProvenance)
            ))
        ),
        "a family without valid provenance must refuse before the Admission: {refused:?}"
    );
    assert_eq!(
        ([admissions, operations, sources, receipts, unused], fence),
        ([0, 0, 0, 0, 1], Some("pending none".to_owned()))
    );
    assert_eq!(pinned, 2);
}

/// The admit step of a readable export on a warm connection: the Challenge transaction, the
/// Admission, the work rows, and the response record that `record_admitted` writes with its
/// Project read in one statement (#2065).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_admit_step_of_a_readable_export_on_a_warm_connection_waits_13_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    // The first export prepares each statement on the connection.
    let warm = export_call::<ExportHumanReadableManuscriptInput>(&store, /*base*/ 0xe680).await;
    export(&store, &warm).await.unwrap();
    let call = export_call::<ExportHumanReadableManuscriptInput>(&store, /*base*/ 0xe6a0).await;

    let (admitted, waits) = crate::statement_cache::waits::counted(export(&store, &call)).await;

    admitted.unwrap();
    assert_eq!(waits, 13);
}

/// The count of Pinned Export Sources of the export of `call`.
async fn sources<E: ExportInput>(admin: &Client, call: &CommandCall<E>) -> i64 {
    let ([_, _, sources, ..], _) = admitted_rows(admin, call).await;
    sources
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_settlement_discards_its_pinned_export_source_with_each_outcome() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    discards_the_source::<ExportHumanReadableManuscriptInput>(/*base*/ 0xe6e0).await;
    discards_the_source::<ExportProjectArchiveInput>(/*base*/ 0xc760).await;
}

async fn discards_the_source<E: ExportInput>(base: u16) {
    let (store, admin) = stores().await;
    let ready = export_call::<E>(&store, base).await;
    let failed = issued(
        &store,
        &ready.envelope.project_scope,
        base + 1,
        &E::ROUTE,
        E::new(Uuid::now_v7().to_string()),
    )
    .await;
    let ready_work = export(&store, &ready).await.unwrap();
    let failed_work = export(&store, &failed).await.unwrap();
    let admitted = [
        sources(&admin, &ready).await,
        sources(&admin, &failed).await,
    ];
    let ready_settlement = settle(&store, &ready, &ready_work).await;
    let open = sources(&admin, &failed).await;
    // A digest that does not match the facts makes the source unavailable, so the export settles failed.
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.pinned_export_sources SET facts_sha256 = repeat('0', 64)
              WHERE export_id = '{}'",
            failed.input.export_id()
        ),
    )
    .await;
    let failed_settlement = settle(&store, &failed, &failed_work).await;

    assert_eq!(
        (
            admitted,
            ready_settlement,
            open,
            failed_settlement,
            [
                sources(&admin, &ready).await,
                sources(&admin, &failed).await
            ]
        ),
        ([1, 1], Settled::Ready, 1, Settled::Failed, [0, 0])
    );
}

/// The byte length of each entry of one stored archive, with each timestamp text made empty: the database writes a
/// timestamp with a varying count of fraction digits.
async fn archive_entry_sizes(admin: &Client, export_id: &str) -> BTreeMap<String, usize> {
    admin
        .query(
            "SELECT path, payload FROM storyos.project_export_entries
              WHERE export_id = $1::text::uuid",
            &[&export_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| {
            let mut rows: serde_json::Value =
                serde_json::from_slice(&row.get::<_, Vec<u8>>(/*idx*/ 1)).unwrap();
            empty_timestamps(&mut rows);
            (row.get(/*idx*/ 0), rows.to_string().len())
        })
        .collect()
}

fn empty_timestamps(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::String(text) if is_timestamp(text) => text.clear(),
        serde_json::Value::Array(items) => items.iter_mut().for_each(empty_timestamps),
        serde_json::Value::Object(fields) => fields.values_mut().for_each(empty_timestamps),
        _ => {}
    }
}

fn is_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() >= 20
        && [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')]
            .iter()
            .all(|(index, separator)| bytes[*index] == *separator)
        && [0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18]
            .iter()
            .all(|index| bytes[*index].is_ascii_digit())
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_archive_export_adds_the_same_rows_to_the_next_archive() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let first = export_call::<ExportProjectArchiveInput>(&store, /*base*/ 0xc780).await;
    let mut archives = Vec::new();
    for index in 0..5 {
        let call = if index == 0 {
            first.clone()
        } else {
            issued(
                &store,
                &first.envelope.project_scope,
                0xc780 + index,
                &ExportProjectArchiveInput::ROUTE,
                ExportProjectArchiveInput::new(Uuid::now_v7().to_string()),
            )
            .await
        };
        let admitted = export(&store, &call).await.unwrap();
        assert_eq!(settle(&store, &call, &admitted).await, Settled::Ready);
        archives.push(archive_entry_sizes(&admin, call.input.export_id()).await);
    }
    let growth = |from: usize| {
        archives[from]
            .iter()
            .map(|(path, size)| (path.clone(), archives[from + 1][path] - size))
            .collect::<BTreeMap<_, _>>()
    };

    assert_eq!(
        archives[4].keys().collect::<Vec<_>>(),
        archives[0].keys().collect::<Vec<_>>()
    );
    assert_eq!(
        [growth(1), growth(2), growth(3)],
        [growth(0), growth(0), growth(0)]
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_archive_with_the_source_family_of_an_earlier_package_settles_and_packs() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = export_call::<ExportProjectArchiveInput>(&store, /*base*/ 0xc7e0).await;
    let admitted = export(&store, &call).await.unwrap();
    // The admission of an earlier package also pinned the family of the Pinned Export Sources.
    let export_id = call.input.export_id();
    let facts: String = admin
        .query_one(
            "SELECT facts::text FROM storyos.pinned_export_sources WHERE export_id = $1::text::uuid",
            &[&export_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let mut facts: serde_json::Value = serde_json::from_str(&facts).unwrap();
    facts["families"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "table": "pinned_export_sources",
            "path": "canonical/pinned_export_sources.json",
            "rows": [],
        }));
    let facts = storyos_core::canonical_json(&facts);
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.pinned_export_sources
                SET facts = '{}'::jsonb, facts_sha256 = '{}'
              WHERE export_id = '{export_id}'",
            facts.replace('\'', "''"),
            crate::author_edit::sha256_hex(facts.as_bytes()),
        ),
    )
    .await;
    let settled = settle(&store, &call, &admitted).await;
    let packed = store
        .read_verified_export_archive(&call.envelope.project_scope, export_id)
        .await
        .unwrap();
    let family: i64 = admin
        .query_one(
            "SELECT count(*) FROM storyos.project_export_entries
              WHERE export_id = $1::text::uuid AND path = 'canonical/pinned_export_sources.json'",
            &[&export_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);

    assert_eq!(
        (
            settled,
            matches!(packed, VerifiedExportArchive::Ready(_)),
            family
        ),
        (Settled::Ready, true, 1)
    );
}
