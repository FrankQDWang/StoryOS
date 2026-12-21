//! The Tool Contract Drift check of a fresh Tool Discovery Record against a pinned Tool
//! Registration revision (ADR 0141). The Worker runs it before each dispatch (S5-03); Project
//! enablement reads the pinned active Registration and runs no discovery.

use serde_json::{Map, Value, json};
use storyos_core::{
    ContractCheck, ContractDifference, InputSchemaChange, ServerArguments, ToolRegistration,
};

use crate::ToolDiscoveryRecord;
use crate::record::digest;

type Difference = fn(String, String) -> ContractDifference;

impl ToolDiscoveryRecord {
    /// Compares this record with a pinned revision. A tool that the Registration does not list
    /// stays uncallable and is not a difference. A record of another protocol revision has no
    /// tool list, so only its identity differences are named. A changed input schema is drift
    /// only when its input contract changed; each other change of it is an
    /// `InputSchemaChange`, also beside a drift of another tool.
    pub fn check(&self, registration: &ToolRegistration) -> ContractCheck {
        let mut differences = Vec::new();
        let mut changes = Vec::new();
        let identities: [(&str, &str, Difference); 3] = [
            (
                registration.server_url,
                &self.server_url,
                |pinned, observed| ContractDifference::ServerUrl { pinned, observed },
            ),
            (
                registration.server_name,
                &self.server_name,
                |pinned, observed| ContractDifference::ServerName { pinned, observed },
            ),
            (
                registration.protocol_revision,
                &self.protocol_revision,
                |pinned, observed| ContractDifference::ProtocolRevision { pinned, observed },
            ),
        ];
        for (pinned, observed, difference) in identities {
            if pinned != observed {
                differences.push(difference(pinned.to_owned(), observed.to_owned()));
            }
        }
        let mut provenance_changed = registration.server_version != self.server_version;
        let compared = if registration.protocol_revision == self.protocol_revision {
            registration.tools
        } else {
            &[]
        };
        for pinned in compared {
            let tool = pinned.name.to_owned();
            let Some(observed) = self.tools.iter().find(|known| known.name == pinned.name) else {
                differences.push(ContractDifference::ToolRemoved { tool });
                continue;
            };
            if observed.input_schema_digest != pinned.input_schema_digest {
                let contract = input_contract_digest(&observed.input_schema, &pinned.arguments);
                if contract == pinned.input_contract_digest {
                    changes.push(InputSchemaChange {
                        tool: pinned.name,
                        observed: observed.input_schema_digest.clone(),
                    });
                } else {
                    differences.push(ContractDifference::InputSchema {
                        tool: tool.clone(),
                        pinned: pinned.input_contract_digest.to_owned(),
                        observed: contract,
                    });
                }
            }
            let output = observed.output_schema.as_ref().map(digest);
            if output.as_deref() != pinned.output_schema_digest {
                differences.push(ContractDifference::OutputSchema {
                    tool,
                    pinned: pinned.output_schema_digest.map(str::to_owned),
                    observed: output,
                });
            }
            let provenance = json!({
                "annotations": observed.annotations,
                "description": observed.description,
            });
            provenance_changed |= digest(&provenance) != pinned.provenance_digest;
        }
        if !differences.is_empty() {
            ContractCheck::Drift {
                differences,
                changes,
            }
        } else if !changes.is_empty() {
            ContractCheck::InputSchemaChange(changes)
        } else if provenance_changed {
            ContractCheck::ProvenanceChange
        } else {
            ContractCheck::Unchanged
        }
    }
}

/// The top-level keywords that `input_contract_digest` reads in another form, or that cannot make a
/// request of StoryOS fail: StoryOS sends only the properties of the schema.
const NOT_CONSTRAINING: [&str; 6] = [
    "properties",
    "required",
    "description",
    "title",
    "$schema",
    "additionalProperties",
];

/// The digest of the part of an input schema that a request of StoryOS depends on: the schema of
/// each argument that the Registration can send, without its descriptions (`null` when the
/// schema has no such property), each required property that a request does not always send,
/// and each other top-level keyword without its descriptions, because it can constrain a request
/// in a form that this function does not read. A request still fits each other change of the
/// schema.
pub(crate) fn input_contract_digest(schema: &Value, arguments: &ServerArguments) -> String {
    let properties: Map<String, Value> = arguments
        .sent()
        .into_iter()
        .map(|name| {
            let property = schema.get("properties").and_then(|named| named.get(name));
            (
                name.to_owned(),
                property.map_or(Value::Null, without_descriptions),
            )
        })
        .collect();
    let always_sent = arguments.always_sent();
    let unsent_required: Vec<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|name| !always_sent.contains(name))
        .collect();
    let keywords: Map<String, Value> = schema
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(keyword, _)| !NOT_CONSTRAINING.contains(&keyword.as_str()))
        .map(|(keyword, value)| (keyword.clone(), value.clone()))
        .collect();
    digest(&json!({
        "keywords": without_descriptions(&Value::Object(keywords)),
        "properties": properties,
        "unsent_required": unsent_required,
    }))
}

/// A schema without its `description` keywords. The keys of a property map are names, and an
/// `enum`, `const`, `default`, or `examples` value is data, so the function keeps them.
fn without_descriptions(schema: &Value) -> Value {
    match schema {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .filter(|(key, value)| !(key.as_str() == "description" && value.is_string()))
                .map(|(key, value)| {
                    let value = match (key.as_str(), value) {
                        (
                            "properties" | "patternProperties" | "definitions" | "$defs",
                            Value::Object(named),
                        ) => Value::Object(
                            named
                                .iter()
                                .map(|(name, child)| (name.clone(), without_descriptions(child)))
                                .collect(),
                        ),
                        ("enum" | "const" | "default" | "examples", data) => data.clone(),
                        (_, child) => without_descriptions(child),
                    };
                    (key.clone(), value)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(without_descriptions).collect()),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => schema.clone(),
    }
}

#[cfg(test)]
#[path = "contract_check_tests.rs"]
mod tests;
