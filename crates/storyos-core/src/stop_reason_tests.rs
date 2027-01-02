use super::*;
use crate::{MAX_RUN_STEPS, SUBRUN_MAX_RUN_STEPS};

fn completed(attempt: StopAttempt) -> StopFacts {
    StopFacts {
        budget_bounds: Some("agent_plan_request_v4".to_owned()),
        attempt: Some(attempt),
        ..StopFacts::default()
    }
}

fn settled(settlement: &str, capability: Option<&str>) -> StopFacts {
    StopFacts {
        settlement: Some(settlement.to_owned()),
        capability: capability.map(str::to_owned),
        ..StopFacts::default()
    }
}

/// Each reason comes from its own record, and a record that proves no cause gives none.
#[test]
fn each_end_with_no_answer_gives_the_reason_that_its_records_prove() {
    use AgentRunKind::{Author, Subrun};
    use AgentRunStatus::{Cancelled, Claimed, Completed, Paused, Refused, Waiting};
    let attempt = StopAttempt::default;
    let used = |output_tokens| StopAttempt {
        output_tokens: Some(output_tokens),
        ..attempt()
    };
    let at = |decision_position, attempt| StopFacts {
        decision_position,
        ..completed(attempt)
    };
    let bound = || StopAttempt {
        bound: true,
        ..attempt()
    };
    let refused = |capability| settled("execution_refused", Some(capability));
    let cases = [
        (
            "not submitted",
            (Author, Completed),
            completed(StopAttempt {
                not_submitted: true,
                ..attempt()
            }),
            Some(StopReason::NotSent),
        ),
        (
            "a repeated request that was not submitted",
            (Author, Completed),
            completed(StopAttempt {
                repeated: true,
                not_submitted: true,
                ..attempt()
            }),
            Some(StopReason::NoCompleteAnswer),
        ),
        (
            "unknown outcome",
            (Author, Waiting),
            settled("outcome_unknown", None),
            Some(StopReason::NoCompleteAnswer),
        ),
        (
            "paused recovery",
            (Subrun, Paused),
            settled("unknown_create_successor", None),
            Some(StopReason::NoCompleteAnswer),
        ),
        (
            "refused successor",
            (Author, Completed),
            completed(StopAttempt {
                rejected: true,
                ..attempt()
            }),
            Some(StopReason::DestinationRefused),
        ),
        (
            "all output tokens",
            (Author, Completed),
            completed(used(32_768)),
            Some(StopReason::OutputLimit),
        ),
        (
            "all output tokens in the last RunStep",
            (Author, Completed),
            at(MAX_RUN_STEPS - 1, used(32_768)),
            Some(StopReason::OutputLimit),
        ),
        (
            "a cut response below the limit",
            (Author, Completed),
            completed(used(32_767)),
            None,
        ),
        (
            "no text in the last RunStep",
            (Author, Completed),
            at(MAX_RUN_STEPS - 1, bound()),
            Some(StopReason::StepLimit),
        ),
        (
            "no text in the last RunStep of a Subrun",
            (Subrun, Completed),
            at(SUBRUN_MAX_RUN_STEPS - 1, bound()),
            Some(StopReason::StepLimit),
        ),
        (
            "the same RunStep of a Run of the author",
            (Author, Completed),
            at(SUBRUN_MAX_RUN_STEPS - 1, bound()),
            None,
        ),
        (
            "a last RunStep with no complete response",
            (Author, Completed),
            at(MAX_RUN_STEPS - 1, attempt()),
            None,
        ),
        (
            "a blank finish",
            (Subrun, Completed),
            StopFacts {
                blank_finish: true,
                ..completed(StopAttempt {
                    decided: true,
                    ..attempt()
                })
            },
            Some(StopReason::NoText),
        ),
        (
            "an answer",
            (Author, Completed),
            completed(StopAttempt {
                decided: true,
                ..attempt()
            }),
            None,
        ),
        (
            "a long Subrun",
            (Subrun, Refused),
            refused("conversation_too_long"),
            Some(StopReason::TooLong),
        ),
        (
            "a refused Subrun",
            (Subrun, Refused),
            refused("destination_refused"),
            Some(StopReason::DestinationRefused),
        ),
        (
            "another refusal of a Subrun",
            (Subrun, Refused),
            refused("model_registration_drift"),
            None,
        ),
        (
            "a refused Run of the author",
            (Author, Refused),
            refused("destination_refused"),
            Some(StopReason::DestinationRefused),
        ),
        (
            "a pause of the author",
            (Author, Paused),
            StopFacts::default(),
            None,
        ),
        (
            "a cancelled Run",
            (Author, Cancelled),
            settled("outcome_unknown", None),
            None,
        ),
        (
            "a Run that works",
            (Author, Claimed),
            completed(attempt()),
            None,
        ),
    ];
    for (name, (kind, status), facts, expected) in cases {
        assert_eq!(stop_reason(kind, status, &facts), expected, "{name}");
    }
}
