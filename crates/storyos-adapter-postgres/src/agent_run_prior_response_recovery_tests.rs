use serde_json::{Value, json};

use crate::shared_tests::agent_run_compaction_summary::{BLANK_TEXT, streamed};
use crate::shared_tests::agent_run_retrieval::{complete_plan, plan_run};
use crate::shared_tests::agent_run_tool_exposure::sse;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;

/// #2176: at the last RunStep the stream commits a provisional call with part of its arguments and
/// no call identifier, and then it breaks. The original-result retrieval reads a response with that
/// call and a text. The finish rule of the recovery keeps the call out of the items for the Agent
/// Decision, but the response has the call: the complete response call replaces the stream call in
/// the record, and nothing moves to `unconfirmed_stream_items`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_retrieved_response_replaces_a_stream_call_that_the_finish_rule_keeps_out() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let arguments = "{\"query\":\"inn\"}";
    let call = |status: &str, arguments: &str| {
        json!({"id": "fc_stream", "type": "function_call", "status": status,
               "name": "web_search", "arguments": arguments})
    };
    let message = json!({"id": "msg_01", "type": "message", "role": "assistant",
        "status": "completed", "content": [{"type": "output_text", "text": "Mara waits."}]});
    let mut replies: Vec<String> = (0..23)
        .map(|step| sse(&streamed(&format!("resp_026_{step}"), BLANK_TEXT)))
        .collect();
    replies.push(sse(&[
        json!({"type": "response.created",
               "response": {"id": "resp_026", "status": "in_progress", "output": []}}),
        json!({"type": "response.output_item.added", "output_index": 0,
               "item": call("in_progress", "{\"query\":")}),
        json!({"type": "response.output_item.done", "output_index": 1, "item": message}),
    ]));
    let body = json!({"id": "resp_026", "status": "completed",
        "output": [call("completed", arguments), message],
        "usage": {"input_tokens": 40, "output_tokens": 12}})
    .to_string();
    replies.push(format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
         connection: close\r\n\r\n{body}",
        body.len()
    ));
    let count = replies.len();
    let (scope, _, run_id, served) = plan_run(&store, &admin, "026", replies).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    let last: Value = crate::shared_tests::json_row::json_of(
        &admin,
        "SELECT jsonb_build_array(run.status,
                  (SELECT jsonb_agg(attempt_role ORDER BY model_attempt_id)
                     FROM storyos.model_attempts WHERE run_id = run.run_id
                      AND decision_position = 23),
                  jsonb_path_query_array(attempt.payload,
                    '$.items[*] ? (@.item_id == \"fc_stream\")'),
                  jsonb_path_query_array(attempt.payload, '$.items[*].item_id'),
                  jsonb_path_query_array(attempt.payload, '$.unconfirmed_stream_items[*].item_id'))::text
           FROM storyos.model_attempts AS attempt
           JOIN storyos.agent_runs AS run ON run.run_id = attempt.run_id
          WHERE attempt.run_id = $1::text::uuid AND attempt.attempt_role = 'decision'
            AND attempt.decision_position = 23",
        &[&run_id],
    )
    .await;

    assert_eq!(
        (
            &last[0],
            &last[1],
            &last[2][0]["state"],
            &last[2][0]["arguments"],
            &last[3],
            &last[4]
        ),
        (
            &json!("completed"),
            &json!(["decision", "retrieval"]),
            &json!("complete"),
            &json!(arguments),
            &json!(["fc_stream", "msg_01"]),
            &json!([])
        )
    );
    assert_eq!(served.await.unwrap().len(), count);

    let last = store
        .agent_trace_steps(&scope, &run_id, Some(22))
        .await
        .unwrap()
        .unwrap();
    let [original, retrieval] = last.attempts.as_slice() else {
        panic!("expected the original and its Retrieve")
    };
    let read = async |id: &str| {
        store
            .agent_trace_item(&scope, &run_id, id, crate::AgentTraceItem::OutputText(1))
            .await
            .unwrap()
            .unwrap()
            .content
    };
    let both = async || {
        (
            read(&original.attempt_id).await,
            read(&retrieval.attempt_id).await,
        )
    };
    assert_eq!(
        both().await,
        (
            Some("Mara waits.".to_owned()),
            Some("Mara waits.".to_owned())
        )
    );
    // The same selected text is on both Attempts. Neither copy can bypass a restriction.
    for attempt in [original, retrieval] {
        admin.execute("UPDATE storyos.model_attempts SET payload = payload || '{\"covered_copy_restricted\":true}'
            WHERE model_attempt_id = $1::text::uuid", &[&attempt.attempt_id]).await.unwrap();
        assert_eq!(both().await, (None, None));
        admin
            .execute(
                "UPDATE storyos.model_attempts SET payload = payload - 'covered_copy_restricted'
            WHERE model_attempt_id = $1::text::uuid",
                &[&attempt.attempt_id],
            )
            .await
            .unwrap();
    }
    for (attempt, damage) in [
        (original, "payload - 'wire'"),
        (retrieval, "payload - 'wire'"),
        (
            retrieval,
            "jsonb_set(payload, '{original_model_attempt_id}', to_jsonb(gen_random_uuid()))",
        ),
        (retrieval, "payload #- '{items,1,text}'"),
        (retrieval, "'null'::jsonb"),
    ] {
        let old: String = admin
            .query_one(
                "SELECT payload::text FROM storyos.model_attempts
            WHERE model_attempt_id = $1::text::uuid",
                &[&attempt.attempt_id],
            )
            .await
            .unwrap()
            .get(0);
        admin
            .execute(
                &format!(
                    "UPDATE storyos.model_attempts SET payload = {damage}
            WHERE model_attempt_id = $1::text::uuid"
                ),
                &[&attempt.attempt_id],
            )
            .await
            .unwrap();
        assert_eq!(both().await, (None, None));
        admin
            .execute(
                "UPDATE storyos.model_attempts SET payload = $2::text::jsonb
            WHERE model_attempt_id = $1::text::uuid",
                &[&attempt.attempt_id, &old],
            )
            .await
            .unwrap();
    }
    admin
        .execute(
            "DELETE FROM storyos.model_attempts WHERE model_attempt_id = $1::text::uuid",
            &[&retrieval.attempt_id],
        )
        .await
        .unwrap();
    assert!(read(&original.attempt_id).await.is_none());
}
