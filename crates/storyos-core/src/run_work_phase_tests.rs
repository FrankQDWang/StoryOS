use super::{
    AttemptPhase, AttemptRecordFacts, CancellationDuties, RecoverySubjects, RunWorkFacts,
    RunWorkPhase, run_work_phase,
};
use crate::{AgentRunKind, AgentRunStatus};

/// A claimed Run of the author at position 1 whose Attempt has a bound Decision that is not a
/// Tool request. No condition of rows 1 to 9 holds.
fn claimed() -> RunWorkFacts {
    RunWorkFacts {
        status: AgentRunStatus::Claimed,
        kind: AgentRunKind::Author,
        decision_position: 1,
        checked_step: None,
        attempt: true,
        destination_context_manifest: true,
        decision: true,
        continuation_binding: true,
        record: AttemptRecordFacts::default(),
    }
}

fn phase(change: impl FnOnce(&mut RunWorkFacts)) -> RunWorkPhase {
    let mut facts = claimed();
    change(&mut facts);
    run_work_phase(&facts)
}

/// The facts of a background Run between two RunSteps whose claim did not check the queue of
/// the author at this position.
fn between_steps(facts: &mut RunWorkFacts) {
    facts.attempt = false;
    facts.decision = false;
    facts.continuation_binding = false;
    facts.kind = AgentRunKind::MemoryCapture;
}

/// The condition of each row of table 1 holds after its change. Each change sets only the facts
/// of its condition, and a later row keeps an earlier condition false.
/// A change that makes the condition of one row hold.
type Change = fn(&mut RunWorkFacts);

const ROWS: [(usize, Change); 9] = [
    (1, |facts| facts.status = AgentRunStatus::Cancelled),
    (2, |facts| facts.status = AgentRunStatus::Queued),
    (3, between_steps),
    (4, |facts| {
        facts.attempt = false;
        facts.decision = false;
        facts.continuation_binding = false;
        facts.kind = AgentRunKind::Author;
    }),
    (5, |facts| facts.destination_context_manifest = false),
    (6, |facts| {
        facts.decision = false;
        facts.record.retrieval_subject = true;
    }),
    (7, |facts| facts.decision = false),
    (8, |facts| facts.record.tool_request = true),
    (9, |facts| {
        facts.continuation_binding = false;
        facts.record.advances_continuation = true;
    }),
];

/// The row of table 1 that gives `phase`.
fn row(phase: RunWorkPhase) -> usize {
    match phase {
        RunWorkPhase::Cancelled(_) => 1,
        RunWorkPhase::Settled => 2,
        RunWorkPhase::BetweenSteps(_) => 3,
        RunWorkPhase::BeforeRequest => 4,
        RunWorkPhase::Attempt(AttemptPhase::DestinationContextManifestMissing) => 5,
        RunWorkPhase::Attempt(AttemptPhase::Recovery(_)) => 6,
        RunWorkPhase::Attempt(AttemptPhase::ClaimedCreate) => 7,
        RunWorkPhase::Attempt(AttemptPhase::ToolCalls) => 8,
        RunWorkPhase::Attempt(AttemptPhase::BindContinuation) => 9,
        RunWorkPhase::Attempt(AttemptPhase::Complete) => 10,
    }
}

/// Two conditions that cannot hold together. One status excludes the other. With no Attempt,
/// the stored record is absent, so no fact of the record holds.
fn excluded(earlier: usize, later: usize) -> bool {
    (earlier, later) == (1, 2) || (matches!(earlier, 3 | 4) && matches!(later, 6 | 8 | 9))
}

#[test]
fn row_1_a_cancelled_run_gives_its_duties() {
    assert_eq!(
        phase(|facts| facts.status = AgentRunStatus::Cancelled),
        RunWorkPhase::Cancelled(CancellationDuties {
            reconcile_retrieval: false,
            read_pending_abort: true,
            observe_create: false,
        })
    );
}

#[test]
fn row_2_a_settled_or_requeued_run_is_settled() {
    for status in [
        AgentRunStatus::Queued,
        AgentRunStatus::Completed,
        AgentRunStatus::Waiting,
        AgentRunStatus::Refused,
        AgentRunStatus::Paused,
    ] {
        assert_eq!(
            phase(|facts| facts.status = status),
            RunWorkPhase::Settled,
            "{status:?}"
        );
    }
}

#[test]
fn row_3_a_background_run_with_no_attempt_is_between_steps_until_the_claim_checks_the_queue() {
    assert_eq!(phase(between_steps), RunWorkPhase::BetweenSteps(1));
    assert_eq!(
        phase(|facts| {
            between_steps(facts);
            facts.checked_step = Some(0);
        }),
        RunWorkPhase::BetweenSteps(1),
        "the claim checked the queue at an earlier position"
    );
    assert_eq!(
        phase(|facts| {
            between_steps(facts);
            facts.checked_step = Some(1);
        }),
        RunWorkPhase::BeforeRequest,
        "the claim checked the queue at this position"
    );
    assert_eq!(
        phase(|facts| {
            between_steps(facts);
            facts.kind = AgentRunKind::Subrun;
        }),
        RunWorkPhase::BeforeRequest,
        "a Subrun does not give way"
    );
}

#[test]
fn row_4_a_run_of_the_author_with_no_attempt_does_the_work_before_the_request() {
    assert_eq!(phase(ROWS[3].1), RunWorkPhase::BeforeRequest);
}

#[test]
fn row_5_an_attempt_with_no_destination_context_manifest_is_an_error() {
    assert_eq!(
        phase(|facts| facts.destination_context_manifest = false),
        RunWorkPhase::Attempt(AttemptPhase::DestinationContextManifestMissing)
    );
}

#[test]
fn row_6_an_attempt_with_no_decision_and_a_recovery_subject_recovers() {
    for (retrieval, successor) in [(true, false), (false, true), (true, true)] {
        assert_eq!(
            phase(|facts| {
                facts.decision = false;
                facts.continuation_binding = false;
                facts.record.retrieval_subject = retrieval;
                facts.record.successor_subject = successor;
            }),
            RunWorkPhase::Attempt(AttemptPhase::Recovery(RecoverySubjects {
                retrieval,
                successor
            }))
        );
    }
}

#[test]
fn row_7_an_attempt_with_no_decision_and_no_recovery_subject_sends_the_claimed_create_again() {
    assert_eq!(
        phase(|facts| {
            facts.decision = false;
            facts.continuation_binding = false;
        }),
        RunWorkPhase::Attempt(AttemptPhase::ClaimedCreate)
    );
}

#[test]
fn row_8_a_tool_request_goes_to_the_tool_calls() {
    assert_eq!(
        phase(|facts| facts.record.tool_request = true),
        RunWorkPhase::Attempt(AttemptPhase::ToolCalls)
    );
}

#[test]
fn row_9_a_decision_that_advances_the_continuation_with_no_binding_binds_it() {
    assert_eq!(
        phase(|facts| {
            facts.continuation_binding = false;
            facts.record.advances_continuation = true;
        }),
        RunWorkPhase::Attempt(AttemptPhase::BindContinuation)
    );
    assert_eq!(
        phase(|facts| facts.record.advances_continuation = true),
        RunWorkPhase::Attempt(AttemptPhase::Complete),
        "the continuation is already bound"
    );
    assert_eq!(
        phase(|facts| facts.continuation_binding = false),
        RunWorkPhase::Attempt(AttemptPhase::Complete),
        "the decision does not advance the continuation"
    );
}

#[test]
fn row_10_each_other_case_completes() {
    assert_eq!(phase(|_| {}), RunWorkPhase::Attempt(AttemptPhase::Complete));
}

#[test]
fn of_two_rows_whose_conditions_hold_together_the_earlier_row_gives_the_phase() {
    for (earlier, make_earlier) in ROWS {
        for (later, make_later) in ROWS.into_iter().filter(|(later, _)| *later > earlier) {
            if excluded(earlier, later) {
                continue;
            }
            let mut facts = claimed();
            make_later(&mut facts);
            make_earlier(&mut facts);
            assert_eq!(
                row(run_work_phase(&facts)),
                earlier,
                "rows {earlier} and {later}: {facts:?}"
            );
        }
    }
}

fn duties(change: impl FnOnce(&mut RunWorkFacts)) -> CancellationDuties {
    match phase(|facts| {
        facts.status = AgentRunStatus::Cancelled;
        facts.decision_position = 0;
        facts.decision = false;
        facts.continuation_binding = false;
        change(facts);
    }) {
        RunWorkPhase::Cancelled(duties) => duties,
        other => panic!("a cancelled Run gave {other:?}"),
    }
}

#[test]
fn a_cancelled_run_reconciles_its_retrieval_first_unless_its_duties_are_refused() {
    assert!(duties(|facts| facts.record.retrieval_subject = true).reconcile_retrieval);
    assert!(!duties(|_| {}).reconcile_retrieval, "no retrieval subject");
    assert!(
        !duties(|facts| {
            facts.record.retrieval_subject = true;
            facts.record.cancellation_duties_refused = true;
        })
        .reconcile_retrieval,
        "the duties are refused"
    );
}

#[test]
fn a_cancelled_run_reads_its_pending_abort_unless_its_duties_are_refused() {
    assert!(duties(|_| {}).read_pending_abort);
    assert!(!duties(|facts| facts.record.cancellation_duties_refused = true).read_pending_abort);
}

#[test]
fn a_cancelled_run_observes_its_first_create_one_new_time() {
    assert!(duties(|_| {}).observe_create);
    assert!(
        !duties(|facts| facts.record.retrieval_subject = true).observe_create,
        "a retrieval subject"
    );
    assert!(
        !duties(|facts| facts.record.observed_after_cancellation = true).observe_create,
        "an observation after the cancellation"
    );
    assert!(
        !duties(|facts| facts.decision_position = 1).observe_create,
        "a later Decision position"
    );
}
