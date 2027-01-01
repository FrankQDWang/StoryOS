//! The `chapter_list` item of each RunStep of a Run, at each request of the Run (ADR 0095,
//! ADR 0085).

use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_application::{ConversationSelection, CreateChapterInput, ProjectScope};
use storyos_core::{
    ACTIVE_COMPACTION_POSITIONS_PREFIX, ACTIVE_COMPACTION_REQUEST_PREFIX, CreateChapterPlacement,
    TransitionOutcome, hex_sha256,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, queued, settle, steering,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{admitted, head, rename, replace_text, select};
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, create_chapter, update_chapter,
};
use crate::shared_tests::command_sequence_support::issued;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_entries::archived_rows;
use crate::shared_tests::model_gateway::{ReplacedInputLabel, assisted_chapter, sent_context};
use crate::shared_tests::set_current_chapter_authority::open_session_request;

/// The list of the fixture Project: one Volume with its Chapter, the Current Chapter of the Run.
const FIXTURE_LIST: &str = "{\"volume\":\"Volume A\"}\n[1,0,\"第1章 Chapter A\",\"current\"]";

/// The author message of a Run with two RunSteps. The Host refuses the `look_up_notes` call of
/// the first response, so its `finish` call does not count, and the second response ends the Run.
const TWO_RUN_STEPS: &str = "Help. SCRIPT:refuse look_up_notes {}";

/// Admits one queued Run with two RunSteps on a new Chapter of a new Project, as `queued` does.
async fn queued_two_run_steps(
    store: &PostgresProjectReader,
    prefix: &str,
) -> (ProjectScope, String, String) {
    let (scope, chapter_id) = assisted_chapter(store, prefix).await;
    let new = ConversationSelection::New;
    let run_id = admitted(store, &scope, &chapter_id, prefix, TWO_RUN_STEPS, new).await;
    (scope, chapter_id, run_id)
}

/// For each Model Attempt of the Run in the order of its creation: its role, its RunStep, the
/// text of each `chapter_list` item that the fake destination received, and the replaced input
/// label.
async fn sent(admin: &Client, run_id: &str) -> Value {
    sent_context(
        admin,
        run_id,
        &["chapter_list"],
        ReplacedInputLabel::Include,
    )
    .await
}

/// For each decision Context Assembly of the Run in RunStep order: its RunStep and its selected
/// `chapter_list` items.
async fn recorded(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(decision_position,
                      (SELECT jsonb_agg(jsonb_build_array(item->>'projection_mode',
                                                          item->>'source_version',
                                                          item->>'content'))
                         FROM jsonb_array_elements(payload->'selected') AS item
                        WHERE item->>'source_class' = 'chapter_list'))
                      ORDER BY decision_position)::text
               FROM storyos.context_assembly_manifests
              WHERE run_id = $1::text::uuid AND manifest_role = 'decision'",
        &[&run_id],
    )
    .await
}

/// The recorded `chapter_list` item with `text`.
fn item(text: &str) -> Value {
    json!([
        "exact_required",
        format!("sha256:{}", hex_sha256(text.as_bytes())),
        text
    ])
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_run_step_records_the_list_and_an_unchanged_incremental_request_sends_none() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued_two_run_steps(&store, "0e1").await;
    complete(&store, &admin, &scope, &run_id).await;

    // The request of RunStep 1 continues with an unchanged input, so it sends no list, but its
    // Context Assembly records the same item.
    assert_eq!(
        (recorded(&admin, &run_id).await, sent(&admin, &run_id).await),
        (
            json!([[0, [item(FIXTURE_LIST)]], [1, [item(FIXTURE_LIST)]]]),
            json!([
                ["decision", 0, [FIXTURE_LIST], null],
                ["decision", 1, [], null]
            ]),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_full_input_a_compaction_and_a_replaced_input_send_the_list_and_a_summary_sends_none() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The destination lost the reference of the last response of the second Run, so the third
    // Run sends its full input again.
    let (scope, chapter_id, first) = queued(&store, "0e2").await;
    complete(&store, &admin, &scope, &first).await;
    let message = "Help with this passage. SCRIPT:reference-expires";
    let expiring = admitted(
        &store,
        &scope,
        &chapter_id,
        "0e3",
        message,
        conversation_of("0e2"),
    );
    let expiring = expiring.await;
    complete(&store, &admin, &scope, &expiring).await;
    let expired = admitted(
        &store,
        &scope,
        &chapter_id,
        "0e4",
        "Help.",
        conversation_of("0e2"),
    );
    let expired = expired.await;
    complete(&store, &admin, &scope, &expired).await;
    let compacting = format!(
        "{ACTIVE_COMPACTION_REQUEST_PREFIX} {ACTIVE_COMPACTION_POSITIONS_PREFIX} 1. Help again. \
         SCRIPT:refuse look_up_notes {{}}"
    );
    let (scope, chapter_id, first) = queued(&store, "0e5").await;
    complete(&store, &admin, &scope, &first).await;
    let new = ConversationSelection::New;
    let compacted = admitted(&store, &scope, &chapter_id, "0e6", &compacting, new).await;
    complete(&store, &admin, &scope, &compacted).await;
    let (scope, _, steered) = queued(&store, "0e7").await;
    let input = steering(&store, &scope, 0x0f00, &steered, "Keep the voice.", None).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Steer(vec![input]),
    );
    settle(&store, &admin, &scope, &steered, &author)
        .await
        .unwrap();

    assert_eq!(
        (
            sent(&admin, &expired).await,
            sent(&admin, &compacted).await,
            sent(&admin, &steered).await,
        ),
        (
            json!([
                ["rejected_create", 0, [FIXTURE_LIST], null],
                ["decision", 0, [FIXTURE_LIST], null],
            ]),
            json!([
                ["decision", 0, [FIXTURE_LIST], null],
                ["compaction", 1, [], null],
                ["decision", 1, [FIXTURE_LIST], null],
            ]),
            // The steering input replaces the input of RunStep 1.
            json!([
                ["decision", 0, [FIXTURE_LIST], null],
                ["decision", 1, [FIXTURE_LIST], true],
            ]),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_rename_and_a_new_chapter_between_two_run_steps_send_the_new_list_as_a_replaced_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, renamed) = queued_two_run_steps(&store, "0e8").await;
    let call = rename(&store, &scope, 0x0f10, &chapter_id, "Harbor").await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::UpdateChapter(Box::new(call)),
    );
    settle(&store, &admin, &scope, &renamed, &author)
        .await
        .unwrap();
    let (scope, chapter_id, extended) = queued_two_run_steps(&store, "0e9").await;
    let volume_id: String = admin
        .query_one(
            "SELECT parent_volume_id::text FROM storyos.manuscript_objects
              WHERE manuscript_object_id = $1::text::uuid",
            &[&chapter_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let input = CreateChapterInput {
        identity: None,
        volume_id,
        title: "Fog".to_owned(),
        placement: CreateChapterPlacement::Append,
        expected_tree_revision: 3,
    };
    let call = issued(&store, &scope, 0x0f11, &CREATE_CHAPTER, input).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::CreateChapter(Box::new(call)),
    );
    settle(&store, &admin, &scope, &extended, &author)
        .await
        .unwrap();

    // The next RunStep assembles the list from the manuscript at that time. Its input digest is
    // different, so its request sends the current input again with the replaced input label.
    let with_new = format!("{FIXTURE_LIST}\n[2,0,\"第2章 Fog\"]");
    assert_eq!(
        (sent(&admin, &renamed).await, sent(&admin, &extended).await),
        (
            json!([
                ["decision", 0, [FIXTURE_LIST], null],
                [
                    "decision",
                    1,
                    ["{\"volume\":\"Volume A\"}\n[1,0,\"第1章 Harbor\",\"current\"]"],
                    true
                ]
            ]),
            json!([
                ["decision", 0, [FIXTURE_LIST], null],
                ["decision", 1, [with_new], true]
            ]),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_edit_of_another_chapter_that_keeps_its_length_sends_no_replaced_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, current, first) = queued(&store, "0ee").await;
    complete(&store, &admin, &scope, &first).await;
    let volume_id: String = admin
        .query_one(
            "SELECT parent_volume_id::text FROM storyos.manuscript_objects
              WHERE manuscript_object_id = $1::text::uuid",
            &[&current],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let input = CreateChapterInput {
        identity: None,
        volume_id,
        title: "Fog".to_owned(),
        placement: CreateChapterPlacement::Before {
            chapter_id: current.clone(),
        },
        expected_tree_revision: 3,
    };
    let call = issued(&store, &scope, 0x0f13, &CREATE_CHAPTER, input).await;
    let edited = match create_chapter(&store, &call).await.unwrap().outcome {
        TransitionOutcome::Applied(applied) => applied.effect.chapter_id,
        other => panic!("{other:?}"),
    };
    let request = open_session_request(&store, &scope, "0f20").await;
    store.create_editor_session(&request).await.unwrap();
    let writer = &request.editor_session_id;
    let call = select(&store, &admin, &scope, (writer, 0x0f14), &edited, &current).await;
    store
        .set_current_chapter(&call.envelope, &call.input)
        .await
        .unwrap();
    let rain = (writer.as_ref(), 1, "0f21");
    let rain = replace_text(&store, &admin, &scope, rain, &edited, (0, "Rain.")).await;
    store.apply_author_edit(&rain).await.unwrap();
    let call = select(&store, &admin, &scope, (writer, 0x0f15), &current, &edited).await;
    store
        .set_current_chapter(&call.envelope, &call.input)
        .await
        .unwrap();
    let before = head(&admin, &edited).await.0;
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &current, "0ef", TWO_RUN_STEPS, new).await;
    // While the first request is out, the author opens the other Chapter and edits it.
    let call = select(&store, &admin, &scope, (writer, 0x0f16), &edited, &current).await;
    let snow = (writer.as_ref(), 2, "0f22");
    let snow = replace_text(&store, &admin, &scope, snow, &edited, (5, "Snow.")).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Sequence(vec![
            AuthorAction::SetCurrentChapter(Box::new(call)),
            AuthorAction::Edit(Box::new(snow)),
        ]),
    );
    settle(&store, &admin, &scope, &run_id, &author)
        .await
        .unwrap();

    // The head of the other Chapter moves, and its length stays. The list text stays, so the
    // request of RunStep 1 continues with an unchanged input and sends no list (ADR 0085).
    let list =
        "{\"volume\":\"Volume A\"}\n[1,5,\"第1章 Fog\"]\n[2,0,\"第2章 Chapter A\",\"current\"]";
    assert_ne!(head(&admin, &edited).await.0, before);
    assert_eq!(
        (recorded(&admin, &run_id).await, sent(&admin, &run_id).await),
        (
            json!([[0, [item(list)]], [1, [item(list)]]]),
            json!([["decision", 0, [list], null], ["decision", 1, [], null]]),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_list_of_a_run_has_only_the_chapters_of_its_own_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (first_scope, _, first) = queued(&store, "0ea").await;
    complete(&store, &admin, &first_scope, &first).await;
    // The admission assembles the first RunStep, so the Chapter of the second Project gets its
    // own title before the Run of the second Project.
    let (second_scope, chapter_id, earlier) = queued(&store, "0eb").await;
    complete(&store, &admin, &second_scope, &earlier).await;
    let call = rename(&store, &second_scope, 0x0f12, &chapter_id, "Fog").await;
    update_chapter(&store, &call).await.unwrap();
    let new = ConversationSelection::New;
    let second = admitted(&store, &second_scope, &chapter_id, "0ed", "Help.", new).await;
    complete(&store, &admin, &second_scope, &second).await;

    assert_eq!(
        (
            recorded(&admin, &first).await[0][1].clone(),
            recorded(&admin, &second).await[0][1].clone(),
        ),
        (
            json!([item(FIXTURE_LIST)]),
            json!([item(
                "{\"volume\":\"Volume A\"}\n[1,0,\"第1章 Fog\",\"current\"]"
            )]),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_archive_of_a_project_whose_run_has_the_list_builds_and_packs_its_records() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued(&store, "0ec").await;
    complete(&store, &admin, &scope, &run_id).await;
    let [packed] = archived_rows(&store, &scope, "0e", ["context_assembly_manifests"]).await;
    let lists: Vec<Value> = packed
        .iter()
        .filter(|row| row["run_id"] == json!(run_id) && row["manifest_role"] == "decision")
        .flat_map(|row| row["payload"]["selected"].as_array().unwrap().clone())
        .filter(|item| item["source_class"] == "chapter_list")
        .map(|item| item["content"].clone())
        .collect();

    assert_eq!(lists, [FIXTURE_LIST]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_on_a_legacy_chapter_records_its_upgraded_block_and_length() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, "2cd").await;
    // The head of the Chapter moves to a Revision with a legacy payload: a plain text with no
    // Blocks. The Run start writes its Block.
    let revision = uuid::Uuid::now_v7();
    let source = format!(
        "FROM storyos.authoritative_revisions AS revision
           JOIN storyos.authoritative_heads AS head
             ON head.current_revision_id = revision.revision_id
          WHERE head.manuscript_object_id = '{chapter_id}'::uuid"
    );
    admin
        .batch_execute(&format!(
            "INSERT INTO storyos.authoritative_payloads
             SELECT revision.owner_user_id, revision.project_id, '{revision}'::uuid,
                    convert_to('Hello', 'UTF8') {source};
             INSERT INTO storyos.authoritative_revisions
             SELECT revision.owner_user_id, revision.project_id, revision.manuscript_object_id,
                    '{revision}'::uuid, '{revision}'::uuid {source};
             UPDATE storyos.authoritative_heads SET current_revision_id = '{revision}'::uuid
              WHERE manuscript_object_id = '{chapter_id}'::uuid"
        ))
        .await
        .unwrap();
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_id, "2ce", "Help.", new).await;
    complete(&store, &admin, &scope, &run_id).await;

    // The Block that the upgrade wrote is the one target of the first RunStep.
    let targets = json_of(
        &admin,
        "SELECT jsonb_build_array(
                  manifest.payload #> '{operation_requirement,proposal_target_block_ids}',
                  jsonb_agg(member.manuscript_block_id::text))::text
           FROM storyos.context_assembly_manifests AS manifest
           JOIN storyos.manuscript_revision_members AS member
             ON member.revision_id = $2::text::uuid
          WHERE manifest.run_id = $1::text::uuid AND manifest.manifest_role = 'decision'
            AND manifest.decision_position = 0
          GROUP BY manifest.payload",
        &[&run_id, &revision.to_string()],
    )
    .await;

    assert_eq!(
        (recorded(&admin, &run_id).await[0][1].clone(), &targets[0]),
        (
            json!([item(
                "{\"volume\":\"Volume A\"}\n[1,5,\"第1章 Chapter A\",\"current\"]"
            )]),
            &targets[1]
        )
    );
}
