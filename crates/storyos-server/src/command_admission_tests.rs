use super::*;

const STANDARD_ROUTE: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Update Project",
    command_kind: contracts::CommandKind::UpdateProject,
    method: "POST",
    path: "/api/v1/projects/{project_id}/updates",
    schema_id: "storyos.command.update-project.request.v1",
    digest_profile: "storyos.command.update-project.digest.v1",
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

// ADR 0032: a replay without its stored acknowledgement is a 409, and damaged stored evidence is a 503. The
// Profile Probes do not damage stored evidence, so this test owns the HTTP answer of both errors.
#[test]
fn a_replay_separates_historical_absence_from_damaged_evidence_at_http() {
    let historical =
        STANDARD_ROUTE.problem(ProjectCommandError::HistoricalAcknowledgementUnavailable);
    let damaged = STANDARD_ROUTE.problem(ProjectCommandError::Unavailable(Box::new(
        std::io::Error::other("damaged acknowledgement evidence"),
    )));

    assert_eq!(
        [
            (historical.0, historical.1.code.as_str()),
            (damaged.0, damaged.1.code.as_str()),
        ],
        [
            (
                StatusCode::CONFLICT,
                "historical_acknowledgement_unavailable"
            ),
            (StatusCode::SERVICE_UNAVAILABLE, "project_store_unavailable"),
        ]
    );
}

#[test]
fn a_create_with_an_id_in_use_is_a_conflict_of_its_own_at_http() {
    let in_use = STANDARD_ROUTE.create_problem(RefusableCommandError::RefusedBeforeAdmission(
        NewIdentityInUse,
    ));
    let binding = STANDARD_ROUTE.create_problem(ProjectCommandError::BindingConflict.into());

    assert_eq!(
        [&in_use, &binding].map(|problem| (problem.0, problem.1.code.as_str())),
        [
            (StatusCode::CONFLICT, "identity_exists"),
            (StatusCode::CONFLICT, "idempotency_binding_conflict"),
        ]
    );
}
