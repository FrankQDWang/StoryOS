use super::*;

fn author() -> AgentTraceFacts<'static> {
    AgentTraceFacts {
        kind: AgentRunKind::Author,
        state: AgentRunStatus::Completed,
        answer_bytes: None,
        bound_step_without_decision: None,
        request_too_long: false,
        has_proposal: false,
        has_replacement: false,
        has_research_artifact: false,
        has_memory_write: false,
        missing_result: false,
        has_background_record: false,
        background_outcome: None,
    }
}

#[test]
fn a_bound_step_without_a_decision_proves_no_result_only_at_the_limit() {
    let limit = AgentRunKind::Author.max_run_steps();
    for (position, expected) in [
        (None, ("unknown", "missing")),
        (Some(limit - 2), ("unknown", "missing")),
        (Some(limit - 1), ("no_result", "available")),
        (Some(limit), ("unknown", "missing")),
    ] {
        let task = AgentTraceFacts {
            bound_step_without_decision: position,
            ..author()
        }
        .task();
        assert_eq!((task.outcome, task.evidence), expected);
    }
    for (has_proposal, missing_result, outcome, evidence) in [
        (true, false, "result_recorded", "available"),
        (true, true, "result_recorded", "missing"),
        (false, true, "unknown", "missing"),
    ] {
        let task = AgentTraceFacts {
            bound_step_without_decision: Some(limit - 1),
            has_proposal,
            missing_result,
            ..author()
        }
        .task();
        assert_eq!((task.outcome, task.evidence), (outcome, evidence));
    }
}

#[test]
fn a_retained_write_does_not_change_the_end_of_a_run_or_replace_a_blank_answer() {
    for (state, answer_bytes, outcome) in [
        (AgentRunStatus::Cancelled, None, "cancelled"),
        (AgentRunStatus::Completed, None, "result_recorded"),
        (AgentRunStatus::Completed, Some(0), "empty_answer"),
    ] {
        let task = AgentTraceFacts {
            state,
            answer_bytes,
            has_memory_write: true,
            ..author()
        }
        .task();
        assert_eq!(
            (task.outcome, task.result_kinds),
            (outcome, vec!["memory_write"])
        );
    }
}
