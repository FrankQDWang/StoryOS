#[test]
fn agent_run_query_rejects_malformed_captured_settings_revision() {
    let generated = super::tests::all_generated_files();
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
    let generated = super::tests::all_generated_files();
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
        target["timeline"] = serde_json::json!([{
            "kind": "tool_use", "tool_call_id": id,
            "tool_use": {"kind": "memory_read", "state": "done", "title": title, "memory_entry_id": id}
        }]);
        assert!(validator.is_valid(&response), "{schema_file}");
        for (path, value) in [
            ("results/0/memory_entry_id", serde_json::json!("not-a-uuid")),
            ("results/0/title", serde_json::json!("锁".repeat(31))),
            ("results/0/title", serde_json::json!("")),
            (
                "timeline/0/tool_use/memory_entry_id",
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

/// The call of a Work Note has a UUID, as the call of a Tool Use, in the Run read and in the
/// Conversation read (#2505).
#[test]
fn run_reads_reject_a_work_note_with_a_malformed_call() {
    let generated = super::tests::all_generated_files();
    for (schema_file, wire_file, run) in [
        ("agent-run-response.schema.json", "get-agent-run.json", ""),
        (
            "project-conversation-response.schema.json",
            "get-project-conversation.json",
            "/runs/0",
        ),
    ] {
        let file = |folder: &str, name: &str| -> serde_json::Value {
            let path = format!("generated/{folder}/storyos-public-release-1/{name}");
            serde_json::from_slice(&generated[path.as_str()]).expect("the file is JSON")
        };
        let schema = file("json-schema", schema_file);
        let validator = jsonschema::options()
            .should_validate_formats(true)
            .build(&schema)
            .expect("response schema must compile");
        let mut response = file("golden-wire", wire_file);
        response.pointer_mut(run).expect("the Run exists")["timeline"] = serde_json::json!([{
            "kind": "work_note", "tool_call_id": "018f0000-0000-7001-8000-000000000d62",
            "text": "先读第三章。"
        }]);
        let mut malformed = response.clone();
        *malformed
            .pointer_mut(&format!("{run}/timeline/0/tool_call_id"))
            .expect("the field exists") = serde_json::json!("not-a-uuid");

        assert_eq!(
            [
                validator.is_valid(&response),
                validator.is_valid(&malformed)
            ],
            [true, false],
            "{schema_file}"
        );
    }
}

/// A request of each form that the contract had before the form `version` keeps its bytes and
/// its digest. The digests are those of the contract before the change (#2403).
#[test]
fn a_create_agent_run_request_of_the_earlier_forms_keeps_its_digest() {
    let requests = [
        r#"{"command_schema":"storyos.command.create-agent-run.request.v2","create_agent_run_input":{
            "conversation":{"kind":"new"},"author_message":{"text":"Write the next scene."},
            "working_target":{"kind":"current_chapter","chapter_id":"018f0000-0000-7001-8000-000000000301"},
            "instruction":{"kind":"absent"},"cause":{"kind":"author_request"},
            "client_contract_revision":"r1","security_policy_revision":"s1",
            "correlation_id":"018f0000-0000-7001-8000-000000000a31"}}"#,
        r#"{"command_schema":"storyos.command.create-agent-run.request.v2","create_agent_run_input":{
            "conversation":{"kind":"existing","conversation_id":"018f0000-0000-7001-8000-000000000a36"},
            "author_message":{"text":"Make it shorter."},
            "working_target":{"kind":"current_chapter","chapter_id":"018f0000-0000-7001-8000-000000000301"},
            "instruction":{"kind":"absent"},"cause":{"kind":"author_request"},
            "skill_selections":[{"name":"style","package_digest":"sha256:00"}],
            "reasoning_effort":"high","client_contract_revision":"r1","security_policy_revision":"s1",
            "correlation_id":"018f0000-0000-7001-8000-000000000a31"}}"#,
    ];
    let digests = requests.map(|request| {
        let body: crate::CreateAgentRunRequest =
            serde_json::from_str(request).expect("a request of today parses");
        let bytes = serde_json::to_vec(&serde_json::to_value(&body).unwrap()).unwrap();
        crate::digest::sha256_prefixed(bytes)
    });

    assert_eq!(
        digests,
        [
            "sha256:c6e331e3f7fcd22740556be1650be49e426d5c69ae44c8bb3b552f5f22f87eca",
            "sha256:fe95d266dd13369b1407095194e543c30a25a8ed984311e13938baa32a1333d6",
        ]
    );
}

/// Each combination of the selection kind and the message fields has one form, or none (ADR
/// 0138). A `null` value of an optional field is not an absent field.
#[test]
fn each_combination_of_the_selection_kind_and_the_message_fields_has_its_form() {
    let message = r#""author_message":{"text":"m"}"#;
    let target = r#""working_target":{"kind":"current_chapter","chapter_id":"c"}"#;
    let skills = r#""skill_selections":[{"name":"s","package_digest":"d"}]"#;
    let point = r#""insertion_point":{"base_authoritative_revision_id":"b",
        "coordinate_profile":"storyos.editor.utf16-code-unit.v1",
        "point":{"manuscript_block_id":"k","offset":3}}"#;
    let form = |conversation: &str, fields: &[&str]| {
        let mut parts = vec![
            format!(r#""conversation":{conversation}"#),
            r#""instruction":{"kind":"absent"},"cause":{"kind":"author_request"}"#.to_owned(),
            r#""client_contract_revision":"r","security_policy_revision":"s","correlation_id":"x""#
                .to_owned(),
        ];
        parts.extend(fields.iter().map(|field| (*field).to_owned()));
        serde_json::from_str::<crate::release1_agent_run::CreateAgentRunInput>(&format!(
            "{{{}}}",
            parts.join(",")
        ))
        .ok()
        .map(|input| match input.form() {
            None => "invalid",
            Some(crate::CreateAgentRunForm::Message { .. }) => "message",
            Some(crate::CreateAgentRunForm::Version { .. }) => "version",
        })
    };
    let version = r#"{"kind":"version","conversation_id":"v","run_id":"r"}"#;
    let kinds = [
        r#"{"kind":"new"}"#,
        r#"{"kind":"existing","conversation_id":"v"}"#,
        r#"{"kind":"existing","conversation_id":"v","after_run_id":"r"}"#,
        r#"{"kind":"branch","run_id":"r"}"#,
    ];
    let fields = [message, target, skills, point];
    // Each subset of the four fields, as the bits of `subset`.
    let subsets = (0..16_usize).map(|subset| {
        let chosen: Vec<_> = (0..4)
            .filter(|bit| subset & (1 << bit) != 0)
            .map(|bit| fields[bit])
            .collect();
        (subset & 0b011 == 0b011, subset == 0, chosen)
    });

    for (complete, empty, chosen) in subsets {
        for kind in kinds {
            let expected = if complete { "message" } else { "invalid" };
            assert_eq!(form(kind, &chosen), Some(expected), "{kind} {chosen:?}");
        }
        let expected = if empty { "version" } else { "invalid" };
        assert_eq!(form(version, &chosen), Some(expected), "{chosen:?}");
    }
    let nulls = [
        r#""author_message":null"#,
        r#""working_target":null"#,
        r#""skill_selections":null"#,
        r#""insertion_point":null"#,
    ];
    for (index, null) in nulls.into_iter().enumerate() {
        let mut others = fields[..2].to_vec();
        if index < 2 {
            others.remove(index);
        }
        others.push(null);
        for kind in kinds {
            assert_eq!(form(kind, &others), None, "{kind} {null}");
        }
        assert_eq!(form(version, &[null]), None, "{null}");
    }
    // A field that the kind does not have refuses the request, also for the kind `new`.
    for kind in [
        r#"{"kind":"new","after_run_id":"r"}"#,
        r#"{"kind":"new","conversation_id":"v"}"#,
        r#"{"kind":"existing","conversation_id":"v","after_run_id":null}"#,
        r#"{"kind":"existing","conversation_id":"v","run_id":"r"}"#,
        r#"{"kind":"version","conversation_id":"v","run_id":"r","after_run_id":"r"}"#,
        r#"{"kind":"branch"}"#,
        r#"{"kind":"branch","run_id":null}"#,
        r#"{"kind":"branch","run_id":"r","conversation_id":"v"}"#,
        r#"{"kind":"branch","run_id":"r","after_run_id":"r"}"#,
    ] {
        assert_eq!(form(kind, &[message, target]), None, "{kind}");
    }
}
