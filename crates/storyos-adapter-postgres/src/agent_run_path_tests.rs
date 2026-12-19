//! The path of a Run on a tree with a version and a branch (ADR 0137). The later tickets write a
//! version and a branch; until then, the tests write their two columns with SQL at the time that
//! those writers write them.

use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_application::{
    ConversationBranchPoint, ConversationSelection, IssueProjectCommandChallenge,
    MemoryWorkOutcome, ProjectConversationReader, ProjectScope, VerifiedExportArchive,
    claim_next_archive_export, complete_archive_export, get_verified_export_archive,
    issue_project_command_challenge, read_project_conversation,
};
use storyos_core::{ACTIVE_COMPACTION_POSITIONS_PREFIX, ACTIVE_COMPACTION_REQUEST_PREFIX};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_steering::queued;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::park_queued_author_runs;
use crate::shared_tests::memory_work_schedule::claim_due;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::project_archive_build::{export_command, zip_store_files};
use crate::shared_tests::skill_instruction_context::{of_conversation, selected};

/// The Runs of the tree. Conversation A: `a1`, `a2` (its response expires at the next
/// continuation), `a3`, `a4` (a version of the turn of `a3`), `a5` (after `a4`, with a
/// compaction). Conversation B, a branch at `a1`: `b1` (its response expires), `b2`, `b3` (with a
/// compaction).
struct Tree {
    scope: ProjectScope,
    conversations: [String; 2],
    a: [String; 5],
    b: [String; 3],
}

fn compacting(message: &str) -> String {
    format!(
        "{ACTIVE_COMPACTION_REQUEST_PREFIX} {ACTIVE_COMPACTION_POSITIONS_PREFIX} 1. {message} \
         SCRIPT:refuse look_up_notes {{}}"
    )
}

async fn set_run_before(admin: &Client, run_id: &str, before: &str, version_of: Option<&str>) {
    admin
        .execute(
            "UPDATE storyos.agent_runs
                SET predecessor_run_id = $2::text::uuid, version_of_run_id = $3::text::uuid
              WHERE run_id = $1::text::uuid",
            &[&run_id, &before, &version_of],
        )
        .await
        .unwrap();
}

/// The setup issues more Shared Challenges than one window of the Project permits.
async fn open_window(admin: &Client, scope: &ProjectScope) {
    admin
        .execute(
            "UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
              WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
}

/// Makes the tree with the 8 prefixes of the Fixture lead `lead`, from `lead` to `lead + 7`. `a2`
/// selects the first fixture Skill, and `a3` selects the second.
async fn tree(store: &PostgresProjectReader, admin: &Client, lead: u16) -> Tree {
    park_queued_author_runs(admin).await;
    let prefix = |index: u16| format!("{:03x}", lead + index);
    let (packages, skills, _) = selected();
    let (scope, chapter_id, a1) = queued(store, &prefix(0)).await;
    complete(store, admin, &scope, &a1).await;
    let in_a = || conversation_of(&prefix(0));
    let mut a = vec![a1.clone()];
    for (index, message, own) in [
        (
            1,
            "Second turn. SCRIPT:reference-expires",
            Some(&packages[0]),
        ),
        (2, "Original third.", Some(&packages[1])),
        (3, "Version of the third.", None),
    ] {
        open_window(admin, &scope).await;
        let run_id = Admission {
            message,
            conversation: in_a(),
            skills: (
                std::sync::Arc::clone(&skills),
                own.map(|package| vec![package.reference()])
                    .unwrap_or_default(),
            ),
            ..Default::default()
        }
        .admit(store, &scope, &chapter_id, &prefix(index))
        .await;
        if index == 3 {
            set_run_before(admin, &run_id, &a[1], Some(&a[2])).await;
        }
        complete(store, admin, &scope, &run_id).await;
        a.push(run_id);
    }
    let fifth = compacting("Fifth turn.");
    open_window(admin, &scope).await;
    let a5 = Admission {
        message: &fifth,
        conversation: in_a(),
        skills: (std::sync::Arc::clone(&skills), Vec::new()),
        ..Default::default()
    }
    .admit(store, &scope, &chapter_id, &prefix(4))
    .await;
    complete(store, admin, &scope, &a5).await;
    a.push(a5);
    open_window(admin, &scope).await;
    let b1 = Admission {
        message: "Branch turn. SCRIPT:reference-expires",
        conversation: ConversationSelection::New,
        ..Default::default()
    }
    .admit(store, &scope, &chapter_id, &prefix(5))
    .await;
    set_run_before(admin, &b1, &a1, None).await;
    complete(store, admin, &scope, &b1).await;
    let mut b = vec![b1];
    let third = compacting("Third branch turn.");
    for (index, message) in [(6, "Branch again."), (7, third.as_str())] {
        open_window(admin, &scope).await;
        let run_id = Admission {
            message,
            conversation: conversation_of(&prefix(5)),
            ..Default::default()
        }
        .admit(store, &scope, &chapter_id, &prefix(index))
        .await;
        complete(store, admin, &scope, &run_id).await;
        b.push(run_id);
    }
    let conversation = |selection: ConversationSelection| match selection {
        ConversationSelection::Existing { conversation_id } => conversation_id,
        ConversationSelection::New => unreachable!("a conversation of a prefix exists"),
    };
    Tree {
        scope,
        conversations: [
            conversation(in_a()),
            conversation(conversation_of(&prefix(5))),
        ],
        a: a.try_into().unwrap(),
        b: b.try_into().unwrap(),
    }
}

/// The Runs of the path that ends at `run_id`, the Run itself first.
async fn path(admin: &Client, scope: &ProjectScope, run_id: &str) -> Vec<String> {
    let rows = admin
        .query(
            concat!(
                "SELECT path.run_id::text FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                " AS path ORDER BY path.depth"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .unwrap();
    rows.iter().map(|row| row.get(/*idx*/ 0)).collect()
}

/// The two stored columns of each Run of the tree, and the path of each Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_message_stores_the_run_before_it_and_each_path_ends_at_the_first_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let Tree { scope, a, b, .. } = tree(&store, &admin, 0x308).await;
    let runs = [&a[..], &b[..]].concat();
    let stored = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_build_array(predecessor_run_id::text, version_of_run_id::text)
                          ORDER BY array_position($1::text[], run_id::text))::text
           FROM storyos.agent_runs WHERE run_id::text = ANY($1::text[])",
        &[&runs],
    )
    .await;
    let mut paths = Vec::new();
    for run_id in &runs {
        paths.push(path(&admin, &scope, run_id).await);
    }

    assert_eq!(
        stored,
        json!([
            [null, null],
            [a[0], null],
            [a[1], null],
            [a[1], a[2]],
            [a[3], null],
            [a[0], null],
            [b[0], null],
            [b[1], null]
        ])
    );
    let paths: Vec<Vec<&str>> = paths
        .iter()
        .map(|path| path.iter().map(String::as_str).collect())
        .collect();
    assert_eq!(
        paths,
        [
            vec![&*a[0]],
            vec![&a[1], &a[0]],
            vec![&a[2], &a[1], &a[0]],
            vec![&a[3], &a[1], &a[0]],
            vec![&a[4], &a[3], &a[1], &a[0]],
            vec![&b[0], &a[0]],
            vec![&b[1], &b[0], &a[0]],
            vec![&b[2], &b[1], &b[0], &a[0]],
        ]
    );
}

/// For the Run: the earlier turn sources of its first Context Assembly, the earlier author
/// messages of its later request, the Skills that it carries from earlier Runs, and the
/// predecessor of each recovery of an expired reference.
async fn model_input(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(
                  (SELECT jsonb_agg(source->>'run_id')
                     FROM storyos.context_assembly_manifests AS manifest,
                          jsonb_array_elements(
                            manifest.payload #> '{operation_requirement,earlier_turns,sources}')
                            AS source
                    WHERE manifest.run_id = $1::text::uuid AND manifest.manifest_role = 'decision'
                      AND manifest.decision_position = 0
                      AND source->>'message_kind' = 'author'),
                  (SELECT jsonb_agg(source->>'run_id')
                     FROM storyos.context_assembly_manifests AS manifest,
                          jsonb_array_elements(
                            manifest.payload #> '{operation_requirement,earlier_author_messages}')
                            AS source
                    WHERE manifest.run_id = $1::text::uuid
                      AND manifest.manifest_role = 'later_request'),
                  (SELECT manifest.payload #> '{operation_requirement,skill_requirements}'
                     FROM storyos.context_assembly_manifests AS manifest
                    WHERE manifest.run_id = $1::text::uuid AND manifest.manifest_role = 'decision'
                      AND manifest.decision_position = 0),
                  (SELECT jsonb_agg(recovery.predecessor_run_id::text)
                     FROM storyos.context_reference_recoveries AS recovery
                    WHERE recovery.successor_run_id = $1::text::uuid))::text",
        &[&run_id],
    )
    .await
}

/// The author message of each earlier turn that the rebuilt request of the Run sent.
async fn sent_turns(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(turn -> 0 -> 1)::text
           FROM storyos.model_attempts,
                LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire),
                jsonb_array_elements(wire #> '{earlier_turns,turns}') AS turn
          WHERE run_id = $1::text::uuid AND attempt_role = 'decision' AND decision_position = 0",
        &[&run_id],
    )
    .await
}

async fn messages(admin: &Client, runs: &[&String]) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(author_message ORDER BY array_position($1::text[], run_id::text))::text
           FROM storyos.agent_runs WHERE run_id::text = ANY($1::text[])",
        &[&runs.iter().map(|run| run.as_str()).collect::<Vec<_>>()],
    )
    .await
}

/// Each reader of the model input reads the path of its Run: a version does not get the other
/// version of its turn, and a branch gets the turns of the original before the branch point.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_reader_of_the_model_input_reads_only_the_path_of_its_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let Tree { scope, a, b, .. } = tree(&store, &admin, 0x328).await;
    let version_turns = crate::create_agent_run::earlier_turns::load(&admin, &scope, &a[3])
        .await
        .unwrap();
    let version_turns: Vec<&str> = version_turns
        .iter()
        .map(|turn| turn.messages[0].source.run_id.as_str())
        .collect();
    let (packages, ..) = selected();

    // The version `a4` has `a2` before it: its rebuild after the expired reference of `a2`
    // reads `a2` and not the newer `a3`.
    assert_eq!(version_turns, [&a[0], &a[1]]);
    assert_eq!(model_input(&admin, &a[3]).await[3], json!([a[1]]));
    // `a5` carries the Skill of `a2` and not the Skill of `a3`, and its later request has the
    // author messages of `a1`, `a2`, and `a4`.
    assert_eq!(
        model_input(&admin, &a[4]).await,
        json!([
            [a[0], a[1], a[3]],
            [a[0], a[1], a[3]],
            of_conversation(&packages[..1]),
            null
        ])
    );
    // The first Run of the branch has no prior response and no rebuild. `b2` continues `b1`,
    // and its rebuild sends the turns of the whole path.
    assert_eq!(model_input(&admin, &b[0]).await[3], Value::Null);
    let branch = model_input(&admin, &b[1]).await;
    assert_eq!(
        [&branch[0], &branch[1], &branch[3]],
        [&json!([a[0], b[0]]), &Value::Null, &json!([b[0]])]
    );
    assert_eq!(
        sent_turns(&admin, &b[1]).await,
        messages(&admin, &[&a[0], &b[0]]).await
    );
    assert_eq!(
        model_input(&admin, &b[2]).await[1],
        json!([a[0], b[0], b[1]])
    );
}

/// The Conversation read gives the path through the newest Run or through the named Run, the
/// versions of each turn of the read Conversation, and the branch point. The history list gives
/// the branch point of the branch.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_conversation_read_and_the_history_list_give_the_path_and_the_branch_point() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let Tree {
        scope,
        conversations,
        a,
        b,
    } = tree(&store, &admin, 0x330).await;
    let shown = async |through: Option<&str>, conversation: usize| {
        read_project_conversation(&store, &scope, &conversations[conversation], through)
            .await
            .unwrap()
            .map(|read| {
                let runs = read
                    .runs
                    .into_iter()
                    .map(|run| (run.run_id, run.conversation_id, run.versions))
                    .collect::<Vec<_>>();
                (runs, read.branched_from)
            })
    };
    let row = |run: &str, conversation: usize, versions: &[&String]| {
        (
            run.to_owned(),
            conversations[conversation].clone(),
            versions
                .iter()
                .map(|run| (*run).clone())
                .collect::<Vec<_>>(),
        )
    };
    let branch_point = Some(ConversationBranchPoint {
        conversation_id: conversations[0].clone(),
        run_id: a[0].clone(),
    });
    let list = store
        .read_project_conversations(&scope, 64)
        .await
        .unwrap()
        .unwrap()
        .into_iter()
        .map(|item| (item.conversation_id, item.label, item.branched_from))
        .collect::<Vec<_>>();
    let versions = [&a[2], &a[3]];

    assert_eq!(
        shown(None, 0).await,
        Some((
            vec![
                row(&a[0], 0, &[]),
                row(&a[1], 0, &[]),
                row(&a[3], 0, &versions),
                row(&a[4], 0, &[])
            ],
            None
        ))
    );
    assert_eq!(
        shown(Some(&a[2]), 0).await,
        Some((
            vec![
                row(&a[0], 0, &[]),
                row(&a[1], 0, &[]),
                row(&a[2], 0, &versions)
            ],
            None
        ))
    );
    assert_eq!(shown(Some(&b[0]), 0).await, None);
    assert_eq!(shown(Some(&a[0]), 1).await, None);
    assert_eq!(
        shown(None, 1).await,
        Some((
            vec![
                row(&a[0], 0, &[]),
                row(&b[0], 1, &[]),
                row(&b[1], 1, &[]),
                row(&b[2], 1, &[])
            ],
            branch_point.clone()
        ))
    );
    assert_eq!(
        list,
        [
            (
                conversations[1].clone(),
                "Branch turn. SCRIPT:reference-expires".to_owned(),
                branch_point
            ),
            (
                conversations[0].clone(),
                messages(&admin, &[&a[0]]).await[0]
                    .as_str()
                    .unwrap()
                    .to_owned(),
                None
            ),
        ]
    );
}

/// The capture of a Conversation reads the completed Runs of the path that ends at its newest
/// Run, only Runs of that Conversation.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_memory_capture_reads_the_runs_of_its_conversation_on_the_newest_path() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let Tree {
        scope,
        conversations,
        a,
        b,
    } = tree(&store, &admin, 0x348).await;
    let mut captured = Vec::new();
    for conversation_id in &conversations {
        let MemoryWorkOutcome::Started(started) =
            claim_due(&store, &admin, &scope, conversation_id).await
        else {
            panic!("the claim must start a capture");
        };
        let read = json_of(
            &admin,
            "SELECT jsonb_build_array(capture.first_run_id::text, capture.last_run_id::text,
                      position('Original third.' in manifest.payload::text) > 0,
                      position('Version of the third.' in manifest.payload::text) > 0)::text
               FROM storyos.memory_captures AS capture
               JOIN storyos.context_assembly_manifests AS manifest
                 ON manifest.run_id = capture.run_id AND manifest.decision_position = 0
              WHERE capture.run_id = $1::text::uuid",
            &[&started.run_id],
        )
        .await;
        captured.push(read);
        crate::shared_tests::memory_capture::run_capture(&store, &admin, &scope, &started.run_id)
            .await;
    }
    assert_eq!(
        captured,
        [
            json!([a[0], a[4], false, true]),
            json!([b[0], b[2], false, false])
        ]
    );
}

/// Rows with the two columns null, as before migration 0016, keep their line: the Run before
/// each Run is the Run of the Conversation that was admitted last before it, of each status.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn rows_with_no_stored_run_before_them_keep_the_line_of_their_conversation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let (scope, chapter_id, c1) = queued(&store, "d20").await;
    complete(&store, &admin, &scope, &c1).await;
    let c2 = Admission {
        conversation: conversation_of("d20"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "d21")
    .await;
    admin
        .execute(
            "UPDATE storyos.agent_runs SET status = 'cancelled' WHERE run_id = $1::text::uuid",
            &[&c2],
        )
        .await
        .unwrap();
    let c3 = Admission {
        conversation: conversation_of("d20"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "d22")
    .await;
    complete(&store, &admin, &scope, &c3).await;
    let written: Option<String> = admin
        .query_one(
            "SELECT predecessor_run_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&c3],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    admin
        .execute(
            "UPDATE storyos.agent_runs SET predecessor_run_id = NULL
              WHERE run_id = ANY($1::text[]::uuid[])",
            &[&vec![c2.as_str(), c3.as_str()]],
        )
        .await
        .unwrap();
    let ConversationSelection::Existing { conversation_id } = conversation_of("d20") else {
        unreachable!("conversation_of names an existing Conversation");
    };
    let read = read_project_conversation(&store, &scope, &conversation_id, None)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(written.as_deref(), Some(c2.as_str()));
    assert_eq!(
        path(&admin, &scope, &c3).await,
        [c3.clone(), c2.clone(), c1.clone()]
    );
    assert_eq!(
        read.runs.iter().map(|run| &run.run_id).collect::<Vec<_>>(),
        [&c1, &c2, &c3]
    );
}

/// The Project Export Archive has the two columns of each Run: the values of a version and of a
/// branch, and null for a row of the form of before migration 0016.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_export_archive_has_the_two_columns_of_each_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let Tree { scope, a, b, .. } = tree(&store, &admin, 0x368).await;
    admin
        .execute(
            "UPDATE storyos.agent_runs SET predecessor_run_id = NULL WHERE run_id = $1::text::uuid",
            &[&a[1]],
        )
        .await
        .unwrap();
    open_window(&admin, &scope).await;
    let (export, input) = export_command(&scope, "d3");
    issue_project_command_challenge(
        &store,
        &IssueProjectCommandChallenge {
            binding: export.challenge_binding.clone(),
            nonce: "nonce-export-run-path".to_owned(),
            nonce_digest: export.nonce_digest.clone(),
            earlier_revision_nonces: Vec::new(),
        },
    )
    .await
    .unwrap();
    store.export_project_archive(&export, &input).await.unwrap();
    let claimed = claim_next_archive_export(&store).await.unwrap().unwrap();
    complete_archive_export(&store, &claimed).await.unwrap();
    let VerifiedExportArchive::Ready(zip_bytes) =
        get_verified_export_archive(&store, &scope, &input.export_id)
            .await
            .unwrap()
    else {
        panic!("the export of the tree must be ready");
    };
    let files = zip_store_files(&zip_bytes);
    let (_, runs) = files
        .iter()
        .find(|(path, _)| path == "canonical/agent_runs.json")
        .unwrap();
    let runs: Vec<Value> = serde_json::from_slice(runs).unwrap();
    let columns = |run_id: &str| {
        let run = runs.iter().find(|run| run["run_id"] == run_id).unwrap();
        json!([run["predecessor_run_id"], run["version_of_run_id"]])
    };

    assert_eq!(columns(&a[0]), json!([null, null]));
    assert_eq!(columns(&a[1]), json!([null, null]));
    assert_eq!(columns(&a[2]), json!([a[1], null]));
    assert_eq!(columns(&a[3]), json!([a[1], a[2]]));
    assert_eq!(columns(&b[0]), json!([a[0], null]));
    assert_eq!(columns(&b[1]), json!([b[0], null]));
}
