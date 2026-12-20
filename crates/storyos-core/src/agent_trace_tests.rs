use super::*;

fn author() -> AgentTraceFacts<'static> {
    AgentTraceFacts {
        kind: AgentRunKind::Author,
        state: AgentRunStatus::Completed,
        answer_bytes: None,
        bound_step_without_decision: None,
        request_too_long: false,
        has_proposal: false,
        has_research_artifact: false,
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
    let task = AgentTraceFacts {
        has_proposal: true,
        bound_step_without_decision: Some(limit - 1),
        ..author()
    }
    .task();
    assert_eq!(
        (task.outcome, task.result_kinds),
        ("result_recorded", vec!["proposal"])
    );
}
