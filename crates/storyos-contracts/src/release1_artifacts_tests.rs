use super::release1_operation_writer::{declarations, table_source};
use super::{
    OPENAPI_PATH, check_contract_graph, check_release1_artifacts, contract_graph_bytes,
    release1_protocol_profile, stray_artifact,
};
use crate::release1::AuthoritativeChapterRevision;
use crate::release1::HttpMethod;
use crate::release1_author_edit::{
    ApplyAuthorEditEffect, AuthorEditConflictReason, AuthorEditPrimitive, AuthorEditRefusalReason,
    NoEffectReason,
};
use crate::release1_operation_table::{OPERATION_TABLE, registered_operations};

pub(super) type GeneratedFiles = std::collections::BTreeMap<&'static str, Vec<u8>>;

/// Tests share the bytes of all generated files. Disk checks generate their own expected bytes.
pub(super) fn all_generated_files() -> &'static GeneratedFiles {
    static FILES: std::sync::LazyLock<GeneratedFiles> =
        std::sync::LazyLock::new(|| super::generated_files().into_iter().collect());
    &FILES
}

/// The undo of a first line sends no value (ADR 0126). A null is not a value.
#[test]
fn the_first_line_edit_has_a_value_or_no_field() {
    let edit = |value: Option<serde_json::Value>| {
        let mut edit = serde_json::json!({
            "kind": "set_first_line",
            "manuscript_block_id": "018f0000-0000-7001-8000-000000000031",
        });
        if let Some(value) = value {
            edit["first_line"] = value;
        }
        edit
    };
    for accepted in [edit(None), edit(Some("flush".into()))] {
        let read = serde_json::from_value::<AuthorEditPrimitive>(accepted.clone()).unwrap();
        assert_eq!(serde_json::to_value(read).unwrap(), accepted);
    }
    let null = edit(Some(serde_json::Value::Null));
    assert!(serde_json::from_value::<AuthorEditPrimitive>(null).is_err());
}

#[test]
fn apply_author_edit_unknown_observation_cannot_disable_reconciliation() {
    let admitted = serde_json::json!({
        "observation_kind": "admission_committed",
        "command_id": "018f0000-0000-7001-8000-000000000031",
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000032",
        "reconciliation_required": true
    });
    assert_eq!(
        serde_json::from_value::<crate::release1_author_edit_outcome::ApplyAuthorEditUnknownObservation>(admitted.clone())
            .expect("the required observation must deserialize"),
        crate::release1_author_edit_outcome::ApplyAuthorEditUnknownObservation::AdmissionCommitted {
            command_id: "018f0000-0000-7001-8000-000000000031".to_owned(),
            author_command_admission_id: "018f0000-0000-7001-8000-000000000032".to_owned(),
            reconciliation_required: crate::release1_author_edit_outcome::ReconciliationRequired,
        }
    );
    assert_eq!(
        serde_json::to_value(
            crate::release1_author_edit_outcome::ApplyAuthorEditUnknownObservation::AdmissionCommitted {
                command_id: "018f0000-0000-7001-8000-000000000031".to_owned(),
                author_command_admission_id: "018f0000-0000-7001-8000-000000000032".to_owned(),
                reconciliation_required: crate::release1_author_edit_outcome::ReconciliationRequired,
            }
        )
        .expect("required reconciliation observation must serialize"),
        admitted
    );
    let mut disabled = admitted.clone();
    disabled["reconciliation_required"] = serde_json::json!(false);
    assert!(
        serde_json::from_value::<
            crate::release1_author_edit_outcome::ApplyAuthorEditUnknownObservation,
        >(disabled)
        .is_err()
    );
    let mut surplus = admitted;
    surplus["receipt_id"] = serde_json::json!("018f0000-0000-7001-8000-000000000033");
    assert!(
        serde_json::from_value::<
            crate::release1_author_edit_outcome::ApplyAuthorEditUnknownObservation,
        >(surplus)
        .is_err()
    );

    assert_eq!(
        serde_json::to_value(crate::release1_author_edit_outcome::ApplyAuthorEditOutcome::Rejected {
            reason: crate::release1_author_edit_outcome::ApplyAuthorEditRejectionReason::ChallengeExpiredUnconsumed,
        })
        .expect("rejected outcome serializes"),
        serde_json::json!({
            "outcome_kind": "rejected",
            "reason": "challenge_expired_unconsumed"
        })
    );
}

#[test]
fn generated_openapi_file_references_resolve_from_the_openapi_directory() {
    let generated = all_generated_files();
    let openapi =
        String::from_utf8(generated[OPENAPI_PATH].clone()).expect("OpenAPI must be UTF-8");
    let repo_root = super::super::repository_root();
    let openapi_path = repo_root.join(OPENAPI_PATH);
    let openapi_directory = openapi_path
        .parent()
        .expect("OpenAPI artifact path must have a parent");
    let references = openapi.lines().filter_map(|line| {
        line.trim()
            .strip_prefix("$ref: ")
            .map(|reference| reference.trim_matches('\''))
    });

    let mut resolved_references = std::collections::BTreeSet::new();
    for reference in references {
        let resolved = openapi_directory.join(reference);
        let resolved = resolved.canonicalize().unwrap_or_else(|error| {
            panic!(
                "OpenAPI reference {reference} must resolve from {}: {error}",
                openapi_directory.display()
            )
        });
        let relative = resolved
            .strip_prefix(repo_root)
            .expect("OpenAPI schema references must remain inside the repository")
            .to_str()
            .expect("generated artifact paths must be UTF-8")
            .to_owned();
        assert!(
            generated.contains_key(relative.as_str()),
            "OpenAPI reference {reference} must resolve to a generated artifact"
        );
        resolved_references.insert(relative);
    }
    let schema_paths = schema_paths();
    let expected_references = registered_operations()
        .flat_map(|registered| {
            let operation = registered.operation;
            let request = (operation.method != HttpMethod::Get).then_some(operation.request_schema);
            request
                .into_iter()
                .chain([operation.response_schema])
                .map(|schema_id| schema_paths[schema_id].to_owned())
                .collect::<Vec<_>>()
        })
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(resolved_references, expected_references);
}

#[test]
fn author_edit_response_v3_keeps_activity_only_on_the_applied_variant() {
    let generated = all_generated_files();
    let profile = release1_protocol_profile();
    assert_eq!(
        profile.contract_revision,
        "release1-wire-catalog-2026-09-27-expiry-rebuild"
    );
    assert_eq!(
        profile.release_identity.web_client_contract_revision,
        "storyos.web-client.release-1.v3"
    );
    assert_eq!(
        profile.release_identity.server_contract_revision,
        "storyos.server.release-1.v7"
    );
    assert_eq!(
        profile.release_identity.worker_contract_revision,
        "storyos.worker.release-1.v6"
    );
    assert_eq!(
        profile.release_identity.generated_client_revision,
        "storyos.typescript-client.release-1.v34"
    );
    let schema: serde_json::Value = serde_json::from_slice(
        &generated["generated/json-schema/storyos-public-release-1/apply-author-edit-response.schema.json"],
    )
    .expect("response schema must be JSON");
    assert_eq!(
        schema["$id"],
        "storyos.command.apply-author-edit.response.v3"
    );
    assert_eq!(
        schema["$defs"]["DomainReceipt"]["required"],
        serde_json::json!([
            "receipt_id",
            "project_scope",
            "command_kind",
            "command_digest",
            "idempotency_key",
            "producer_cause",
            "author_command_admission_id",
            "expected_heads",
            "prior_heads",
            "resulting_heads",
            "authoritative_revision_ids",
            "proposal_revision_ids",
            "authoritative_commit_ids",
            "author_action_sequence",
            "draft_artifact_refs",
            "artifact_lifecycle_event_refs",
            "condition_refs",
            "result",
            "created_at"
        ])
    );
    let outcomes = schema["$defs"]["ApplyAuthorEditEffect"]["oneOf"]
        .as_array()
        .expect("Author Edit outcomes are a union");
    let authoritative = outcomes
        .iter()
        .find(|outcome| outcome["properties"]["kind"]["const"] == "authoritative_applied")
        .expect("authoritative outcome exists");
    assert!(
        authoritative["required"]
            .as_array()
            .expect("applied required fields are an array")
            .contains(&serde_json::json!("project_activity_position"))
    );
    for outcome in outcomes
        .iter()
        .filter(|outcome| outcome["properties"]["kind"]["const"] != "authoritative_applied")
    {
        assert!(
            !outcome["required"]
                .as_array()
                .expect("outcome required fields are an array")
                .contains(&serde_json::json!("project_activity_position"))
        );
        assert!(
            outcome["properties"]
                .as_object()
                .expect("outcome properties are an object")
                .get("project_activity_position")
                .is_none()
        );
        assert_eq!(outcome["additionalProperties"], false);
    }

    let applied = serde_json::to_value(ApplyAuthorEditEffect::AuthoritativeApplied {
        authoritative_revision: AuthoritativeChapterRevision {
            revision_id: "revision-1".to_owned(),
            body: "body".to_owned(),
            blocks: vec![crate::release1::ManuscriptBlock {
                manuscript_block_id: "block-1".to_owned(),
                block_kind: crate::release1::ManuscriptBlockKind::Paragraph,
                text: "body".to_owned(),
                first_line: None,
            }],
        },
        authoritative_commit_id: "commit-1".to_owned(),
        author_action_sequence: "1".to_owned(),
        project_activity_position: "1".to_owned(),
    })
    .expect("applied effect serializes");
    assert_eq!(applied["project_activity_position"], "1");

    let zero_authority = [
        ApplyAuthorEditEffect::NoEffect {
            reason: NoEffectReason::ContentUnchanged,
        },
        ApplyAuthorEditEffect::Conflicted {
            reason: AuthorEditConflictReason::StaleAuthoritativeHead,
            current_authoritative_revision_id: "revision-1".to_owned(),
        },
        ApplyAuthorEditEffect::Refused {
            reason: AuthorEditRefusalReason::InvalidSelection,
        },
    ];
    for effect in zero_authority {
        let mut value = serde_json::to_value(effect).expect("zero-authority effect serializes");
        assert!(value.get("project_activity_position").is_none());
        value["project_activity_position"] = serde_json::json!("1");
        assert!(serde_json::from_value::<ApplyAuthorEditEffect>(value).is_err());
    }

    let declarations = declarations(
        OPERATION_TABLE
            .iter()
            .find(|row| row.operation.operation.operation_id == "applyAuthorEdit")
            .expect("the table has the applyAuthorEdit row"),
    );
    let effect_declaration = declarations
        .lines()
        .find(|line| line.starts_with("export type ApplyAuthorEditEffect ="))
        .expect("generated TypeScript effect declaration exists");
    let variants = effect_declaration.split(" | ").collect::<Vec<_>>();
    assert_eq!(
        variants
            .iter()
            .filter(|variant| variant.contains("project_activity_position"))
            .count(),
        1
    );
    assert!(
        variants
            .iter()
            .any(|variant| variant.contains("authoritative_applied")
                && variant.contains("project_activity_position: string"))
    );
    let generated_client = String::from_utf8(
        generated["generated/typescript/storyos-public-release-1/client.mjs"].clone(),
    )
    .expect("generated client is UTF-8");
    assert!(generated_client.contains(
        "export const GENERATED_CLIENT_REVISION = \"storyos.typescript-client.release-1.v34\";"
    ));
    assert!(
        generated["generated/json-schema/storyos-public-release-1/chapter-response.schema.json"]
            .windows(b"project_activity_position".len())
            .any(|window| window == b"project_activity_position")
    );
}

#[test]
fn check_reports_a_generated_file_that_the_generator_does_not_emit() {
    let root = std::env::temp_dir().join(format!("storyos-contracts-stray-{}", std::process::id()));
    super::write_release1_artifacts(&root).expect("artifacts must write");
    let catalog = root.join("generated/persistence-catalog");
    std::fs::create_dir_all(&catalog).expect("catalog directory must write");
    std::fs::write(catalog.join("release-1-schema.json"), b"{}").expect("catalog must write");
    assert!(check_release1_artifacts(&root).is_ok());

    let stray = root.join("generated/json-schema/storyos-public-release-1/stray.schema.json");
    std::fs::write(&stray, b"{}").expect("stray file must write");
    let error = check_release1_artifacts(&root).expect_err("a stray file is stale");
    assert_eq!(
        (error.kind(), error.to_string()),
        (
            std::io::ErrorKind::InvalidData,
            stray_artifact(&stray).to_string()
        )
    );
    std::fs::remove_dir_all(&root).expect("temporary root must go");
}

#[test]
fn the_writer_emits_no_request_schema_for_a_get_or_stream_operation() {
    let emitted = table_source()
        .schemas
        .iter()
        .map(|schema| schema.schema_id)
        .collect::<std::collections::BTreeSet<_>>();
    for registered in registered_operations() {
        let operation = registered.operation;
        let body = operation.method != HttpMethod::Get;
        assert_eq!(
            emitted.contains(operation.request_schema),
            body,
            "{}",
            operation.operation_id
        );
        assert!(emitted.contains(operation.response_schema));
    }
}

#[test]
fn changed_contract_graph_is_rejected() {
    let mut graph = contract_graph_bytes();
    assert!(check_contract_graph(&graph).is_ok());
    graph[0] = b' ';
    assert!(check_contract_graph(&graph).is_err());
}

#[test]
fn every_registered_operation_matches_its_generated_wire() {
    let generated = all_generated_files();
    let text = |path: &str| String::from_utf8(generated[path].clone()).expect("UTF-8 artifact");
    let openapi = text(OPENAPI_PATH);
    let client = text("generated/typescript/storyos-public-release-1/client.mjs");
    let declaration = text("generated/typescript/storyos-public-release-1/client.d.mts");
    let mut client_positions = Vec::new();
    let mut declaration_positions = Vec::new();
    let graph: serde_json::Value =
        serde_json::from_slice(&contract_graph_bytes()).expect("contract graph must be JSON");
    let implemented_slice = openapi
        .lines()
        .find_map(|line| line.strip_prefix("  x-storyos-implemented-slice: "))
        .expect("OpenAPI names the runtime-implemented slice")
        .split(',')
        .collect::<Vec<_>>();
    let schema_paths = schema_paths();
    for registered in registered_operations() {
        let operation = registered.operation;
        let id = operation.operation_id;
        let statuses = operation
            .responses
            .iter()
            .map(|(status, _)| *status)
            .collect::<Vec<_>>();

        let schema_ref = |schema_id: &str| {
            schema_paths[schema_id]
                .strip_prefix("generated/")
                .expect("schema is a generated artifact")
        };
        let request = (operation.method != HttpMethod::Get).then_some(operation.request_schema);
        for schema_id in request.into_iter().chain([operation.response_schema]) {
            let schema: serde_json::Value =
                serde_json::from_slice(&generated[schema_paths[schema_id]])
                    .expect("generated schema must be JSON");
            assert_eq!(schema["$id"], schema_id);
        }
        if let Some(request) = request {
            let request_schema: serde_json::Value =
                serde_json::from_slice(&generated[schema_paths[request]])
                    .expect("generated schema must be JSON");
            assert_eq!(request_schema["additionalProperties"], false, "{id}");
            assert!(request_schema["properties"].get("nonce").is_none(), "{id}");
        }
        let response_schema: serde_json::Value =
            serde_json::from_slice(&generated[schema_paths[operation.response_schema]])
                .expect("generated schema must be JSON");
        if response_schema.get("oneOf").is_none() {
            assert_eq!(response_schema["additionalProperties"], false, "{id}");
        }
        assert!(implemented_slice.contains(&id), "{id}");

        let path_key = format!("\n  {}:\n", operation.path);
        let path_start = openapi
            .find(&path_key)
            .unwrap_or_else(|| panic!("OpenAPI must contain the path of {id}"));
        let method_key = format!(
            "    {}:\n      operationId: {id}\n",
            operation.method.as_str().to_ascii_lowercase()
        );
        let path_item = &openapi[path_start + path_key.len()..];
        let path_item = &path_item[..path_item.find("\n  /").unwrap_or(path_item.len())];
        let method_start = path_item
            .find(&method_key)
            .unwrap_or_else(|| panic!("OpenAPI must contain the method of {id}"));
        let method_lines = path_item[method_start + method_key.len()..]
            .lines()
            .take_while(|line| line.starts_with("      "))
            .collect::<Vec<_>>();
        let responses_at = method_lines
            .iter()
            .position(|line| *line == "      responses:")
            .unwrap_or_else(|| panic!("OpenAPI must list the responses of {id}"));
        let references = |lines: &[&str]| {
            lines
                .iter()
                .filter_map(|line| line.trim().strip_prefix("$ref: '../")?.strip_suffix('\''))
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let request_references = references(&method_lines[..responses_at]);
        if operation.method == HttpMethod::Get {
            assert_eq!(request_references, Vec::<String>::new(), "{id}");
        } else {
            assert_eq!(
                request_references,
                [schema_ref(operation.request_schema)],
                "{id}"
            );
        }
        let mut referenced_statuses = Vec::new();
        let mut status = None;
        for line in &method_lines[responses_at..] {
            if let Some(code) = line
                .strip_prefix("        '")
                .and_then(|rest| rest.strip_suffix("':"))
            {
                status = Some(code);
            }
            if let Some(reference) = references(&[line]).pop() {
                assert_eq!(reference, schema_ref(operation.response_schema), "{id}");
                referenced_statuses
                    .push(status.unwrap_or_else(|| panic!("{id}: reference outside a status")));
            }
        }
        assert!(!referenced_statuses.is_empty(), "{id}");
        assert!(
            referenced_statuses
                .iter()
                .all(|status| status.starts_with('2')),
            "{id}: {referenced_statuses:?}"
        );
        let openapi_statuses = method_lines[responses_at..]
            .iter()
            .filter_map(|line| {
                line.strip_prefix("        '")?
                    .strip_suffix("':")?
                    .parse()
                    .ok()
            })
            .collect::<Vec<u16>>();
        assert_eq!(openapi_statuses, statuses, "{id}");

        client_positions.push(client.find(&format!("export async function {id}(")));
        let function = client
            .split(&format!("export async function {id}("))
            .nth(1)
            .unwrap_or_else(|| panic!("the client must contain {id}"))
            .split("\n}\n")
            .next()
            .expect("a client function closes");
        for (openapi_text, client_text) in [
            (
                "- name: X-StoryOS-Anti-Forgery",
                "\"x-storyos-anti-forgery\"",
            ),
            ("- name: Idempotency-Key", "\"idempotency-key\""),
            ("text/event-stream", "text/event-stream"),
        ] {
            // A watch reads its media in a shared helper, and its client tests prove the header.
            if openapi_text == "text/event-stream"
                && matches!(
                    registered.kind,
                    crate::release1_operation_registry::OperationKind::Watch(_)
                )
            {
                continue;
            }
            assert_eq!(
                function.contains(client_text),
                method_lines.iter().any(|line| line.contains(openapi_text)),
                "{id}: {openapi_text}"
            );
        }
        let url = function
            .split_once("path: `")
            .map_or("", |(_, rest)| rest.split('`').next().unwrap_or(rest));
        assert!(
            !url.contains("antiForgery") && !function.contains("nonce"),
            "{id}: the Challenge proof stays out of the URL"
        );
        declaration_positions.push(declaration.find(&format!("export declare function {id}(")));
        let graph_entry = graph["operations"]
            .as_array()
            .expect("contract graph operations must be an array")
            .iter()
            .find(|entry| entry["operation_id"] == id);
        match registered.graph {
            crate::release1_operation_registry::ContractGraphEntry::Preconditions(
                preconditions,
            ) => {
                let graph_entry =
                    graph_entry.unwrap_or_else(|| panic!("contract graph must contain {id}"));
                assert_eq!(graph_entry["kind"], registered.kind.as_str(), "{id}");
                assert_eq!(
                    graph_entry["preconditions"],
                    serde_json::json!(preconditions),
                    "{id}"
                );
            }
        }
    }
    for positions in [client_positions, declaration_positions] {
        assert!(positions.iter().all(Option::is_some));
        assert!(
            positions.is_sorted(),
            "generated functions must follow the registry order"
        );
    }
    assert_outcome_documents(generated);
    assert_activity_frame_documents(generated);
    assert_writer_free_documents(generated);
    assert_project_assistance_documents(generated);
    assert_receipt_sequence_documents(generated);
}

/// The generated path of each schema id.
fn schema_paths() -> std::collections::BTreeMap<&'static str, &'static str> {
    let schemas = table_source().schemas;
    let paths = schemas
        .iter()
        .map(|schema| (schema.schema_id, schema.path))
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(paths.len(), schemas.len(), "each schema id has one path");
    paths
}

const SCHEMA_DIRECTORY: &str = "generated/json-schema/storyos-public-release-1";

fn generated_validator(generated: &GeneratedFiles, file: &str) -> jsonschema::Validator {
    let path = format!("{SCHEMA_DIRECTORY}/{file}");
    let schema: serde_json::Value =
        serde_json::from_slice(&generated[path.as_str()]).expect("generated schema must be JSON");
    jsonschema::options()
        .should_validate_formats(true)
        .build(&schema)
        .expect("generated schema must compile")
}

fn golden_wire(generated: &GeneratedFiles, operation_id: &str) -> serde_json::Value {
    let file = operation_id
        .chars()
        .flat_map(|character| {
            let dash = character.is_ascii_uppercase().then_some('-');
            dash.into_iter().chain([character.to_ascii_lowercase()])
        })
        .collect::<String>();
    let path = format!("generated/golden-wire/storyos-public-release-1/{file}.json");
    serde_json::from_slice(&generated[path.as_str()]).expect("golden-wire fixture must be JSON")
}

fn assert_each_present_field_is_required(
    validator: &jsonschema::Validator,
    valid: &serde_json::Value,
    object_pointer: &str,
) {
    let object = valid
        .pointer(object_pointer)
        .and_then(serde_json::Value::as_object)
        .expect("required-field target must be an object");
    for field_name in object.keys() {
        let mut invalid = valid.clone();
        invalid
            .pointer_mut(object_pointer)
            .and_then(serde_json::Value::as_object_mut)
            .expect("required-field target must be an object")
            .remove(field_name);
        assert!(
            !validator.is_valid(&invalid),
            "{field_name} must be required at {object_pointer}"
        );
    }
}

fn with_value(
    document: &serde_json::Value,
    pointer: &str,
    value: serde_json::Value,
) -> serde_json::Value {
    let mut changed = document.clone();
    *changed
        .pointer_mut(pointer)
        .expect("the changed field must exist") = value;
    changed
}

fn assert_outcome_documents(generated: &GeneratedFiles) {
    let response = generated_validator(generated, "apply-author-edit-outcome-response.schema.json");
    let committed = golden_wire(generated, "getApplyAuthorEditOutcome");
    assert!(response.is_valid(&committed));
    assert_each_present_field_is_required(&response, &committed, "");
    let admitted = serde_json::json!({
        "outcome_kind": "still_unknown",
        "observation": {
            "observation_kind": "admission_committed",
            "command_id": "018f0000-0000-7001-8000-000000000031",
            "author_command_admission_id": "018f0000-0000-7001-8000-000000000032",
            "reconciliation_required": true
        }
    });
    for outcome in [
        serde_json::json!({"outcome_kind": "rejected", "reason": "challenge_expired_unconsumed"}),
        serde_json::json!({
            "outcome_kind": "requires_reconfirmation",
            "command_id": "018f0000-0000-7001-8000-000000000031",
            "author_command_admission_id": "018f0000-0000-7001-8000-000000000032",
            "reconfirmation_reason": "direct_edit_intent_unrecoverable"
        }),
        serde_json::json!({
            "outcome_kind": "still_unknown",
            "observation": {
                "observation_kind": "challenge_issued",
                "expires_at": "2026-08-15T08:05:00.000Z"
            }
        }),
        admitted.clone(),
    ] {
        let document = with_value(&committed, "/outcome", outcome);
        assert!(response.is_valid(&document), "{document}");
        assert_each_present_field_is_required(&response, &document, "/outcome");
    }
    for outcome in [
        serde_json::json!({"outcome_kind": "rejected", "reason": "unknown_reason"}),
        with_value(
            &admitted,
            "/observation/reconciliation_required",
            serde_json::json!(false),
        ),
        with_value(
            &committed["outcome"],
            "/outcome_kind",
            serde_json::json!("settled"),
        ),
    ] {
        let document = with_value(&committed, "/outcome", outcome);
        assert!(!response.is_valid(&document), "{document}");
    }
}

fn assert_activity_frame_documents(generated: &GeneratedFiles) {
    let frame = generated_validator(generated, "activity-stream-response.schema.json");
    let valid = golden_wire(generated, "activityStream");
    assert!(frame.is_valid(&valid));
    assert_each_present_field_is_required(&frame, &valid, "");
    for invalid in [
        with_value(&valid, "/id", serde_json::json!("")),
        with_value(&valid, "/event", serde_json::json!("message")),
        with_value(&valid, "/data", serde_json::json!({})),
    ] {
        assert!(!frame.is_valid(&invalid), "{invalid}");
    }
}

fn assert_project_assistance_documents(generated: &GeneratedFiles) {
    let assistance = generated_validator(generated, "project-assistance-response.schema.json");
    let bound = golden_wire(generated, "getProjectAssistance");
    let unbound = with_value(&bound, "/assistance", serde_json::Value::Null);
    assert!(assistance.is_valid(&bound));
    assert!(assistance.is_valid(&unbound));
    assert_each_present_field_is_required(&assistance, &unbound, "");
    assert_each_present_field_is_required(&assistance, &bound, "/assistance");
    for invalid in [
        with_value(&bound, "/assistance/revision", serde_json::json!("01")),
        with_value(
            &bound,
            "/assistance/processing_destination_identity",
            serde_json::json!("not-a-uuid"),
        ),
    ] {
        assert!(!assistance.is_valid(&invalid), "{invalid}");
    }
}

/// Each response whose fixture has a Receipt with no Author Action accepts a null sequence and a
/// canonical sequence, and refuses a sequence that is not canonical.
fn assert_receipt_sequence_documents(generated: &GeneratedFiles) {
    let pointer = "/receipt/author_action_sequence";
    let mut checked = Vec::new();
    for (path, bytes) in generated {
        let Some(name) = path
            .strip_prefix("generated/golden-wire/storyos-public-release-1/")
            .and_then(|file| file.strip_suffix(".json"))
        else {
            continue;
        };
        let without_action: serde_json::Value =
            serde_json::from_slice(bytes).expect("golden-wire fixture must be JSON");
        if without_action.pointer(pointer) != Some(&serde_json::Value::Null) {
            continue;
        }
        let response = generated_validator(generated, &format!("{name}-response.schema.json"));
        let with_sequence =
            |sequence| with_value(&without_action, pointer, serde_json::json!(sequence));
        assert!(response.is_valid(&without_action), "{name}");
        assert!(response.is_valid(&with_sequence("1")), "{name}");
        assert!(!response.is_valid(&with_sequence("01")), "{name}");
        checked.push(name);
    }
    assert_eq!(
        checked,
        [
            "cancel-agent-run",
            "create-chapter",
            "create-project",
            "create-volume",
            "delete-chapter",
            "delete-memory-entry",
            "delete-volume",
            "pause-agent-run",
            "set-current-chapter",
            "steer-agent-run",
            "update-chapter",
            "update-memory-entry",
            // The sort order of the fixture paths puts this file before `update-project.json`.
            "update-project-assistance",
            "update-project-instruction",
            "update-project",
            "update-volume",
        ]
    );
}

/// No request or Editor Session read carries a writer state (ADR 0107).
fn assert_writer_free_documents(generated: &GeneratedFiles) {
    let request: serde_json::Value = serde_json::from_slice(
        &generated[format!("{SCHEMA_DIRECTORY}/apply-author-edit-request.schema.json").as_str()],
    )
    .expect("generated schema must be JSON");
    assert_eq!(request["additionalProperties"], false);
    assert!(request["properties"].get("writer_generation").is_none());
    for (operation_id, file) in [
        (
            "createEditorSession",
            "editor-session-create-response.schema.json",
        ),
        (
            "getEditorSession",
            "editor-session-get-response.schema.json",
        ),
    ] {
        let response = generated_validator(generated, file);
        let read = golden_wire(generated, operation_id);
        assert!(response.is_valid(&read), "{operation_id}");
        let mut with_writer = read.clone();
        with_writer["writer"] =
            serde_json::json!({"kind": "current_writer", "writer_generation": "1"});
        assert!(!response.is_valid(&with_writer), "{operation_id}");
    }
}

#[test]
fn the_generated_operations_constant_has_one_row_for_each_operation() {
    let generated = all_generated_files();
    let text = |path: &str| String::from_utf8(generated[path].clone()).expect("UTF-8 artifact");
    let expected = registered_operations()
        .map(|registered| {
            let operation = registered.operation;
            OperationRow {
                id: operation.operation_id.to_owned(),
                fields: vec![
                    ("method".to_owned(), operation.method.as_str().to_owned()),
                    ("routeTemplate".to_owned(), operation.path.to_owned()),
                    (
                        "requestSchema".to_owned(),
                        operation.request_schema.to_owned(),
                    ),
                ],
            }
        })
        .collect::<Vec<_>>();
    for (path, start, separator) in [
        (
            "generated/typescript/storyos-public-release-1/client.mjs",
            "export const RELEASE_1_OPERATIONS = Object.freeze({\n",
            ", ",
        ),
        (
            "generated/typescript/storyos-public-release-1/client.d.mts",
            "export declare const RELEASE_1_OPERATIONS: {\n",
            "; ",
        ),
    ] {
        let source = text(path);
        let block = &source[source.find(start).expect("the constant is present") + start.len()..];
        let rows = block[..block.find("\n}").expect("the constant ends")]
            .lines()
            .map(|line| operation_row(line, separator))
            .collect::<Vec<_>>();
        assert_eq!(rows, expected, "{path}");
    }
}

/// One row of the generated operations constant: the operation id and each field with its value.
#[derive(Debug, PartialEq)]
struct OperationRow {
    id: String,
    fields: Vec<(String, String)>,
}

fn operation_row(line: &str, separator: &str) -> OperationRow {
    let line = line.trim().trim_start_matches("readonly ");
    let (id, rest) = line.split_once(": ").expect("a row has an id");
    let start = rest.find("{ ").expect("a row has fields") + 2;
    let end = rest.rfind(" }").expect("the fields of a row end");
    let fields = rest[start..end]
        .split(separator)
        .map(|field| {
            let (name, value) = field.split_once(": ").expect("a field has a value");
            let value = serde_json::from_str::<String>(value).expect("a value is a JSON string");
            (name.trim_start_matches("readonly ").to_owned(), value)
        })
        .collect();
    OperationRow {
        id: id.to_owned(),
        fields,
    }
}
