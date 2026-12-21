use super::{
    ContinuationIdentity, ContinuationInputMapping, ContinuationMappingInput, ResponseAttemptFacts,
    ResponseAttemptRole, latest_response_attempt, map_continuation_input, prior_response_attempt,
};
use crate::{HOST_FAKE_MAPPING_REVISION, ToolExposure};

fn identity(conversation: &str, destination: &str) -> ContinuationIdentity {
    ContinuationIdentity {
        owner_user_id: "018f0000-0000-7001-8000-000000000001".to_owned(),
        project_id: "018f0000-0000-7001-8000-000000000201".to_owned(),
        conversation_id: conversation.to_owned(),
        destination_identity: destination.to_owned(),
        evidence_revision: "1".to_owned(),
        registration: "018f0000-0000-7001-8000-00000000fa01".to_owned(),
        adapter_mapping: HOST_FAKE_MAPPING_REVISION.to_owned(),
        use_binding: "018f0000-0000-7001-8000-00000000fb01".to_owned(),
        compatibility: "018f0000-0000-7001-8000-00000000fc01".to_owned(),
        covered_copy_restricted: false,
        tool_exposure_digest: ToolExposure::empty().digest(),
    }
}

fn classify(
    prior: Option<ContinuationIdentity>,
    mapping_can_represent: bool,
) -> ContinuationInputMapping {
    map_continuation_input(&ContinuationMappingInput {
        current: identity(
            "018f0000-0000-7001-8000-000000000a36",
            "018f0000-0000-7001-8000-00000000fd01",
        ),
        prior,
        mapping_can_represent,
        prior_reference_unusable: false,
    })
}

fn matching_prior() -> ContinuationIdentity {
    identity(
        "018f0000-0000-7001-8000-000000000a36",
        "018f0000-0000-7001-8000-00000000fd01",
    )
}

#[test]
fn first_run_and_matching_prior_choose_the_declared_mapping() {
    assert_eq!(
        classify(None, /*mapping_can_represent*/ true),
        ContinuationInputMapping::None
    );
    assert_eq!(
        classify(Some(matching_prior()), /*mapping_can_represent*/ true),
        ContinuationInputMapping::Incremental
    );
    assert_eq!(
        classify(Some(matching_prior()), /*mapping_can_represent*/ false),
        ContinuationInputMapping::Full
    );
}

#[test]
fn identity_mismatch_or_covered_copy_uses_new_transport() {
    let current = matching_prior();
    let cases = [
        identity(
            "018f0000-0000-7001-8000-000000000b36",
            "018f0000-0000-7001-8000-00000000fd01",
        ),
        identity(
            "018f0000-0000-7001-8000-000000000a36",
            "018f0000-0000-7001-8000-00000000dead",
        ),
        ContinuationIdentity {
            registration: "018f0000-0000-7001-8000-00000000dead".to_owned(),
            ..current.clone()
        },
        ContinuationIdentity {
            tool_exposure_digest: "sha256:changed-exposure".to_owned(),
            ..current.clone()
        },
        ContinuationIdentity {
            covered_copy_restricted: true,
            ..current
        },
    ];
    for prior in cases {
        assert_eq!(
            classify(Some(prior), /*mapping_can_represent*/ true),
            ContinuationInputMapping::NewTransport
        );
    }
}

#[test]
fn a_changed_exposure_changes_the_transport_and_not_the_processing_boundary() {
    let current = matching_prior();
    let prior = ContinuationIdentity {
        tool_exposure_digest: "sha256:changed-exposure".to_owned(),
        ..current.clone()
    };

    assert!(super::continuation_boundary_matches(&current, &prior));
}

#[test]
fn an_unusable_prior_reference_sends_the_full_input() {
    let input = |prior_reference_unusable| ContinuationMappingInput {
        current: matching_prior(),
        prior: Some(matching_prior()),
        mapping_can_represent: true,
        prior_reference_unusable,
    };

    assert_eq!(
        [
            map_continuation_input(&input(false)),
            map_continuation_input(&input(true)),
        ],
        [
            ContinuationInputMapping::Incremental,
            ContinuationInputMapping::Full,
        ]
    );
}

/// ADR 0088: a successor that responded holds the latest response in place of its predecessor in
/// its own Run, and in a later Run only when it settled the last response of a completed Run.
#[test]
fn a_successor_holds_the_latest_response_only_when_it_settled_the_last_response() {
    let successor = ResponseAttemptFacts {
        role: ResponseAttemptRole::Successor,
        bound: true,
        own_run: false,
        run_completed: true,
        last_run_step: true,
        responded: true,
    };
    let predecessor = ResponseAttemptFacts {
        role: ResponseAttemptRole::Decision,
        bound: false,
        responded: false,
        ..successor
    };
    let cases = [
        ("completed Run, last RunStep", successor, Some(0)),
        (
            "own Run, not the last RunStep",
            ResponseAttemptFacts {
                own_run: true,
                run_completed: false,
                last_run_step: false,
                ..successor
            },
            Some(0),
        ),
        (
            "a response with no binding",
            ResponseAttemptFacts {
                bound: false,
                ..successor
            },
            Some(0),
        ),
        (
            "no response",
            ResponseAttemptFacts {
                bound: false,
                responded: false,
                ..successor
            },
            Some(1),
        ),
        (
            "own Run, no response",
            ResponseAttemptFacts {
                bound: false,
                responded: false,
                own_run: true,
                run_completed: false,
                ..successor
            },
            Some(1),
        ),
        (
            "Run did not complete",
            ResponseAttemptFacts {
                run_completed: false,
                ..successor
            },
            Some(1),
        ),
        (
            "not the last RunStep",
            ResponseAttemptFacts {
                last_run_step: false,
                ..successor
            },
            Some(1),
        ),
    ];
    for (case, newest, expected) in cases {
        assert_eq!(
            latest_response_attempt(&[newest, predecessor]),
            expected,
            "{case}"
        );
    }
    assert_eq!(latest_response_attempt(&[]), None);
}

/// ADR 0102: in its own Run a request continues from the latest bound response. Across Runs it
/// continues only from the last response of the latest completed Run, for each role, and has no
/// prior response when that response has no binding.
#[test]
fn a_request_continues_across_runs_only_from_the_last_response_of_the_latest_completed_run() {
    let decision = ResponseAttemptFacts {
        role: ResponseAttemptRole::Decision,
        bound: true,
        own_run: false,
        run_completed: true,
        last_run_step: true,
        responded: true,
    };
    let successor = ResponseAttemptFacts {
        role: ResponseAttemptRole::Successor,
        ..decision
    };
    let cut = ResponseAttemptFacts {
        bound: false,
        ..decision
    };
    let earlier_step = ResponseAttemptFacts {
        last_run_step: false,
        ..decision
    };
    let own = ResponseAttemptFacts {
        own_run: true,
        run_completed: false,
        last_run_step: false,
        ..decision
    };
    let unknown = ResponseAttemptFacts {
        bound: false,
        responded: false,
        ..decision
    };
    let cases: [(&str, &[ResponseAttemptFacts], Option<usize>); 10] = [
        ("own Run, bound decision", &[own, decision], Some(0)),
        (
            "own Run, bound successor",
            &[
                ResponseAttemptFacts {
                    role: ResponseAttemptRole::Successor,
                    ..own
                },
                decision,
            ],
            Some(0),
        ),
        ("bound last response, decision", &[decision], Some(0)),
        (
            "bound last response, successor",
            &[successor, unknown],
            Some(0),
        ),
        ("cut last response, decision", &[cut], None),
        (
            "a successor response with no binding",
            &[
                ResponseAttemptFacts {
                    bound: false,
                    ..successor
                },
                unknown,
            ],
            None,
        ),
        (
            "a successor with no response",
            &[
                ResponseAttemptFacts {
                    bound: false,
                    responded: false,
                    ..successor
                },
                unknown,
            ],
            None,
        ),
        (
            "a bound response of an earlier RunStep before a cut last response",
            &[cut, earlier_step],
            None,
        ),
        (
            "a Run that did not complete",
            &[ResponseAttemptFacts {
                run_completed: false,
                ..decision
            }],
            None,
        ),
        ("no Run", &[], None),
    ];
    for (case, attempts, expected) in cases {
        assert_eq!(prior_response_attempt(attempts), expected, "{case}");
    }
}

/// ADR 0142: only a request of a Run of the author names a prior response, because only such a
/// Run has a Conversation. After a response of its own Run with no function call and no final
/// answer, the request sends the Host sentence, which says nothing about what the author sees. A
/// response of its own Run that settled as the final answer ended the Run, and a Steering Input
/// opened the Run again: the request sends no Host sentence. A response of an earlier Run with no
/// function call ended that Run, so it gets no Host sentence.
#[test]
fn the_host_sentence_follows_the_prior_response_of_a_request_of_a_run_of_the_author() {
    use crate::{AgentRunKind, PriorResponseCalls};
    let last = AgentRunKind::Author.max_run_steps() - 1;
    let sentence = |of_claimed_run, final_answer, position| {
        let place = AgentRunKind::Author.run_step_place(position);
        PriorResponseCalls::of(of_claimed_run, 0, final_answer, place).host_sentence()
    };
    let cases = [
        ("open", true, false, 1, Some(crate::NO_FUNCTION_CALL_INPUT)),
        (
            "last",
            true,
            false,
            last,
            Some(crate::NO_FUNCTION_CALL_FACTS),
        ),
        ("steering after a text answer", true, true, 1, None),
        (
            "steering after a text answer at the last RunStep",
            true,
            true,
            last,
            None,
        ),
        ("earlier Run", false, false, 0, None),
        ("earlier Run that ended at a text", false, true, 0, None),
    ];
    for (case, of_claimed_run, final_answer, position, expected) in cases {
        assert_eq!(
            sentence(of_claimed_run, final_answer, position),
            expected,
            "{case}"
        );
    }
    assert_eq!(
        [crate::NO_FUNCTION_CALL_INPUT, crate::NO_FUNCTION_CALL_FACTS],
        [
            "Your last response had no function call and no answer: call a Tool, or give the \
             complete final answer as text or in the argument answer of finish.",
            "Your last response had no function call and no answer.",
        ]
    );
}
