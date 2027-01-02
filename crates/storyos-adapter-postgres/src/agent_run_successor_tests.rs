use storyos_core::{AgentRunKind, HOST_FAKE_TOOL_LOOP_REGISTRATION, UnknownCreateScript};

use super::*;

fn run(model_registration_revision: &str) -> RunPhaseRow {
    RunPhaseRow {
        locked: crate::agent_run_work::LockedRun {
            status: "running".to_owned(),
            kind: AgentRunKind::Author,
            author_message: "SCRIPT:successor-once".to_owned(),
            chapter_id: None,
            decision_position: String::new(),
        },
        conversation_id: None,
        sufficiency: String::new(),
        assembly_manifest_id: String::new(),
        destination_manifest_id: None,
        attempt_id: None,
        decision_id: None,
        continuation_id: None,
        attempt_payload: None,
        assembly_payload: String::new(),
        model_registration_revision: model_registration_revision.to_owned(),
        binding_revision: String::new(),
        registration_current: false,
        budget_bounds: String::new(),
        owner_user_id: String::new(),
        project_id: String::new(),
        grant_id: None,
        grant_scope: None,
        grant_identity: None,
        binding_identity: None,
        later_request: false,
        disclosure_request: None,
    }
}

/// Only the fake Registration reads the script. A Registration that the build does not know
/// gives no successor condition, also for a scripted author message.
#[test]
fn an_unknown_registration_gives_no_successor_condition() {
    let payload = serde_json::json!({});
    let conditions = |revision| {
        conditions(
            &run(revision),
            &payload,
            /*unresolved_tool_call*/ false,
        )
    };
    assert_eq!(
        [
            conditions(HOST_FAKE_TOOL_LOOP_REGISTRATION.revision),
            conditions("unknown-registration-revision"),
        ],
        [
            scripted_successor_conditions(UnknownCreateScript::Once),
            None,
        ]
    );
}
