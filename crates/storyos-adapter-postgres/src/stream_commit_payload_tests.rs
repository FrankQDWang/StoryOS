use crate::statement_cache::Client;
use storyos_application::{
    DispatchClaim, ModelDispatchStore, ReferenceRetrieval, ReportedBinding, ResponseReference,
};
use storyos_core::{
    AGENT_PLAN_REGISTRATION, DeploymentDestination, NativeStreamItem, RetrievalBounds,
    StreamItemRole, StreamItemState,
};

use crate::listener_connection::RUN_CHANNEL;
use crate::model_attempt_items::encode_items;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{claim_run, queued_run};
use crate::shared_tests::stream_commit_contention::dispatched;
use crate::shared_tests::wake_probe::WakeProbe;

fn item(item_id: &str, text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Provisional,
        text: Some(text.to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    }
}

/// Each append is a separate transaction. Its UPDATE gives the row a new xmin even
/// when the payload has the same value. Count the Run Wake Notification separately.
async fn stored_payload(admin: &Client, dispatch: &DispatchClaim) -> (String, serde_json::Value) {
    let row = admin
        .query_one(
            "SELECT xmin::text, payload::text FROM storyos.model_attempts
          WHERE model_attempt_id = $1::text::uuid",
            &[&dispatch.model_attempt_id],
        )
        .await
        .unwrap();
    (row.get(0), serde_json::from_str(row.get(1)).unwrap())
}

/// Only a quiet batch with no pending reference and a stored item array leaves the row and
/// the Run Watch alone. Progress and repair preserve the rest of the Attempt payload.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stream_commit_keeps_the_attempt_payload_outside_its_items_and_reference() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) =
        queued_run(&store, "9a0", DeploymentDestination::HostFakeToolLoop).await;
    let claim = claim_run(&admin, scope, run_id).await;
    let dispatch = dispatched(&store, &claim).await;
    let reference = ResponseReference {
        reference_id: "resp_9a0".to_owned(),
        retrieval: ReferenceRetrieval::Supported {
            bounds: RetrievalBounds::DeclaredReadOnly,
        },
        reported_binding: ReportedBinding {
            owner_user_id: None,
            conversation_id: None,
            destination_identity: None,
            mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
        },
    };
    let (mut version, mut expected) = stored_payload(&admin, &dispatch).await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;
    let initial = [item("1", "Guard"), item("2", "Rail")];
    let merged = [item("1", "Guard rail"), item("2", "Rail")];
    let long = [item("1", &"Rain".repeat(32_768)), item("2", "Rail")];
    let mut observed = Vec::new();
    for (events, reference, items) in [
        (&[][..], None, &[][..]),
        (&initial, None, &initial),
        (&merged[..1], None, &merged),
        (&[], None, &merged),
        (&[], Some(&reference), &merged),
        (&long[..1], None, &long),
        (&[], None, &long),
    ] {
        let appended = store
            .append_model_stream_events(&claim, &dispatch, events, reference)
            .await;

        assert_eq!(appended.unwrap(), None);
        expected["items"] = encode_items(items);
        if let Some(reference) = reference {
            expected["retained_reference"] =
                crate::agent_run_recovery::encode_retained_reference(reference);
            expected["response_reference"] = reference.reference_id.clone().into();
        }
        let (after, stored) = stored_payload(&admin, &dispatch).await;
        // The second message ends the first paragraph. Each later commit keeps that one time.
        if events.len() == 2 {
            let first = &stored["first_paragraph_at"];
            assert!(first["message"].is_string() && first.get("change").is_none());
            expected["first_paragraph_at"] = first.clone();
        }
        assert_eq!(stored, expected);
        observed.push((version != after, probe.arrived().await));
        version = after;
    }
    let quiet = || (false, Vec::<String>::new());
    let progress = || (true, vec![RUN_CHANNEL.to_owned()]);
    assert_eq!(
        observed,
        [
            quiet(),
            progress(),
            progress(),
            quiet(),
            progress(),
            progress(),
            quiet()
        ]
    );

    for damage in [
        "payload - 'items'",
        "jsonb_set(payload, '{items}', 'null')",
        "jsonb_set(payload, '{items}', '{\"item_id\": \"1\"}')",
    ] {
        for events in [vec![], vec![item("3", "Post")]] {
            admin
                .execute(
                    &format!(
                        "UPDATE storyos.model_attempts SET payload = {damage}
                          WHERE model_attempt_id = $1::text::uuid"
                    ),
                    &[&dispatch.model_attempt_id],
                )
                .await
                .unwrap();
            let _damage = probe.arrived().await;
            let appended = store
                .append_model_stream_events(&claim, &dispatch, &events, /*reference*/ None)
                .await;
            assert_eq!(appended.unwrap(), None);
            expected["items"] = encode_items(&events);
            assert_eq!(stored_payload(&admin, &dispatch).await.1, expected);
            assert_eq!(probe.arrived().await, [RUN_CHANNEL]);
        }
    }
}
