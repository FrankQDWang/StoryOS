#[test]
fn agent_run_query_rejects_malformed_captured_settings_revision() {
    let generated = super::generated_files()
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    let schema: serde_json::Value = serde_json::from_slice(
        &generated["generated/json-schema/storyos-public-release-1/agent-run-response.schema.json"],
    )
    .expect("AgentRun response schema must be JSON");
    let validator = jsonschema::options()
        .should_validate_formats(true)
        .build(&schema)
        .expect("AgentRun response schema must compile");
    let mut response: serde_json::Value = serde_json::from_slice(
        &generated["generated/golden-wire/storyos-public-release-1/get-agent-run.json"],
    )
    .expect("positive AgentRun response must be JSON");
    assert!(validator.is_valid(&response));
    // ADR 0113: the Run read has no `evidence`, and the read of one Model Attempt has an
    // array. A null is neither form.
    let mut attempt_read = response.clone();
    attempt_read["evidence"] = serde_json::json!([]);
    assert!(validator.is_valid(&attempt_read));
    attempt_read["evidence"] = serde_json::Value::Null;
    assert!(!validator.is_valid(&attempt_read));
    response["captured_memory_settings"] = serde_json::json!({
        "kind": "available",
        "memory_settings_revision": response["memory_settings_revision"],
        "use_enabled": true,
        "contribution_enabled": false
    });
    assert!(validator.is_valid(&response));
    response["context"]["passage_targets"] = serde_json::json!([{
        "chapter_id": response["run_id"],
        "base_authoritative_revision_id": response["run_id"],
        "manuscript_block_ids": [response["run_id"]]
    }]);
    assert!(validator.is_valid(&response));
    for path in [
        "/context/passage_targets/0/chapter_id",
        "/context/passage_targets/0/base_authoritative_revision_id",
        "/context/passage_targets/0/manuscript_block_ids/0",
    ] {
        let mut malformed = response.clone();
        *malformed.pointer_mut(path).expect("target ID exists") = serde_json::json!("not-a-uuid");
        assert!(!validator.is_valid(&malformed));
    }
    response["decision"] = serde_json::json!({
        "kind": "prose_change", "decision_id": response["run_id"],
        "opened_proposal": {"kind": "absent"}, "producer_input": "new candidate", "selected": true,
        "text": "new candidate", "continuation": {"kind": "absent"}, "authoritative": false,
        "locations": [{"chapter_id": response["run_id"], "manuscript_block_id": response["run_id"],
          "base_authoritative_revision_id": response["run_id"], "candidate_text": "new candidate",
          "explanation": "Revise the selected candidate.", "current": null,
          "outcome": {"kind": "revised", "proposal_id": response["run_id"], "operation_id": response["run_id"],
            "revision_id": response["run_id"], "prior_revision_id": response["run_id"], "validation_receipt_id": response["run_id"]}}]
    });
    assert!(validator.is_valid(&response));
    response["decision"]["locations"][0]["outcome"]["prior_revision_id"] =
        serde_json::json!("not-a-uuid");
    assert!(!validator.is_valid(&response));
    response["decision"]["locations"][0]["outcome"]["prior_revision_id"] =
        response["run_id"].clone();
    response["captured_memory_settings"]["memory_settings_revision"] =
        serde_json::json!("not-a-uuid");
    assert!(!validator.is_valid(&response));
}

#[test]
fn run_reads_reject_a_malformed_memory_use_and_memory_read() {
    let generated = super::generated_files()
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    // A used entry and a read of an entry have the limits of a written entry, in the Run read
    // and in the Conversation read (#2396).
    for (schema_file, wire_file, run) in [
        ("agent-run-response.schema.json", "get-agent-run.json", ""),
        (
            "project-conversation-response.schema.json",
            "get-project-conversation.json",
            "/runs/0",
        ),
    ] {
        let schema: serde_json::Value = serde_json::from_slice(
            &generated
                [format!("generated/json-schema/storyos-public-release-1/{schema_file}").as_str()],
        )
        .expect("response schema must be JSON");
        let validator = jsonschema::options()
            .should_validate_formats(true)
            .build(&schema)
            .expect("response schema must compile");
        let mut response: serde_json::Value = serde_json::from_slice(
            &generated
                [format!("generated/golden-wire/storyos-public-release-1/{wire_file}").as_str()],
        )
        .expect("positive response must be JSON");
        let id = "018f0000-0000-7001-8000-000000000d61";
        // 30 characters, one of them outside the Basic Multilingual Plane.
        let title = format!("𠀀{}", "锁".repeat(29));
        let target = response.pointer_mut(run).expect("the Run exists");
        target["results"] = serde_json::json!([{
            "kind": "memory_use", "decision_id": id, "memory_entry_id": id,
            "entry_type": "foreshadowing", "title": title, "current": true
        }]);
        target["tool_uses"] = serde_json::json!([{
            "kind": "memory_read", "state": "done", "title": title, "memory_entry_id": id
        }]);
        assert!(validator.is_valid(&response), "{schema_file}");
        for (path, value) in [
            ("results/0/memory_entry_id", serde_json::json!("not-a-uuid")),
            ("results/0/title", serde_json::json!("锁".repeat(31))),
            ("results/0/title", serde_json::json!("")),
            (
                "tool_uses/0/memory_entry_id",
                serde_json::json!("not-a-uuid"),
            ),
        ] {
            let mut malformed = response.clone();
            *malformed
                .pointer_mut(&format!("{run}/{path}"))
                .expect("the field exists") = value;
            assert!(!validator.is_valid(&malformed), "{schema_file} {path}");
        }
    }
}
