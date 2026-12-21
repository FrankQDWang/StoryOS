//! The Host decision before the dispatch claim of a new Create request.

use crate::{
    BudgetBounds, ExecutionCapability, GrantFacts, ModelCapability, ModelCapabilityProfile,
    RuntimeQualification, admit_disclosure, model_registration,
};

/// The facts of one claimed AgentRun that Create admission examines.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CreateAdmissionFacts<'a> {
    pub author_message: &'a str,
    pub context_complete: bool,
    pub assistance_available: bool,
    pub route: RouteFacts<'a>,
}

/// The model route that one AgentRun pinned, compared with the current Project records.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RouteFacts<'a> {
    /// The Model Registration revision that the AgentRun pinned.
    pub model_registration_revision: &'a str,
    /// The AgentRun pinned the current use binding and compatibility Decision of its Project.
    pub binding_current: bool,
    /// The pinned Registration is still the head Registration of its adapter.
    pub registration_current: bool,
    /// The qualification of the current compatibility Decision.
    pub qualification: RuntimeQualification,
    /// The request bounds of the pinned use binding.
    pub budget_bounds: BudgetBounds,
    /// The pinned grant and the request that it must cover (ADR 0051).
    pub grant: GrantFacts<'a>,
}

/// Dispatch, or a refusal before the dispatch claim with its recorded capability reason.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CreateAdmission {
    Dispatch,
    Refuse(&'static str),
}

pub fn admit_create(facts: &CreateAdmissionFacts<'_>) -> CreateAdmission {
    if let Some(capability) = crate::requested_execution_capability(facts.author_message) {
        return CreateAdmission::Refuse(match capability {
            ExecutionCapability::Tool => "tool",
            ExecutionCapability::Mcp => "mcp",
            ExecutionCapability::Research => "research",
            ExecutionCapability::Embedding => "embedding",
            ExecutionCapability::Memory => "memory",
            ExecutionCapability::Subrun => "subrun",
            ExecutionCapability::Eval => "eval",
        });
    }
    if !facts.context_complete || !facts.assistance_available {
        return CreateAdmission::Refuse("blocked_context");
    }
    match admit_route(&facts.route) {
        Ok(()) => CreateAdmission::Dispatch,
        Err(reason) => CreateAdmission::Refuse(reason),
    }
}

/// Admits a new Create submission on the pinned route, or names why the route refuses it. Each
/// Create Attempt, an automatic successor included, needs this current admission.
pub fn admit_route(route: &RouteFacts<'_>) -> Result<(), &'static str> {
    admit_registration(&route.registration())?;
    admit_disclosure(&route.grant).map(|_| ())
}

/// The part of a route that a Run has before its first Context Assembly.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RegistrationRoute<'a> {
    /// The Model Registration revision of the route.
    pub model_registration_revision: &'a str,
    /// The route has the current use binding and compatibility Decision of its Project.
    pub binding_current: bool,
    /// The Registration is still the head Registration of its adapter.
    pub registration_current: bool,
    /// The qualification of the current compatibility Decision.
    pub qualification: RuntimeQualification,
    /// The request bounds of the use binding.
    pub budget_bounds: BudgetBounds,
}

impl<'a> RouteFacts<'a> {
    /// The route with no grant facts, for `admit_registration`.
    fn registration(&self) -> RegistrationRoute<'a> {
        RegistrationRoute {
            model_registration_revision: self.model_registration_revision,
            binding_current: self.binding_current,
            registration_current: self.registration_current,
            qualification: self.qualification,
            budget_bounds: self.budget_bounds,
        }
    }
}

/// Admits a route with no examination of the disclosure. The start of a background Run uses it,
/// so a background Run starts only on a route that admits a Create submission (ADR 0097).
pub fn admit_registration(route: &RegistrationRoute<'_>) -> Result<(), &'static str> {
    if !route.binding_current {
        return Err("model_use_binding_stale");
    }
    if !route.registration_current {
        return Err("model_registration_drift");
    }
    let Some(registration) = model_registration(route.model_registration_revision) else {
        return Err("model_registration_unknown");
    };
    admit_qualified(
        registration.capability_profile,
        registration.requirement,
        route,
    )
}

/// Admits a new Create submission of a Registration with `profile` and `requirement`. No
/// Registration of the one list is unqualified now, but a later provider version is a new
/// Registration that can be (ADR 0059 and ADR 0097), so this check stays.
fn admit_qualified(
    profile: &ModelCapabilityProfile,
    requirement: &[ModelCapability],
    route: &RegistrationRoute<'_>,
) -> Result<(), &'static str> {
    // An authorized qualification admits a pending profile, and does not report it as qualified.
    if !profile.qualifies(requirement)
        && route.qualification != RuntimeQualification::QualificationAuthorized
    {
        return Err("model_runtime_qualification_pending");
    }
    if !route.budget_bounds.known() {
        return Err("model_request_bounds_unknown");
    }
    Ok(())
}

#[cfg(test)]
#[path = "create_admission_tests.rs"]
mod tests;
