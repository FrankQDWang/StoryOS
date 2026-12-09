use storyos_core::AttemptRecordFacts;

use super::ModelAttemptRecord;

fn facts(stored: Option<&str>) -> AttemptRecordFacts {
    ModelAttemptRecord::decode(stored).unwrap().facts
}

#[test]
fn no_attempt_and_a_null_record_give_each_fact_as_absent() {
    assert_eq!(facts(None), AttemptRecordFacts::default());
    assert_eq!(facts(Some("null")), AttemptRecordFacts::default());
}

#[test]
fn a_key_with_the_value_null_is_present() {
    assert_eq!(
        facts(Some(
            r#"{"original_result_retrieval": null, "unknown_create_successor": null,
                "cancellation_duties_refused": null, "observed_after_cancellation": null}"#
        )),
        AttemptRecordFacts {
            retrieval_subject: true,
            successor_subject: true,
            tool_request: false,
            advances_continuation: false,
            cancellation_duties_refused: true,
            observed_after_cancellation: true,
        }
    );
}

#[test]
fn the_decision_is_a_tool_request_only_when_its_kind_is_the_string_tool_request() {
    assert!(facts(Some(r#"{"decision": {"kind": "tool_request"}}"#)).tool_request);
    for record in [
        r#"{"decision": {"kind": "answer"}}"#,
        r#"{"decision": {"kind": null}}"#,
        r#"{"decision": {}}"#,
        r#"{"kind": "tool_request"}"#,
    ] {
        assert!(!facts(Some(record)).tool_request, "{record}");
    }
}

#[test]
fn the_decision_advances_the_continuation_only_when_the_value_is_the_boolean_true() {
    assert!(facts(Some(r#"{"decision": {"advances_continuation": true}}"#)).advances_continuation);
    for record in [
        r#"{"decision": {"advances_continuation": false}}"#,
        r#"{"decision": {"advances_continuation": "true"}}"#,
        r#"{"decision": {"advances_continuation": null}}"#,
        r#"{"decision": {}}"#,
        r#"{"advances_continuation": true}"#,
    ] {
        assert!(!facts(Some(record)).advances_continuation, "{record}");
    }
}

#[test]
fn a_record_that_does_not_decode_gives_each_fact_as_absent() {
    // PostgreSQL stores a jsonb record deeper than the nesting limit of the decoder.
    let deep = format!(
        r#"{{"original_result_retrieval": {}1{}}}"#,
        "[".repeat(200),
        "]".repeat(200)
    );
    let decoded = ModelAttemptRecord::decode(Some(&deep));
    assert!(decoded.is_err());
    assert_eq!(
        ModelAttemptRecord::facts_of(&decoded),
        AttemptRecordFacts::default()
    );
}
