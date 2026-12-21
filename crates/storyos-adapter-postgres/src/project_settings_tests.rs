use std::convert::Infallible;

use storyos_application::{
    ActivityApplied, ProjectAssistanceRecord, ProjectCommandError, ProjectCommandSettlement,
    ProjectScope, UpdateProjectAssistanceInput, UpdateProjectInput, open_project_assistance,
};
use storyos_core::{
    AssistanceAvailability, HOST_FAKE_TOOL_LOOP_REGISTRATION, ProjectListing, ReasonCode,
    TransitionOutcome, UpdateProjectApplied, UpdateProjectAssistanceApplied,
    UpdateProjectAssistanceConflict, UpdateProjectAssistanceNoEffect, UpdateProjectConflict,
    UpdateProjectNoEffect,
};
use tokio_postgres::NoTls;

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_project_session::{
    UPDATE_PROJECT, UPDATE_PROJECT_ASSISTANCE,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, issued, seed_project, stores,
};
use crate::shared_tests::test_leads::block_suffix;

const OTHER_USER: &str = "018f0000-0000-7001-8000-000000000101";

/// Settles each input in order in the Project of `scope`. The Command Challenge of input `n` has
/// the suffix `block_suffix(first_suffix, n)`.
async fn settle_each<I, S>(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    route: &Route,
    first_suffix: u16,
    inputs: Vec<I>,
    settle: impl AsyncFn(&PostgresProjectReader, &CommandCall<I>) -> Result<S, ProjectCommandError>,
) -> Vec<S> {
    let mut settled = Vec::new();
    for (index, input) in inputs.into_iter().enumerate() {
        let suffix = block_suffix(first_suffix, u16::try_from(index).unwrap());
        let call = issued(store, scope, suffix, route, input).await;
        settled.push(settle(store, &call).await.unwrap());
    }
    settled
}

/// The outcome of an `ActivityOnly` settlement with its applied effect.
fn outcome<A: Clone, N: ReasonCode + Clone, C: ReasonCode + Clone, P, Z>(
    settlement: &ProjectCommandSettlement<ActivityApplied<A>, N, C, Infallible, P, Z>,
) -> TransitionOutcome<A, N, C, Infallible> {
    settlement
        .outcome
        .clone()
        .map_applied(|applied| applied.effect)
}

/// Counts the rows of `table` in the Project of `scope` that another User can read.
async fn rows_for_other_user(scope: &ProjectScope, table: &str) -> i64 {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (runtime, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    let mut runtime = crate::statement_cache::Client::new(runtime);
    tokio::spawn(connection);
    let foreign = runtime.transaction().await.unwrap();
    foreign
        .execute(
            "SELECT set_config('storyos.user_id', $1, true),
                    set_config('storyos.owner_user_id', $1, true),
                    set_config('storyos.project_id', $2, true)",
            &[&OTHER_USER, &scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    foreign
        .query_one(
            &format!("SELECT count(*) FROM storyos.{table} WHERE project_id = $1::text::uuid"),
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn update_project_renames_archives_and_restores_only_its_own_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "9800").await;
    let inputs = |changes: &[(&str, u64, Option<ProjectListing>)]| {
        changes
            .iter()
            .map(|&(title, expected_revision, listing)| UpdateProjectInput {
                title: title.to_owned(),
                expected_revision,
                listing,
                paragraph_first_line: None,
            })
            .collect::<Vec<_>>()
    };
    let settle = async |store: &PostgresProjectReader, call: &CommandCall<UpdateProjectInput>| {
        store.update_project(&call.envelope, &call.input).await
    };
    let stored = async || {
        let row = admin
            .query_one(
                "SELECT title, revision::text, archived FROM storyos.projects
                  WHERE project_id = $1::text::uuid",
                &[&scope.project_id.as_ref()],
            )
            .await
            .unwrap();
        (
            row.get::<_, String>(0),
            row.get::<_, String>(1),
            row.get::<_, bool>(2),
        )
    };
    let settled = settle_each(
        &store,
        &scope,
        &UPDATE_PROJECT,
        /*first_suffix*/ 0x9801,
        inputs(&[
            ("Renamed Novel", 1, None),
            ("Renamed Novel", 1, None),
            ("Later Novel", 2, Some(ProjectListing::Archived)),
            ("Later Novel", 3, Some(ProjectListing::Archived)),
            ("Last Novel", 3, None),
        ]),
        settle,
    )
    .await;
    let applied = |title: &str, revision| {
        TransitionOutcome::Applied(UpdateProjectApplied {
            title: title.to_owned(),
            revision,
        })
    };
    assert_eq!(
        settled.iter().map(outcome).collect::<Vec<_>>(),
        vec![
            applied("Renamed Novel", 2),
            TransitionOutcome::Conflicted(UpdateProjectConflict::StaleProjectRevision),
            applied("Later Novel", 3),
            TransitionOutcome::NoEffect(UpdateProjectNoEffect::TitleUnchanged),
            applied("Last Novel", 4),
        ]
    );
    assert_eq!(
        stored().await,
        ("Last Novel".to_owned(), "4".to_owned(), true)
    );
    let restored = settle_each(
        &store,
        &scope,
        &UPDATE_PROJECT,
        /*first_suffix*/ 0x9806,
        inputs(&[("Last Novel", 4, Some(ProjectListing::Listed))]),
        settle,
    )
    .await;
    assert_eq!(
        restored.iter().map(outcome).collect::<Vec<_>>(),
        vec![applied("Last Novel", 5)]
    );
    assert_eq!(
        stored().await,
        ("Last Novel".to_owned(), "5".to_owned(), false)
    );
    assert_eq!(rows_for_other_user(&scope, "projects").await, 0);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn update_project_assistance_initializes_and_toggles_only_its_own_binding() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "9820").await;
    let other_scope = seed_project(&store, "9830").await;
    assert_eq!(open_project_assistance(&store, &scope).await.unwrap(), None);
    let settled = settle_each(
        &store,
        &scope,
        &UPDATE_PROJECT_ASSISTANCE,
        /*first_suffix*/ 0x9821,
        [
            (AssistanceAvailability::Unavailable, 1),
            (AssistanceAvailability::Available, 0),
            (AssistanceAvailability::Available, 1),
            (AssistanceAvailability::Unavailable, 0),
            (AssistanceAvailability::Unavailable, 1),
        ]
        .map(
            |(availability, expected_revision)| UpdateProjectAssistanceInput {
                availability,
                expected_revision,
                destination: Some(storyos_core::DeploymentDestination::HostFakeToolLoop),
            },
        )
        .to_vec(),
        async |store: &PostgresProjectReader, call: &CommandCall<UpdateProjectAssistanceInput>| {
            store
                .update_project_assistance(&call.envelope, &call.input)
                .await
        },
    )
    .await;
    assert_eq!(
        settled.iter().map(outcome).collect::<Vec<_>>(),
        vec![
            TransitionOutcome::Conflicted(UpdateProjectAssistanceConflict::StaleAssistanceRevision),
            TransitionOutcome::Applied(UpdateProjectAssistanceApplied::Initialized {
                availability: AssistanceAvailability::Available,
                revision: 1,
            }),
            TransitionOutcome::NoEffect(UpdateProjectAssistanceNoEffect::AvailabilityUnchanged),
            TransitionOutcome::Conflicted(UpdateProjectAssistanceConflict::StaleAssistanceRevision),
            TransitionOutcome::Applied(UpdateProjectAssistanceApplied::Changed {
                availability: AssistanceAvailability::Unavailable,
                revision: 2,
            }),
        ]
    );
    let initialized = settled[1]
        .response
        .assistance
        .clone()
        .expect("the initialized binding");
    assert_eq!(
        initialized.model_registration_revision,
        HOST_FAKE_TOOL_LOOP_REGISTRATION.revision
    );
    let toggled = settled[4]
        .response
        .assistance
        .clone()
        .expect("the toggled binding");
    assert_eq!(
        settled
            .iter()
            .map(|settlement| settlement.response.assistance.clone())
            .collect::<Vec<_>>(),
        vec![
            None,
            Some(initialized.clone()),
            Some(initialized.clone()),
            Some(initialized.clone()),
            Some(ProjectAssistanceRecord {
                availability: AssistanceAvailability::Unavailable,
                revision: 2,
                grant_id: toggled.grant_id.clone(),
                ..initialized
            }),
        ]
    );
    assert_eq!(
        open_project_assistance(&store, &scope).await.unwrap(),
        Some(toggled)
    );
    assert_eq!(
        open_project_assistance(&store, &other_scope).await.unwrap(),
        None
    );
    let counts = admin
        .query_one(
            "SELECT
                (SELECT count(*) FROM storyos.model_registration_revisions
                  WHERE model_registration_revision = $2::text::uuid),
                (SELECT count(*) FROM storyos.processing_destination_identities
                  WHERE project_id = $1::text::uuid),
                (SELECT count(*) FROM storyos.project_destination_grants
                  WHERE project_id = $1::text::uuid),
                (SELECT count(*) FROM storyos.project_policy_revisions
                  WHERE project_id = $1::text::uuid)",
            &[
                &scope.project_id.as_ref(),
                &HOST_FAKE_TOOL_LOOP_REGISTRATION.revision,
            ],
        )
        .await
        .unwrap();
    assert_eq!(
        [0, 1, 2, 3].map(|index| counts.get::<_, i64>(index)),
        [1, 1, 1, 2]
    );
    assert_eq!(
        rows_for_other_user(&scope, "project_policy_revisions").await,
        0
    );
}
