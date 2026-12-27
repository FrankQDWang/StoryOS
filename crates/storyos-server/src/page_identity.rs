//! The IDs that the page can give to a new Volume and to a new Chapter (ADR 0164).

use storyos_application::{CreateStructureError, NewIdentityInUse, RefusableCommandError};
use uuid::Variant;

use super::command_admission::ProjectCommandRoute;
use super::request_checks::valid_uuid_v7;
use super::*;

/// Takes an ID that the page can use again: a UUIDv7 in its canonical text, with the variant that
/// the page checks in each paragraph.
pub(super) fn page_identity(value: &str) -> Result<String, ApiError> {
    let known_variant =
        Uuid::parse_str(value).is_ok_and(|uuid| uuid.get_variant() == Variant::RFC4122);
    if !known_variant || !valid_uuid_v7(value) {
        return Err(invalid_request());
    }
    Ok(value.to_owned())
}

/// The problem of a create whose request can give the ID of the new item.
pub(super) fn create_problem(route: &ProjectCommandRoute, error: CreateStructureError) -> ApiError {
    match error {
        RefusableCommandError::Command(error) => route.problem(error),
        RefusableCommandError::RefusedBeforeAdmission(NewIdentityInUse) => problem(
            StatusCode::CONFLICT,
            "identity_exists",
            "The Project already has an item with this identity.",
        ),
    }
}
