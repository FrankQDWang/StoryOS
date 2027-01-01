//! The sentence of a request for a Chapter that the Run read and that the author changed after it
//! (ADR 0173), with real PostgreSQL and the fake model of the tool loop profile.

use serde_json::{Value, json};
use storyos_application::{ChapterId, DeleteChapterInput, RunPlace, SteerAgentRunInput};
use storyos_core::{AuthorEditPrimitive, FirstLine, ManuscriptBlockKind, ProposalSelectionIntent};

use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_read_chapter::{read_head, write_blocks};
use crate::shared_tests::agent_run_steering::AuthorAction;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_steer_agent_run::STEER_AGENT_RUN;
use crate::shared_tests::command_sequence_structure::{DELETE_CHAPTER, named_call, titled_chapter};
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::open_blocks::Fixture;
use crate::shared_tests::update_structure::tree;

/// For each request of the Run: its sentence, and whether it sent the current input.
async fn requests(admin: &crate::statement_cache::Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(wire ->> 'changed_chapters', wire ? 'context')
                          ORDER BY decision_position)::text
           FROM storyos.model_attempts,
                LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire)
          WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// `text` in the place of the first three characters of the Block. The Chapter list gives the length of
/// Fog, so an edit that changes the length sends the current input again (ADR 0085).
fn replace(block: &str, text: &str) -> AuthorEditPrimitive {
    AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: block.to_owned(),
        from: 0,
        to: 3,
        text: text.to_owned(),
    }
}

/// The Run reads Fog, which is Chapter 1, in its first response, and then Chapter 2, its open Chapter.
/// The author changes Fog during the second request. Each later request has the sentence until the
/// Run reads Fog again, and the sentence does not send the current input again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_request_names_each_read_chapter_whose_shown_text_changed() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::with(&store, &admin, "a32", 0xa330, &["Rain."])
        .await
        .fog_first(&store, 0xa33f)
        .await;
    let (a, fog) = (&fixture.chapter_a, &fixture.fog);
    let blocks = fixture.blocks(&admin, fog).await;
    let mut observed = Vec::new();
    for (row, prefix, suffix, sequence, reads) in [
        ("no change", "a42", 0xa340, 0, "1;2;2"),
        ("the shown text", "a43", 0xa343, 3, "1;2;2"),
        ("a new read", "a44", 0xa346, 4, "1;2;1;2"),
        (
            "a paragraph that the read did not show",
            "a45",
            0xa349,
            5,
            "1:1-1;2",
        ),
        (
            "the kind, the place, and the first line",
            "a46",
            0xa34c,
            6,
            "1;2",
        ),
        ("a deletion of the Chapter", "a47", 0xa350, 0, "1;2"),
    ] {
        let message = format!("SCRIPT:read_chapter {reads}");
        let run_id = fixture.run(&store, prefix, &message).await;
        let edit = async |primitives| {
            (fixture.open(&store, &admin, suffix, (a, fog))).await;
            let edit = (sequence, suffix + 1);
            (fixture.edit(&store, &admin, edit, fog, primitives)).await
        };
        let action = match row {
            "no change" => AuthorAction::Sequence(Vec::new()),
            "the shown text" => edit(vec![replace(&blocks[0], "Mud")]).await,
            "a new read" => edit(vec![replace(&blocks[0], "Ice")]).await,
            "a paragraph that the read did not show" => {
                edit(vec![replace(&blocks[1], "Mud")]).await
            }
            "the kind, the place, and the first line" => {
                edit(vec![
                    AuthorEditPrimitive::RetypeBlock {
                        manuscript_block_id: blocks[0].clone(),
                        block_kind: ManuscriptBlockKind::Heading,
                    },
                    AuthorEditPrimitive::MoveBlock {
                        manuscript_block_id: blocks[1].clone(),
                        to_index: 0,
                    },
                    AuthorEditPrimitive::SetFirstLine {
                        manuscript_block_id: blocks[1].clone(),
                        first_line: Some(FirstLine::Flush),
                    },
                ])
                .await
            }
            _ => {
                let input = DeleteChapterInput {
                    chapter_id: ChapterId::new(fog.as_str()),
                    expected_tree_revision: tree(&store, &fixture.scope).await.tree_revision,
                };
                let deletion = named_call(&store, &fixture.scope, "a350", &DELETE_CHAPTER, input);
                AuthorAction::DeleteChapter(Box::new(deletion.await))
            }
        };
        let before = read_head(&admin, fog).await.revision_id;
        (fixture.complete_during(&store, &admin, &run_id, 2, action)).await;
        if sequence > 0 {
            // A refused Author Edit changes nothing, and the row then proves nothing.
            assert_ne!(before, read_head(&admin, fog).await.revision_id, "{row}");
            (fixture.open(&store, &admin, suffix + 2, (fog, a))).await;
        }
        observed.push(json!([row, requests(&admin, &run_id).await]));
    }

    let first = json!([null, true]);
    let same = json!([null, false]);
    let changed = json!([
        "The text of Chapter 1 changed after you read it in this conversation: read the Chapter again before \
         you use that text.",
        false
    ]);
    assert_eq!(
        json!(observed),
        json!([
            ["no change", [first, same, same, same]],
            ["the shown text", [first, same, changed, changed]],
            ["a new read", [first, same, changed, same, same]],
            [
                "a paragraph that the read did not show",
                [first, same, same]
            ],
            [
                "the kind, the place, and the first line",
                [first, same, same]
            ],
            // The Chapter list tells the deletion, so the request sends the current input again.
            ["a deletion of the Chapter", [first, same, first]],
        ])
    );
}

/// The next message of a Conversation continues the response of the message before it, so its request
/// still carries the text that the model read there. It names each Chapter whose text changed after that,
/// until a new read. A request that starts again has none of that text and names no Chapter, and a
/// message after it continues only its response.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_request_names_the_changed_chapters_of_the_responses_that_it_continues() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let edit = Fixture::new(&store, &admin, "0fb", 0x0fc0)
        .await
        .fog_first(&store, 0x0fcf)
        .await;
    let undo = Fixture::new(&store, &admin, "0fd", 0x0fe0).await;
    // Text follows each open Chapter of this Conversation, so each request has the same Tools and continues
    // the response before it.
    let (scope, a) = (&undo.scope, &undo.chapter_a);
    let now = tree(&store, scope).await;
    let volume = now.volumes[0].volume_id.as_ref();
    let end = titled_chapter(&store, scope, "0fe9", volume, "End", now.tree_revision).await;
    undo.open(&store, &admin, 0x0fea, (a, &end)).await;
    let place = (undo.session.as_str(), 3, "0feb");
    let write = write_blocks(&store, &admin, scope, place, &end, &["Dawn came."]).await;
    store.apply_author_edit(&write).await.unwrap();
    undo.open(&store, &admin, 0x0fec, (&end, a)).await;
    let question = "Is the rain heavy?";
    let next = async |fixture: &Fixture,
                      conversation: &str,
                      [prefix, chapter_id, message]: [&str; 3],
                      place| {
        let admission = Admission {
            message,
            conversation: conversation_of(conversation),
            place,
            ..Default::default()
        };
        let run_id = (admission.admit(&store, &fixture.scope, chapter_id, prefix)).await;
        complete(&store, &admin, &fixture.scope, &run_id).await;
        run_id
    };
    // The requests of a Run that reads the changed Chapter again, of its version after the destination
    // lost the responses, and of the next message.
    let later = async |fixture: &Fixture,
                       conversation: &str,
                       [read, version, last]: [&str; 3],
                       open: &str,
                       script: &str| {
        let next = async |prefix, message, place| {
            next(fixture, conversation, [prefix, open, message], place).await
        };
        let run_id = next(read, script, RunPlace::AfterNewest).await;
        let continued = requests(&admin, &run_id).await;
        admin
            .execute(
                "UPDATE storyos.model_attempts
                    SET payload = jsonb_set(payload, '{produced_binding,reference_condition}',
                                            '\"confirmed_expired\"')
                  WHERE project_id = $1::text::uuid AND payload ? 'produced_binding'",
                &[&fixture.scope.project_id.as_ref()],
            )
            .await
            .unwrap();
        // The first number of the script is the open Chapter.
        let (own, _) = script.split_once(';').unwrap();
        let again = next(version, own, RunPlace::VersionOf { run_id }).await;
        let after = next(last, question, RunPlace::AfterNewest).await;
        json!([
            continued,
            requests(&admin, &again).await,
            requests(&admin, &after).await
        ])
    };

    // The model reads Fog, and then the author changes Fog.
    let (a, fog) = (&edit.chapter_a, &edit.fog);
    let run_id = edit.run(&store, "644", "SCRIPT:read_chapter 1").await;
    complete(&store, &admin, &edit.scope, &run_id).await;
    edit.open(&store, &admin, 0x0fc6, (a, fog)).await;
    let change = vec![replace(&edit.blocks(&admin, fog).await[0], "Mud")];
    let change = (edit.edit(&store, &admin, (3, 0x0fc7), fog, change)).await;
    edit.act(&store, change).await;
    edit.open(&store, &admin, 0x0fc8, (fog, a)).await;
    let script = "SCRIPT:read_chapter 2;1;2";
    let edited = later(&edit, "644", ["645", "646", "647"], a, script).await;

    // The second request has the accepted words in its open Chapter, and then the author takes the
    // Acceptance back.
    let (a, fog) = (&undo.chapter_a, &undo.fog);
    let block = undo.blocks(&admin, a).await.remove(0);
    let draft = format!("SCRIPT:propose_text {block} Ravens took the harbour.");
    let run_id = undo.run(&store, "6cb", &draft).await;
    complete(&store, &admin, &undo.scope, &run_id).await;
    let accept = (undo.decision(
        &store,
        &admin,
        &run_id,
        ProposalSelectionIntent::Accept,
        0x0fe6,
    ))
    .await;
    undo.act(&store, accept).await;
    next(&undo, "6cb", ["6cc", a, question], RunPlace::AfterNewest).await;
    let take_back = AuthorAction::Undo {
        scope: undo.scope.clone(),
        editor_session_id: undo.session.clone(),
        suffix: 0x0fe7,
    };
    undo.act(&store, take_back).await;
    undo.open(&store, &admin, 0x0fe8, (a, fog)).await;
    let script = "SCRIPT:read_chapter 2;1;2";
    let undone = later(&undo, "6cb", ["6cd", "6ce", "6cf"], fog, script).await;

    let none = json!([null, true]);
    let same = json!([null, false]);
    let sentence = "The text of Chapter 1 changed after you read it in this conversation: read the \
                    Chapter again before you use that text.";
    let expected = json!([
        [[sentence, true], [sentence, false], same, same],
        [none, same],
        [none]
    ]);
    assert_eq!([edited, undone], [expected.clone(), expected]);
}

/// A Run loses a response in its work and sends its full input again. The next response of that Run has
/// its own reads only, so its later requests and the next message name no Chapter that only an earlier Run
/// read. What the Run read itself stays, also from before the new start.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_that_started_again_ends_the_reads_of_the_earlier_runs() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "ba0", 0xbaa0)
        .await
        .fog_first(&store, 0xbaaf)
        .await;
    let (a, fog) = (&fixture.chapter_a, &fixture.fog);
    let question = "Is the rain heavy?";
    let admit = async |prefix: &str, message: &str| {
        let admission = Admission {
            message,
            conversation: conversation_of("be3"),
            ..Default::default()
        };
        (admission.admit(&store, &fixture.scope, a, prefix)).await
    };
    let next = async |prefix: &str| {
        let run_id = admit(prefix, question).await;
        complete(&store, &admin, &fixture.scope, &run_id).await;
        requests(&admin, &run_id).await
    };
    let change_fog = async |[open, edited, back]: [u16; 3], sequence, text| {
        fixture.open(&store, &admin, open, (a, fog)).await;
        let edit = vec![replace(&fixture.blocks(&admin, fog).await[0], text)];
        let edit = (fixture.edit(&store, &admin, (sequence, edited), fog, edit)).await;
        fixture.act(&store, edit).await;
        fixture.open(&store, &admin, back, (fog, a)).await;
    };
    // The author steers during the request that starts again, so the Run continues that response.
    let restarted = async |prefix: &str, suffix: u16, chapter: u8| {
        let script = format!("SCRIPT:read_chapter {chapter}\nSCRIPT:step-reference-expires");
        let run_id = admit(prefix, &script).await;
        let steer = SteerAgentRunInput {
            run_id: run_id.clone(),
            conversation_id: "018f0000-0000-7001-8000-00000006be36".to_owned(),
            author_message: question.to_owned(),
            selection_references: None,
        };
        let steer = issued(&store, &fixture.scope, suffix, &STEER_AGENT_RUN, steer).await;
        let action = AuthorAction::Steer(vec![steer]);
        (fixture.complete_during(&store, &admin, &run_id, 3, action)).await;
        json_of(
            &admin,
            "SELECT jsonb_agg(jsonb_build_array(attempt_role, wire ->> 'changed_chapters',
                      payload #>> '{continuation,prior_continuation_binding_id}' IS NOT NULL)
                      ORDER BY decision_position, model_attempt_id)::text
               FROM storyos.model_attempts,
                    LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire)
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
    };
    let first = fixture.run(&store, "be3", "SCRIPT:read_chapter 1").await;
    complete(&store, &admin, &fixture.scope, &first).await;
    change_fog([0xbaa6, 0xbaa7, 0xbaa8], 3, "Mud").await;
    let without_fog = restarted("be4", 0xbaa9, 2).await;
    let after_without_fog = next("be5").await;
    let with_fog = restarted("be6", 0xbaaa, 1).await;
    change_fog([0xbaab, 0xbaac, 0xbaad], 4, "Ice").await;
    let after_with_fog = next("be7").await;

    let sentence = "The text of Chapter 1 changed after you read it in this conversation: read the \
                    Chapter again before you use that text.";
    // Each request: its role, its sentence, and whether it continues a response.
    let steps = |before: Value| {
        json!([
            ["decision", before, true],
            ["rejected_create", before, true],
            ["decision", null, false],
            ["decision", null, true],
        ])
    };
    assert_eq!(
        [without_fog, after_without_fog, with_fog, after_with_fog],
        [
            steps(json!(sentence)),
            json!([[null, true]]),
            steps(Value::Null),
            json!([[sentence, true]]),
        ]
    );
}
