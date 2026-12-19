use std::sync::Arc;

use super::{VersionRequest, stored_turn_input};

/// The status and the problem code of a version whose stored request is `payload`, or the
/// message of its input.
fn version(payload: &str) -> Result<String, (u16, String)> {
    let version = VersionRequest {
        conversation_id: "018f0000-0000-7001-8000-000000000a36".to_owned(),
        run_id: "018f0000-0000-7001-8000-000000000a37".to_owned(),
        reasoning_effort: None,
    };
    stored_turn_input(payload, &version, None, None, Arc::default())
        .map(|input| input.author_message)
        .map_err(|error| (error.0.as_u16(), error.1.1.code.clone()))
}

fn request(conversation: &str, chapter_id: &str) -> String {
    format!(
        r#"{{"command_schema":"storyos.command.create-agent-run.request.v2","create_agent_run_input":{{
            "conversation":{conversation},"author_message":{{"text":"Write the next scene."}},
            "working_target":{{"kind":"current_chapter","chapter_id":"{chapter_id}"}},
            "instruction":{{"kind":"absent"}},"cause":{{"kind":"author_request"}},
            "client_contract_revision":"r1","security_policy_revision":"s1",
            "correlation_id":"018f0000-0000-7001-8000-000000000a31"}}}}"#
    )
}

/// A stored request that the contract cannot read, that is not a message, or that has an invalid
/// identity gets 422 `turn_request_unreadable`, not a 500 (ADR 0138).
#[test]
fn a_stored_request_that_the_contract_cannot_read_gets_422_turn_request_unreadable() {
    let chapter = "018f0000-0000-7001-8000-000000000301";
    let unreadable = Err((422, "turn_request_unreadable".to_owned()));

    // The stored request of the first Run of a branch has the branch form (ADR 0140).
    for conversation in [
        r#"{"kind":"new"}"#,
        r#"{"kind":"branch","run_id":"018f0000-0000-7001-8000-000000000a38"}"#,
    ] {
        assert_eq!(
            version(&request(conversation, chapter)),
            Ok("Write the next scene.".to_owned()),
            "{conversation}"
        );
    }
    for payload in [
        "{}".to_owned(),
        "not json".to_owned(),
        request(r#"{"kind":"old"}"#, chapter),
        request(r#"{"kind":"new"}"#, "not-a-uuid"),
        request(
            r#"{"kind":"version","conversation_id":"v","run_id":"r"}"#,
            chapter,
        ),
    ] {
        assert_eq!(version(&payload), unreadable, "{payload}");
    }
}
