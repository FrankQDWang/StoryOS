//! The shared test support of the replacement suggestion.

use serde_json::{Value, json};
use storyos_application::{
    ChooseReplacementPlaceInput, ChooseReplacementPlaceSettlement, ConversationSelection,
    ProjectCommandError, ProjectScope, RefuseReplacementInput, RefuseReplacementSettlement,
};
use storyos_contracts::CommandKind;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_read_chapter::{call_ids, project, read_head};
use crate::shared_tests::command_sequence_acceptance::advance_chapter_head;
use crate::shared_tests::command_sequence_agent_run::seed_run;
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, issued, run_without_foreign_keys, two_chapter_writer,
};
use crate::shared_tests::model_gateway::Admission;
use crate::statement_cache::Client;

pub(crate) const REFUSE_REPLACEMENT: Route = Route {
    kind: CommandKind::RefuseReplacement,
    method: storyos_contracts::REFUSE_REPLACEMENT_METHOD,
    path: storyos_contracts::REFUSE_REPLACEMENT_PATH,
    schema: storyos_contracts::REFUSE_REPLACEMENT_REQUEST_SCHEMA_ID,
};
pub(crate) const CHOOSE_REPLACEMENT_PLACE: Route = Route {
    kind: CommandKind::ChooseReplacementPlace,
    method: storyos_contracts::CHOOSE_REPLACEMENT_PLACE_METHOD,
    path: storyos_contracts::CHOOSE_REPLACEMENT_PLACE_PATH,
    schema: storyos_contracts::CHOOSE_REPLACEMENT_PLACE_REQUEST_SCHEMA_ID,
};

/// The second paragraph of the suggestion.
pub(crate) const BOAT: &str = "小舟说，小舟靠岸了。";

/// The script of one `propose_replacement` call with `pairs`.
pub(crate) fn script(pairs: &Value) -> String {
    let arguments = json!({"summary": "全书找到两种叫法。", "pairs": pairs, "note": null});
    format!("SCRIPT:propose_replacement {arguments}")
}

/// The pair 小舟 with doubt, and one match on each side: `block:number`.
pub(crate) fn doubt(change: &[(&str, u32)], keep: &[(&str, u32)], unsure: &[(&str, u32)]) -> Value {
    let places = |places: &[(&str, u32)], reason: Option<&str>| -> Vec<Value> {
        (places.iter())
            .map(|(block_id, number)| match reason {
                Some(reason) => json!({"block_id": block_id, "match": number, "reason": reason}),
                None => json!({"block_id": block_id, "match": number}),
            })
            .collect()
    };
    json!({"text": "小舟", "replacement": "小晚", "places": {
        "change": places(change, None),
        "keep": places(keep, Some("说的是船")),
        "unsure": places(unsure, Some("都说得通")),
    }})
}

/// A Project with one suggestion that waits: `林舟` with no doubt, and the two places of `小舟`, of
/// which the second one stays.
pub(crate) struct Suggested {
    pub(crate) scope: ProjectScope,
    pub(crate) session: String,
    pub(crate) chapter: String,
    pub(crate) block: String,
    pub(crate) run_id: String,
    pub(crate) conversation: ConversationSelection,
    pub(crate) tool_call_id: String,
}

/// The offset of the first command of a test after the ones of `suggestion`.
pub(crate) const NEXT_COMMAND: u16 = 3;

/// The suggestion of the Run `run` in the new Project `project`. Its commands start at `base`.
pub(crate) async fn suggestion(
    store: &PostgresProjectReader,
    admin: &Client,
    [lead, run]: [&str; 2],
    base: u16,
) -> Suggested {
    let blocks = ["林舟来了。", BOAT];
    let (scope, chapter, _, session) = project(store, admin, lead, base, &blocks).await;
    let block = read_head(admin, &chapter).await.block_ids[1].clone();
    let message = script(&json!([
        {"text": "林舟", "replacement": "林晚", "places": null},
        doubt(&[(&block, 1)], &[(&block, 2)], &[]),
    ]));
    let admission = Admission {
        message: &message,
        ..Default::default()
    };
    let run_id = admission.admit(store, &scope, &chapter, run).await;
    complete(store, admin, &scope, &run_id).await;
    let conversation_id: String = admin
        .query_one(
            "SELECT conversation_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let tool_call_id = call_ids(admin, &run_id, None).await[0].clone();
    Suggested {
        scope,
        session,
        chapter,
        block,
        run_id,
        conversation: ConversationSelection::Existing { conversation_id },
        tool_call_id,
    }
}

impl Suggested {
    pub(crate) fn refusal(&self) -> RefuseReplacementInput {
        RefuseReplacementInput {
            tool_call_id: self.tool_call_id.clone(),
        }
    }

    /// The choice of the place `place` of the second paragraph, which the page shows with `text`.
    pub(crate) fn choice(
        &self,
        text: &str,
        place: usize,
        change: bool,
    ) -> ChooseReplacementPlaceInput {
        ChooseReplacementPlaceInput {
            tool_call_id: self.tool_call_id.clone(),
            chapter_id: self.chapter.clone(),
            manuscript_block_id: self.block.clone(),
            text_digest: storyos_core::block_text_digest(text),
            place,
            change,
        }
    }
}

/// The same suggestion as rows of the store, with no Run that works: the fixture of a command has one
/// 16-block of suffixes.
pub(crate) async fn stored_suggestion(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> Suggested {
    let (scope, chapter, _, _, session) = two_chapter_writer(store, base).await;
    let head = read_head(admin, &chapter).await;
    let block = head.block_ids[0].clone();
    advance_chapter_head(
        admin,
        &head.revision_id,
        &[(block.clone(), BOAT.to_owned())],
    )
    .await;
    let [run_id, tool_call_id] = [(); 2].map(|()| uuid::Uuid::now_v7().to_string());
    seed_run(admin, &scope, &run_id, "completed").await;
    let digest = storyos_core::block_text_digest(BOAT);
    let record = json!({
        "tool_call_id": tool_call_id,
        "summary": "全书找到一种叫法。",
        "pairs": [{"text": "小舟", "replacement": "小晚", "doubt": true, "count": 1}],
        "judged": [{"block_id": block, "text_digest": digest, "results": [
            {"pair": 0, "start": 0, "side": "change"},
            {"pair": 0, "start": 12, "side": "keep", "reason": "说的是船"},
        ]}],
        "revision_ids": [read_head(admin, &chapter).await.revision_id],
    });
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    run_without_foreign_keys(
        admin,
        &format!(
            "WITH attempt AS (
               INSERT INTO storyos.model_attempts
                 (owner_user_id, project_id, run_id, model_attempt_id, destination_attempt_id,
                  outbound_disclosure_event_id, destination_context_manifest_id,
                  outbound_disclosure_manifest_id, wire_payload_projection_id, model_invocation_id,
                  dispatch_state, payload)
               SELECT '{owner}', '{project}', '{run_id}', gen_random_uuid(), gen_random_uuid(),
                      gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
                      gen_random_uuid(), 'settled',
                      jsonb_build_object('proposed_replacement', '{record}'::jsonb)
               RETURNING model_attempt_id)
             INSERT INTO storyos.tool_calls
               (owner_user_id, project_id, tool_call_id, run_id, decision_position, model_attempt_id,
                decision_id, call_id, call_position, caller_route, function_name, registration_id,
                tool_registration_revision, tool_spec_revision, arguments, argument_digest, state)
             SELECT '{owner}', '{project}', '{tool_call_id}', '{run_id}', 0, model_attempt_id,
                    gen_random_uuid(), 'call_1', 0, 'model', 'propose_replacement', 'host_tools',
                    gen_random_uuid(), 'v1', '{{}}', 'sha256:' || repeat('0', 64), 'settled'
               FROM attempt"
        ),
    )
    .await;
    Suggested {
        scope,
        session,
        chapter,
        block,
        run_id,
        conversation: ConversationSelection::New,
        tool_call_id,
    }
}

/// One applicable refusal in a new Project.
pub(crate) async fn refuse_replacement_call(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> CommandCall<RefuseReplacementInput> {
    let suggested = stored_suggestion(store, admin, base).await;
    let input = suggested.refusal();
    issued(
        store,
        &suggested.scope,
        base + 9,
        &REFUSE_REPLACEMENT,
        input,
    )
    .await
}

/// One applicable choice in a new Project.
pub(crate) async fn choose_replacement_place_call(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> CommandCall<ChooseReplacementPlaceInput> {
    let suggested = stored_suggestion(store, admin, base).await;
    let input = suggested.choice(BOAT, /*place*/ 0, /*change*/ false);
    issued(
        store,
        &suggested.scope,
        base + 9,
        &CHOOSE_REPLACEMENT_PLACE,
        input,
    )
    .await
}

pub(crate) async fn refuse_replacement(
    store: &PostgresProjectReader,
    call: &CommandCall<RefuseReplacementInput>,
) -> Result<RefuseReplacementSettlement, ProjectCommandError> {
    store.refuse_replacement(&call.envelope, &call.input).await
}

pub(crate) async fn choose_replacement_place(
    store: &PostgresProjectReader,
    call: &CommandCall<ChooseReplacementPlaceInput>,
) -> Result<ChooseReplacementPlaceSettlement, ProjectCommandError> {
    store
        .choose_replacement_place(&call.envelope, &call.input)
        .await
}
