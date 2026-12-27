//! The form of the IDs that the page gives to a new Volume and to a new Chapter (#2676).

use serde_json::{Value, json};

use super::*;
use crate::create_volume::volume_input;

const VOLUME: &str = "018f0000-0000-7001-8000-000000000001";
const V7: &str = "018f0000-0000-7001-8000-00000000000a";
const OTHER_V7: &str = "018f0000-0000-7001-8000-00000000000b";
const V4: &str = "018f0000-0000-4001-8000-00000000000a";

/// What the Server takes from a request with `field`: the IDs, or the status of its refusal. A JSON
/// form that the contract does not permit gives no value.
fn taken(name: &str, field: Option<Value>) -> Option<Result<Vec<String>, StatusCode>> {
    let mut input = json!({
        "title": "Title",
        "expected_tree_revision": "1",
        "client_contract_revision": "client",
        "security_policy_revision": "policy",
        "correlation_id": VOLUME,
    });
    if let Some(field) = field {
        input[name] = field;
    }
    let taken = if name == "volume_id" {
        let body = json!({ "command_schema": "schema", "create_volume_input": input });
        volume_input(&serde_json::from_value(body).ok()?)
            .map(|input| input.volume_id.into_iter().collect())
    } else {
        let body = json!({ "command_schema": "schema", "create_chapter_input": input });
        chapter_input(VOLUME, &serde_json::from_value(body).ok()?).map(|input| {
            let ids = input
                .identity
                .map(|new| vec![new.chapter_id, new.first_block_id]);
            ids.unwrap_or_default()
        })
    };
    Some(taken.map_err(|problem| problem.0))
}

#[test]
fn an_id_of_the_page_is_a_uuid_v7_in_its_canonical_text() {
    let refused = || Some(Err(StatusCode::BAD_REQUEST));
    let upper = V7.to_uppercase();

    assert_eq!(taken("volume_id", None), Some(Ok(vec![])));
    assert_eq!(
        taken("volume_id", Some(json!(V7))),
        Some(Ok(vec![V7.to_owned()]))
    );
    assert_eq!(taken("volume_id", Some(Value::Null)), None);
    for wrong in [V4, upper.as_str(), "not an id", ""] {
        assert_eq!(taken("volume_id", Some(json!(wrong))), refused(), "{wrong}");
    }

    let ids = |chapter: &str, block: &str| {
        Some(json!({ "chapter_id": chapter, "first_block_id": block }))
    };
    assert_eq!(taken("identity", None), Some(Ok(vec![])));
    assert_eq!(
        taken("identity", ids(V7, OTHER_V7)),
        Some(Ok(vec![V7.to_owned(), OTHER_V7.to_owned()]))
    );
    assert_eq!(taken("identity", Some(Value::Null)), None);
    assert_eq!(taken("identity", Some(json!({ "chapter_id": V7 }))), None);
    for wrong in [V4, upper.as_str(), "not an id", ""] {
        assert_eq!(
            taken("identity", ids(wrong, OTHER_V7)),
            refused(),
            "{wrong}"
        );
        assert_eq!(taken("identity", ids(V7, wrong)), refused(), "{wrong}");
    }
}
