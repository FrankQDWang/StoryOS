struct MaxUtf8Bytes(usize);

impl<'instance> jsonschema::Keyword<'instance> for MaxUtf8Bytes {
    fn validate(
        &self,
        instance: &'instance serde_json::Value,
    ) -> Result<(), jsonschema::ValidationError<'instance>> {
        if self.is_valid(instance) {
            Ok(())
        } else {
            Err(jsonschema::ValidationError::custom(
                "string exceeds the UTF-8 byte limit",
            ))
        }
    }

    fn is_valid(&self, instance: &'instance serde_json::Value) -> bool {
        instance.as_str().is_some_and(|value| value.len() <= self.0)
    }
}

fn max_utf8_bytes_validator<'schema>(
    _parent: &'schema serde_json::Map<String, serde_json::Value>,
    value: &'schema serde_json::Value,
    _path: jsonschema::paths::Location,
) -> Result<
    Box<dyn for<'instance> jsonschema::Keyword<'instance>>,
    jsonschema::ValidationError<'schema>,
> {
    let limit = value
        .as_u64()
        .and_then(|limit| usize::try_from(limit).ok())
        .ok_or_else(|| jsonschema::ValidationError::custom("UTF-8 byte limit must be a usize"))?;
    Ok(Box::new(MaxUtf8Bytes(limit)))
}

fn assert_each_present_field_is_required(
    validator: &jsonschema::Validator,
    valid: &serde_json::Value,
    object_pointer: &str,
) {
    let field_names = valid
        .pointer(object_pointer)
        .expect("required-field object must exist")
        .as_object()
        .expect("required-field target must be an object")
        .keys()
        .cloned()
        .collect::<Vec<_>>();

    for field_name in field_names {
        let mut invalid = valid.clone();
        invalid
            .pointer_mut(object_pointer)
            .expect("required-field object must exist")
            .as_object_mut()
            .expect("required-field target must be an object")
            .remove(&field_name);
        assert!(
            !validator.is_valid(&invalid),
            "{field_name} must be required at {object_pointer}"
        );
    }
}

#[test]
fn create_project_schemas_reject_malformed_wire_values() {
    let generated = super::tests::all_generated_files();
    let request_schema: serde_json::Value = serde_json::from_slice(
        &generated["generated/json-schema/storyos-public-release-1/create-project-request.schema.json"],
    )
    .expect("the Create Project request schema must be JSON");
    let request_validator = jsonschema::options()
        .should_validate_formats(true)
        .with_keyword("x-storyos-max-utf8-bytes", max_utf8_bytes_validator)
        .build(&request_schema)
        .expect("the Create Project request schema must compile");
    let valid = serde_json::json!({
        "command_schema": crate::release1_create_project::CREATE_PROJECT_REQUEST_SCHEMA_ID,
        "prospective_project_id": "018f0000-0000-7001-8000-000000000201",
        "create_project_input": {
            "title": format!("{}a", "界".repeat(341)),
            "client_contract_revision": "storyos.web-client.release-1.v3",
            "security_policy_revision": "storyos.web-security-policy.release-1.v1",
            "correlation_id": "018f0000-0000-7001-8000-000000000202"
        }
    });
    assert!(request_validator.is_valid(&valid));
    assert_each_present_field_is_required(&request_validator, &valid, "");
    assert_each_present_field_is_required(&request_validator, &valid, "/create_project_input");
    for (object, field, value) in [
        (
            "",
            "command_schema",
            serde_json::json!("storyos.command.update-project.request.v1"),
        ),
        (
            "",
            "prospective_project_id",
            serde_json::json!("not-a-uuid"),
        ),
        ("", "unexpected", serde_json::json!(true)),
        ("/create_project_input", "title", serde_json::json!("")),
        (
            "/create_project_input",
            "title",
            serde_json::json!(format!("{}aa", "界".repeat(341))),
        ),
        (
            "/create_project_input",
            "correlation_id",
            serde_json::json!("not-a-uuid"),
        ),
        (
            "/create_project_input",
            "unexpected",
            serde_json::json!(true),
        ),
    ] {
        let mut invalid = valid.clone();
        invalid.pointer_mut(object).expect("the object exists")[field] = value;
        assert!(!request_validator.is_valid(&invalid), "{object}/{field}");
    }
}
