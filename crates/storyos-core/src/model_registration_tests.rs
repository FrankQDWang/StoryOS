use super::*;
use crate::shared_tests::UNQUALIFIED_PROFILE;
use crate::{
    AGENT_PLAN_REGISTRATION, HOST_FAKE_TOOL_LOOP_REGISTRATION, PROBE_FIXTURE_REGISTRATION,
};

const PROOF: CapabilityEvidence = CapabilityEvidence::Qualified { evidence: "test" };

fn qualified_entries(combinations: &'static [CapabilityCombination]) -> ModelCapabilityProfile {
    ModelCapabilityProfile {
        revision: "test",
        entries: CapabilityEntries {
            transport: PROOF,
            native_text: PROOF,
            structured_text: PROOF,
            continuation: PROOF,
            streaming: PROOF,
            implicit_cache: PROOF,
            explicit_cache: PROOF,
            native_compaction: PROOF,
            host_compaction: PROOF,
            retrieval: PROOF,
            abort: PROOF,
            function_calling: CapabilityEvidence::Unknown,
        },
        combinations,
        context_window: None,
        reasoning_efforts: crate::AGENT_PLAN_REASONING_EFFORTS,
    }
}

#[test]
fn qualified_members_qualify_only_with_a_qualified_combination() {
    let documented = qualified_entries(&[CapabilityCombination {
        members: COMPACTION_REQUIREMENT,
        evidence: CapabilityEvidence::Documented { source: "test" },
    }]);
    let qualified = qualified_entries(&[CapabilityCombination {
        members: COMPACTION_REQUIREMENT,
        evidence: PROOF,
    }]);

    assert_eq!(
        [
            documented.qualifies(COMPACTION_REQUIREMENT),
            qualified.qualifies(COMPACTION_REQUIREMENT),
            // The same profile refuses a larger requirement than its qualified combination.
            qualified.qualifies(RECOVERY_REQUIREMENT),
            UNQUALIFIED_PROFILE.qualifies(AGENT_PLAN_REGISTRATION.requirement),
            UNQUALIFIED_PROFILE.qualifies(&[ModelCapability::Continuation]),
            AGENT_PLAN_REGISTRATION.qualified(),
            requirement_compacts(AGENT_PLAN_REGISTRATION.requirement),
            HOST_FAKE_TOOL_LOOP_REGISTRATION.qualified(),
            requirement_compacts(HOST_FAKE_TOOL_LOOP_REGISTRATION.requirement),
            PROBE_FIXTURE_REGISTRATION.qualified(),
        ],
        [
            false, true, false, false, false, true, true, true, true, true
        ]
    );
}

#[test]
fn the_current_profile_records_the_window_of_the_pinned_version() {
    let window = |registration: &ModelRegistration| {
        registration
            .capability_profile
            .context_window
            .map(|window| window.tokens)
    };

    assert_eq!(
        (
            [
                window(&AGENT_PLAN_REGISTRATION),
                window(&PROBE_FIXTURE_REGISTRATION),
                window(&HOST_FAKE_TOOL_LOOP_REGISTRATION),
            ],
            AGENT_PLAN_REGISTRATION.qualified(),
        ),
        ([Some(1_048_576), Some(1_048_576), None], true)
    );
}

#[test]
fn only_a_qualified_profile_or_an_authorized_qualification_of_its_requirement_retrieves() {
    use crate::RuntimeQualification::{QualificationAuthorized, Qualified};

    assert_eq!(
        [
            HOST_FAKE_TOOL_LOOP_REGISTRATION.retrieves(Qualified),
            AGENT_PLAN_REGISTRATION.retrieves(Qualified),
            PROBE_FIXTURE_REGISTRATION.retrieves(QualificationAuthorized),
            // The rule for a profile that does not qualify retrieval.
            super::retrieval_admitted(&UNQUALIFIED_PROFILE, RECOVERY_REQUIREMENT, Qualified),
            super::retrieval_admitted(
                &UNQUALIFIED_PROFILE,
                RECOVERY_REQUIREMENT,
                QualificationAuthorized
            ),
            super::retrieval_admitted(
                &UNQUALIFIED_PROFILE,
                COMPACTION_REQUIREMENT,
                QualificationAuthorized
            ),
        ],
        [true, true, true, false, true, false]
    );
}

/// ADR 0097: the lookup resolves only the current Registrations and the probe fixture, each
/// revision to its own Registration. Each revision of a removed Registration resolves to nothing.
#[test]
fn only_the_current_registrations_resolve_and_the_head_pins_a_dated_version() {
    // Each input revision with the Registration that it resolves to.
    let resolved: Vec<_> = (1..=32)
        .map(|number| format!("018f0000-0000-7001-8000-00000000fa{number:02}"))
        .filter_map(|revision| {
            model_registration(&revision).map(|registration| (revision, registration))
        })
        .collect();
    let revision = |suffix: &str| format!("018f0000-0000-7001-8000-00000000{suffix}");

    assert_eq!(
        (
            resolved,
            AGENT_PLAN_REGISTRATION.provider_model_id,
            AGENT_PLAN_REGISTRATION.mapping_revision,
            AGENT_PLAN_REGISTRATION.capability_profile.revision,
        ),
        (
            vec![
                (revision("fa16"), &PROBE_FIXTURE_REGISTRATION),
                (revision("fa31"), &AGENT_PLAN_REGISTRATION),
                (revision("fa32"), &HOST_FAKE_TOOL_LOOP_REGISTRATION),
            ],
            "doubao-seed-2-1-pro-260915",
            "storyos.volcengine-agent-plan.responses.create.v17",
            "storyos.volcengine-agent-plan.doubao-seed-2-1-pro-260915.capability.v5",
        )
    );
}

/// ADR 0110 section 2: the profile lists the Reasoning Effort values in the order of the model,
/// with the default `medium`. The fake profile lists the same values. The HTTP test of
/// createAgentRun proves the admission of each value.
#[test]
fn the_profile_lists_the_effort_values_and_the_default_and_the_fake_lists_the_same() {
    let efforts = AGENT_PLAN_REGISTRATION.capability_profile.reasoning_efforts;
    let names = |values: &[ReasoningEffort]| -> Vec<&str> {
        values.iter().map(|effort| effort.as_str()).collect()
    };

    assert_eq!(
        (
            names(efforts.values),
            efforts.default.as_str(),
            HOST_FAKE_TOOL_LOOP_REGISTRATION
                .capability_profile
                .reasoning_efforts,
        ),
        (vec!["minimal", "low", "medium", "high"], "medium", efforts)
    );
}

/// ADR 0110 section 3: each destination kind reads the head Registration of the build, and the
/// display name of the current Agent Plan model is `doubao-seed-2.1-pro`. The HTTP test of the
/// read owns the display name of the fake.
#[test]
fn each_destination_kind_gives_its_head_registration_and_agent_plan_has_its_display_name() {
    use crate::DestinationKind;

    assert_eq!(
        (
            [
                DestinationKind::VolcengineAgentPlan,
                DestinationKind::HostFake
            ]
            .map(|kind| kind.registration().revision),
            AGENT_PLAN_REGISTRATION.display_name,
        ),
        (
            [
                AGENT_PLAN_REGISTRATION.revision,
                HOST_FAKE_TOOL_LOOP_REGISTRATION.revision,
            ],
            "doubao-seed-2.1-pro",
        )
    );
}
