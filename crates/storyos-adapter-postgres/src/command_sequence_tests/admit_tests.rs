use std::fmt::Debug;
use std::future::Future;
use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    AdmittedProjectCommand, ArchiveExportOperation, ArchiveExportRefusal, ArchiveExportWorkStore,
    ClaimedArchiveExport, ClaimedReadableExport, CompleteArchiveExport, CompleteReadableExport,
    CreateProjectError, DeleteChapterInput, ExportHumanReadableManuscriptError,
    ExportHumanReadableManuscriptInput, ExportProjectArchiveInput,
    PROJECT_EXPORT_ARCHIVE_PATH_PROFILE, PROJECT_EXPORT_ARCHIVE_PROFILE, ProjectCommandEnvelope,
    ProjectCommandError, ReadableExportExtent, ReadableExportOperation,
    ReadableExportSelectionChanged, ReadableExportWorkStore, RefusableCommandError,
};
use storyos_core::ProjectArchiveBuildRefusal;
use uuid::Uuid;

use crate::PostgresProjectReader;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    DELETE_CHAPTER, create_volume_call, delete_chapter, new_chapter, new_volume,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, SequenceError, create_project_command, create_project_issue, issued,
    run_without_foreign_keys, seed_project, stores, with_new_request_ids,
};
use crate::shared_tests::failing_write::with_skipped_update;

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
            idempotency_key: $envelope.command_binding.idempotency_key.clone(),
        }
    };
}

impl ExportInput for ExportHumanReadableManuscriptInput {
    type Work = ReadableExportOperation;
    type Error = ExportHumanReadableManuscriptError;
    const ROUTE: Route = Route {
        kind: CommandKind::ExportHumanReadableManuscript,
        method: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_METHOD,
        path: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_PATH,
        schema: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_REQUEST_SCHEMA_ID,
    };
    const OPERATIONS: &'static str = "human_readable_manuscript_export_operations";

    fn new(export_id: String) -> Self {
        Self {
            export_id,
            extent: ReadableExportExtent::EachChapter,
        }
    }

    fn export_id(&self) -> &str {
        &self.export_id
    }

    fn work(&self, admitted: &ReadableExportOperation) -> ReadableExportOperation {
        ReadableExportOperation {
            export_id: self.export_id.clone(),
            export_profile: admitted.export_profile.clone(),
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
/// one call, and reads its fence state.
async fn admitted_rows<E: ExportInput>(
    admin: &Client,
    call: &CommandCall<E>,
) -> ([i64; 5], Option<String>) {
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
                    (SELECT outcome_kind || ' ' || coalesce(acknowledgement_format, 'none')
                       FROM storyos.command_idempotency WHERE idempotency_key = $1::text::uuid)",
                E::OPERATIONS
            ),
            &[
                &call.envelope.command_binding.idempotency_key,
                &call.input.export_id(),
                &call.envelope.project_scope.project_id.as_ref(),
            ],
        )
        .await
        .unwrap();
    (
        [0, 1, 2, 3, 4].map(|index| row.get(index)),
        row.get(/*idx*/ 5),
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
    let ([.., activity_before], _) = admitted_rows(&admin, &ready).await;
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
    let key = &refused.envelope.command_binding.idempotency_key;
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
            [1, 1, 1, 0, activity_before],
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
async fn a_failed_admission_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    writes_no_row::<ExportHumanReadableManuscriptInput>(/*base*/ 0xe620).await;
    writes_no_row::<ExportProjectArchiveInput>(/*base*/ 0xc620).await;
}

async fn writes_no_row<E: ExportInput>(base: u16) {
    let (store, admin) = stores().await;
    let failing = export_call::<E>(&store, base).await;
    let ([.., activity_before], _) = admitted_rows(&admin, &failing).await;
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
    assert_eq!(failed_rows, ([0, 0, 0, 0, activity_before], None));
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
        let key = &call.envelope.command_binding.idempotency_key;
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
    let ([admissions, operations, sources, receipts, _], fence) =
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
        ([admissions, operations, sources, receipts], fence),
        ([0, 0, 0, 0], None)
    );
    assert_eq!(pinned, 2);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_selection_refusal_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The Project has a live Chapter and a deleted Chapter. Another Project has a live Chapter.
    let scope = seed_project(&store, "e6c0").await;
    let volume = new_volume(&store, &scope, 0xe6c1, /*expected_tree_revision*/ 1).await;
    let live = new_chapter(&store, &scope, 0xe6c2, &volume, 2).await;
    let deleted = new_chapter(&store, &scope, 0xe6c3, &volume, 3).await;
    let delete = DeleteChapterInput {
        chapter_id: deleted.clone(),
        expected_tree_revision: 4,
    };
    delete_chapter(
        &store,
        &issued(&store, &scope, 0xe6c4, &DELETE_CHAPTER, delete).await,
    )
    .await
    .unwrap();
    let other_scope = seed_project(&store, "e6d0").await;
    let other_volume = new_volume(&store, &other_scope, 0xe6d1, 1).await;
    let other = new_chapter(&store, &other_scope, 0xe6d2, &other_volume, 2).await;
    let mut call = issued(
        &store,
        &scope,
        0xe6c9,
        &ExportHumanReadableManuscriptInput::ROUTE,
        ExportHumanReadableManuscriptInput::new(Uuid::now_v7().to_string()),
    )
    .await;

    let mut refusals = Vec::new();
    for (name, chapter_id) in [
        ("unknown", Uuid::now_v7().to_string()),
        ("deleted", deleted.as_ref().to_owned()),
        ("another Project", other.as_ref().to_owned()),
    ] {
        call.input.extent = ReadableExportExtent::SelectedChapters(vec![chapter_id]);
        let refused = call.input.admit(&store, &call.envelope).await;
        let ([admissions, operations, sources, receipts, _], fence) =
            admitted_rows(&admin, &call).await;
        refusals.push((
            name,
            matches!(
                refused,
                Err(RefusableCommandError::RefusedBeforeAdmission(
                    ReadableExportSelectionChanged
                ))
            ),
            [admissions, operations, sources, receipts],
            fence,
        ));
    }
    call.input.extent = ReadableExportExtent::SelectedChapters(vec![live.as_ref().to_owned()]);
    let admitted = export(&store, &call).await.unwrap();
    settle(&store, &call, &admitted).await;

    assert_eq!(
        refusals,
        [
            ("unknown", true, [0, 0, 0, 0], None),
            ("deleted", true, [0, 0, 0, 0], None),
            ("another Project", true, [0, 0, 0, 0], None),
        ],
        "a Chapter that the live tree of the Project does not have refuses before the Admission"
    );
}

/// The admit step of a readable export on a warm connection: the claim of the key, the
/// Admission, the work rows, and the response record that `record_admitted` writes with its
/// Project read in one statement (#2065).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_admit_step_of_a_readable_export_on_a_warm_connection_waits_11_times() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    // The first export prepares each statement on the connection.
    let warm = export_call::<ExportHumanReadableManuscriptInput>(&store, /*base*/ 0xe680).await;
    export(&store, &warm).await.unwrap();
    let call = export_call::<ExportHumanReadableManuscriptInput>(&store, /*base*/ 0xe6a0).await;

    let (admitted, waits) = crate::statement_cache::waits::counted(export(&store, &call)).await;

    admitted.unwrap();
    assert_eq!(waits, 11);
}

/// A key row that does not change rolls the command back: a new Volume, an export, and each of the
/// two keys of a new Project.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_key_that_does_not_settle_leaves_no_admission() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let volume = create_volume_call(&store, /*base*/ 0x1ae0).await;
    let call = export_call::<ExportHumanReadableManuscriptInput>(&store, /*base*/ 0x1d40).await;
    let project = |suffix| {
        let id = format!("018f0000-0000-7001-8000-00000000{suffix}");
        let issue = create_project_issue("018f0000-0000-7001-8000-000000000001", &id, suffix);
        create_project_command(issue, suffix)
    };
    let projects = ["1d60", "1d61"].map(project);
    let keys = [
        &volume.envelope.command_binding.idempotency_key,
        &call.envelope.command_binding.idempotency_key,
        &projects[0].command_binding.idempotency_key,
        &projects[1].command_binding.idempotency_key,
    ];
    let when = keys.map(|key| format!("NEW.idempotency_key = '{key}'::uuid"));
    let command_keys = "storyos.command_idempotency";
    let project_keys = "storyos.create_project_idempotency";
    let volume = store.create_volume(&volume.envelope, &volume.input);
    let volume = with_skipped_update(&admin, command_keys, &when[0], volume).await;
    let work = with_skipped_update(&admin, command_keys, &when[1], export(&store, &call)).await;
    let first = store.create_project(&projects[0]);
    let first = with_skipped_update(&admin, command_keys, &when[2], first).await;
    let second = store.create_project(&projects[1]);
    let second = with_skipped_update(&admin, project_keys, &when[3], second).await;
    assert!(matches!(
        volume.map_err(SequenceError::sequence),
        Err(ProjectCommandError::Unavailable(_))
    ));
    assert!(matches!(
        work.map_err(SequenceError::sequence),
        Err(ProjectCommandError::Unavailable(_))
    ));
    assert!(matches!(first, Err(CreateProjectError::Unavailable(_))));
    assert!(matches!(second, Err(CreateProjectError::Unavailable(_))));
    let admissions = "SELECT count(*) FROM storyos.author_command_admissions
                       WHERE idempotency_key = ANY ($1::text[]::uuid[])";
    let admissions = admin.query_one(admissions, &[&keys.to_vec()]).await;
    assert_eq!(admissions.unwrap().get::<_, i64>(/*idx*/ 0), 0);
}
