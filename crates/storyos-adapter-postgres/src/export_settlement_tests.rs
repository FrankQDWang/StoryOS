//! The Worker settlement of an admitted export and the archive build: the settlement discards the Pinned Export
//! Source, and an archive holds no Pinned Export Source (#2267).

use std::collections::BTreeMap;

use storyos_application::{
    ArchiveExportWorkStore, ClaimedArchiveExport, ClaimedReadableExport, CompleteArchiveExport,
    CompleteReadableExport, ExportHumanReadableManuscriptInput, ExportOperationReader,
    ExportProjectArchiveInput, ProjectCommandEnvelope, ProjectScope, ReadableExportExtent,
    ReadableExportWorkStore, VerifiedExportArchive,
};
use storyos_contracts::CommandKind;
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{
    Route, issued, run_without_foreign_keys, seed_project, stores,
};
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::Client;

/// The kind of one export.
#[derive(Clone, Copy)]
enum Kind {
    Readable,
    Archive,
}

/// The result of one Worker settlement of an admitted export.
#[derive(Debug, PartialEq)]
enum Settled {
    Ready,
    Failed,
}

/// One admitted export, with the facts of its Worker claim.
struct Admitted {
    kind: Kind,
    envelope: ProjectCommandEnvelope,
    export_id: String,
    snapshot_id: String,
    admission_id: String,
    command_id: String,
}

const READABLE: Route = Route {
    kind: CommandKind::ExportHumanReadableManuscript,
    method: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_METHOD,
    path: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_PATH,
    schema: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_REQUEST_SCHEMA_ID,
};

const ARCHIVE: Route = Route {
    kind: CommandKind::ExportProjectArchive,
    method: storyos_contracts::EXPORT_PROJECT_ARCHIVE_METHOD,
    path: storyos_contracts::EXPORT_PROJECT_ARCHIVE_PATH,
    schema: storyos_contracts::EXPORT_PROJECT_ARCHIVE_REQUEST_SCHEMA_ID,
};

/// Admits one export of `kind` with the Challenge of `suffix`.
async fn admit(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: u16,
    kind: Kind,
) -> Admitted {
    let export_id = Uuid::now_v7().to_string();
    match kind {
        Kind::Readable => {
            let call = issued(
                store,
                scope,
                suffix,
                &READABLE,
                ExportHumanReadableManuscriptInput {
                    export_id,
                    extent: ReadableExportExtent::EachChapter,
                },
            )
            .await;
            let admitted = store
                .export_human_readable_manuscript(&call.envelope, &call.input)
                .await
                .unwrap();
            Admitted {
                kind,
                envelope: call.envelope,
                export_id: call.input.export_id,
                snapshot_id: admitted.work.source_snapshot.snapshot_id,
                admission_id: admitted.author_command_admission_id,
                command_id: admitted.command_id,
            }
        }
        Kind::Archive => {
            let call = issued(
                store,
                scope,
                suffix,
                &ARCHIVE,
                ExportProjectArchiveInput { export_id },
            )
            .await;
            let admitted = store
                .export_project_archive(&call.envelope, &call.input)
                .await
                .unwrap();
            Admitted {
                kind,
                envelope: call.envelope,
                export_id: call.input.export_id,
                snapshot_id: admitted.work.source_snapshot.snapshot_id,
                admission_id: admitted.author_command_admission_id,
                command_id: admitted.command_id,
            }
        }
    }
}

/// Settles the admitted export through the Worker store.
async fn settle(store: &PostgresProjectReader, export: &Admitted) -> Settled {
    macro_rules! claim {
        ($claim:ident) => {
            $claim {
                project_scope: export.envelope.project_scope.clone(),
                export_id: export.export_id.clone(),
                fence_token: 0,
                source_snapshot_id: export.snapshot_id.clone(),
                author_command_admission_id: export.admission_id.clone(),
                command_id: export.command_id.clone(),
                idempotency_key: export.envelope.challenge_binding.idempotency_key.clone(),
            }
        };
    }
    match export.kind {
        Kind::Readable => match store
            .complete_readable_export(&claim!(ClaimedReadableExport))
            .await
            .unwrap()
        {
            CompleteReadableExport::SettledReady => Settled::Ready,
            CompleteReadableExport::SettledFailed => Settled::Failed,
            CompleteReadableExport::AlreadySettled => panic!("the export was already settled"),
        },
        Kind::Archive => match store
            .complete_archive_export(&claim!(ClaimedArchiveExport))
            .await
            .unwrap()
        {
            CompleteArchiveExport::SettledReady => Settled::Ready,
            CompleteArchiveExport::SettledFailed => Settled::Failed,
            CompleteArchiveExport::AlreadySettled => panic!("the export was already settled"),
        },
    }
}

/// The count of Pinned Export Sources of `export`.
async fn sources(admin: &Client, export: &Admitted) -> i64 {
    admin
        .query_one(
            "SELECT count(*) FROM storyos.pinned_export_sources WHERE export_id = $1::text::uuid",
            &[&export.export_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_settlement_discards_its_pinned_export_source_with_each_outcome() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    discards_the_source(Kind::Readable, /*base*/ 0xe6e0).await;
    discards_the_source(Kind::Archive, /*base*/ 0xc760).await;
}

async fn discards_the_source(kind: Kind, base: u16) {
    let (store, admin) = stores().await;
    let scope = seed_project(&store, &format!("{base:04x}")).await;
    let ready = admit(&store, &scope, base + 1, kind).await;
    let failed = admit(&store, &scope, base + 2, kind).await;
    let admitted = [
        sources(&admin, &ready).await,
        sources(&admin, &failed).await,
    ];
    let ready_settlement = settle(&store, &ready).await;
    let open = sources(&admin, &failed).await;
    // A digest that does not match the facts makes the source unavailable, so the export settles failed.
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.pinned_export_sources SET facts_sha256 = repeat('0', 64)
              WHERE export_id = '{}'",
            failed.export_id
        ),
    )
    .await;
    let failed_settlement = settle(&store, &failed).await;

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

/// The families of the rows that one archive export command and its settlement write.
const EXPORT_WRITES: [&str; 6] = [
    "canonical/author_command_admission_settlements.json",
    "canonical/author_command_admissions.json",
    "canonical/command_idempotency.json",
    "canonical/domain_receipts.json",
    "canonical/project_activity_event_payloads.json",
    "canonical/project_export_operations.json",
];

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_archive_export_adds_the_same_rows_to_the_next_archive() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let base = 0xc780;
    let scope = seed_project(&store, &format!("{base:04x}")).await;
    let mut archives = Vec::new();
    for index in 0..5 {
        let export = admit(&store, &scope, block_suffix(base + 1, index), Kind::Archive).await;
        assert_eq!(settle(&store, &export).await, Settled::Ready);
        archives.push(archive_entry_sizes(&admin, &export.export_id).await);
    }
    let growth = |from: usize| {
        archives[from]
            .iter()
            .map(|(path, size)| (path.clone(), archives[from + 1][path] - size))
            .collect::<BTreeMap<_, _>>()
    };
    let changed: Vec<&str> = archives[0]
        .iter()
        .filter(|(path, size)| archives[4][*path] != **size)
        .map(|(path, _)| path.as_str())
        .collect();

    assert!(
        archives
            .iter()
            .all(|archive| !archive.contains_key("canonical/pinned_export_sources.json"))
    );
    assert_eq!(
        archives[4].keys().collect::<Vec<_>>(),
        archives[0].keys().collect::<Vec<_>>()
    );
    assert_eq!(changed, EXPORT_WRITES);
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
    let base = 0xc7e0;
    let scope = seed_project(&store, &format!("{base:04x}")).await;
    let export = admit(&store, &scope, base + 1, Kind::Archive).await;
    // The admission of an earlier package also pinned the family of the Pinned Export Sources.
    let facts: String = admin
        .query_one(
            "SELECT facts::text FROM storyos.pinned_export_sources WHERE export_id = $1::text::uuid",
            &[&export.export_id],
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
              WHERE export_id = '{}'",
            facts.replace('\'', "''"),
            crate::author_edit::sha256_hex(facts.as_bytes()),
            export.export_id,
        ),
    )
    .await;
    let settled = settle(&store, &export).await;
    let packed = store
        .read_verified_export_archive(&scope, &export.export_id)
        .await
        .unwrap();
    let family: i64 = admin
        .query_one(
            "SELECT count(*) FROM storyos.project_export_entries
              WHERE export_id = $1::text::uuid AND path = 'canonical/pinned_export_sources.json'",
            &[&export.export_id],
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

/// The profile and the text of the Artifact of `export`.
async fn artifact(admin: &Client, export: &Admitted) -> (String, String) {
    let row = admin
        .query_one(
            "SELECT export_profile, manuscript_utf8 FROM storyos.human_readable_manuscript_exports
              WHERE export_id = $1::text::uuid",
            &[&export.export_id],
        )
        .await
        .unwrap();
    (row.get(/*idx*/ 0), row.get(/*idx*/ 1))
}

// An export that was admitted with v1 and that the Worker ends after the upgrade gives an Artifact of v1 with the
// body that was pinned: the Worker takes the profile of the operation and adds no first line (ADR 0127). A retry of
// that command answers v1 too.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_export_admitted_with_v1_answers_and_ends_as_v1_with_its_pinned_body() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let base = 0xe6f0_u16;
    let scope = seed_project(&store, &format!("{base:04x}")).await;
    let earlier = admit(&store, &scope, base + 1, Kind::Readable).await;
    let later = admit(&store, &scope, base + 2, Kind::Readable).await;
    // The operation and the pinned body of an admission before the upgrade. The default of the Project is indented.
    let facts = serde_json::json!({ "volumes": [{ "title": "Volume A",
        "chapters": [{ "title": "Chapter A", "body": "Hello world" }] }] });
    let facts_text = storyos_core::canonical_json(&facts);
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.pinned_export_sources SET facts = '{facts_text}'::jsonb, facts_sha256 = '{}'
              WHERE export_id = '{id}';
             UPDATE storyos.human_readable_manuscript_export_operations
                SET export_profile = 'storyos.readable-export.utf8-lf.v1' WHERE export_id = '{id}'",
            crate::author_edit::sha256_hex(facts_text.as_bytes()),
            id = earlier.export_id,
        ),
    )
    .await;
    // An exact retry with new request and export identities, as the Server sends it.
    let mut retry = earlier.envelope.clone();
    retry.ids = storyos_application::AuthorCommandAdmissionIds {
        command_id: Uuid::now_v7().to_string(),
        author_command_admission_id: Uuid::now_v7().to_string(),
        receipt_id: Uuid::now_v7().to_string(),
    };
    let replayed = store
        .export_human_readable_manuscript(
            &retry,
            &ExportHumanReadableManuscriptInput {
                export_id: Uuid::now_v7().to_string(),
                extent: ReadableExportExtent::EachChapter,
            },
        )
        .await
        .unwrap()
        .work;

    assert_eq!(
        (
            (replayed.export_id, replayed.export_profile),
            settle(&store, &earlier).await,
            artifact(&admin, &earlier).await,
            settle(&store, &later).await,
            artifact(&admin, &later).await.0,
        ),
        (
            (
                earlier.export_id.clone(),
                "storyos.readable-export.utf8-lf.v1".to_owned()
            ),
            Settled::Ready,
            (
                "storyos.readable-export.utf8-lf.v1".to_owned(),
                "# Volume A\n\n## Chapter A\n\nHello world\n".to_owned()
            ),
            Settled::Ready,
            storyos_core::READABLE_EXPORT_PROFILE.to_owned(),
        )
    );
}
