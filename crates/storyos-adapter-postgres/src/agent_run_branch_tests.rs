//! The first message of a branch (ADR 0140): a new Conversation whose first Run comes after a
//! completed Run of the author in another Conversation.

use serde_json::{Value, json};
use storyos_application::{
    ConversationSelection, CreateAgentRunCommandError, CreateAgentRunInput,
    CreateAgentRunSettlement, Observation, ProjectScope, RejectionCondition, RunPlace,
};
use storyos_core::CreateAgentRunRefusal;

use super::place_tests::answer;
use super::supersession_tests::{PENDING, RESOLVED, pairs, proposal, stored};
use super::{after, open_window, path, version_of};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_steering::{cancellation, queued};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::create_agent_run::{admitted, refused};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::{park_queued_author_runs, run_capture};
use crate::shared_tests::memory_work_schedule::claim_due;
use crate::shared_tests::model_gateway::{Admission, queued_run};
use crate::shared_tests::runtime_qualification::{ScriptedAgentPlan, authorized, settle};
use crate::shared_tests::skill_instruction_context::selected;
use crate::statement_cache::Client;

/// The first request of a Run as the Host sent it: the prior response, and the Run and the author
/// message of each earlier turn.
type Sent = (Option<String>, Vec<(String, String)>);

/// The Runs of one test, with the identities of the leads from `lead`.
struct Runs<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    scope: &'a ProjectScope,
    chapter_id: &'a str,
    lead: u16,
}

impl Runs<'_> {
    fn prefix(&self, index: u16) -> String {
        format!("{:03x}", self.lead + index)
    }

    /// The selection of the Conversation of the lead `conversation`, or a new one for its own.
    fn conversation(&self, index: u16, conversation: u16) -> ConversationSelection {
        match index == conversation {
            true => ConversationSelection::New,
            false => conversation_of(&self.prefix(conversation)),
        }
    }

    /// Admits the Run of `index` in the Conversation of `conversation` at `place`, and settles it
    /// with the answer `reference`.
    async fn run(&self, index: u16, conversation: u16, place: RunPlace, reference: &str) -> String {
        self.sent(index, conversation, place, reference).await.0
    }

    /// As `run`, and gives the first request of the Run.
    async fn sent(
        &self,
        index: u16,
        conversation: u16,
        place: RunPlace,
        reference: &str,
    ) -> (String, Sent) {
        open_window(self.admin, self.scope).await;
        let message = format!("Message {index}.");
        let run_id = Admission {
            destination: authorized(),
            message: &message,
            conversation: self.conversation(index, conversation),
            place,
            ..Default::default()
        }
        .admit(self.store, self.scope, self.chapter_id, &self.prefix(index))
        .await;
        let adapter = answer(reference);
        settle(self.store, self.admin, self.scope, &run_id, &adapter).await;
        let request = adapter.seen.into_inner().unwrap().swap_remove(0);
        let turns = request.earlier_turns.map_or_else(Vec::new, |earlier| {
            earlier
                .turns
                .into_iter()
                .map(|turn| {
                    let author = &turn.messages[0];
                    (author.source.run_id.clone(), author.text.clone())
                })
                .collect()
        });
        let sent = (request.previous_response_reference, turns);
        (run_id, sent)
    }
}

/// The predecessor and the first version of the turn of the Run.
async fn columns(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(predecessor_run_id, version_of_run_id)::text
           FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// Each Run of `runs` with its author message, as an earlier turn of a request.
async fn turns(admin: &Client, runs: &[&str]) -> Vec<(String, String)> {
    let mut turns = Vec::new();
    for run in runs {
        let row = admin
            .query_one(
                "SELECT author_message FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
                &[run],
            )
            .await
            .unwrap();
        turns.push(((*run).to_owned(), row.get(/*idx*/ 0)));
    }
    turns
}

/// The first request of a branch has no prior response and has the turns of the path that ends at
/// the branch point. A version as the branch point gives the path of that version, so the first
/// version of its turn is not on it. The second Run of a branch continues the response of the
/// Run before it, and a branch of a branch has the turns of each Conversation of its path. A
/// version of the first Run of a branch has the branch point before it and sends what that Run
/// sent.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_first_request_of_a_branch_sends_the_turns_of_the_path_to_its_branch_point() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0xd93;
    let (scope, chapter_id, a1) = queued_run(&store, &format!("{lead:03x}"), authorized()).await;
    settle(&store, &admin, &scope, &a1, &answer("resp_a1")).await;
    let runs = Runs {
        store: &store,
        admin: &admin,
        scope: &scope,
        chapter_id: &chapter_id,
        lead,
    };
    let a2 = runs.run(1, 0, RunPlace::AfterNewest, "resp_a2").await;
    let a2v = runs.run(2, 0, version_of(&a2), "resp_a2v").await;
    let (b1, first) = runs.sent(3, 3, after(&a2v), "resp_b1").await;
    let (b1v, version) = runs.sent(4, 3, version_of(&b1), "resp_b1v").await;
    let (b2, second) = runs.sent(5, 3, RunPlace::AfterNewest, "resp_b2").await;
    let (c1, nested) = runs.sent(6, 6, after(&b2), "resp_c1").await;
    let (_, nested_second) = runs.sent(7, 6, RunPlace::AfterNewest, "resp_c2").await;
    park_queued_author_runs(&admin).await;

    let to_x = (None, turns(&admin, &[&a1, &a2v]).await);
    assert_eq!((&first, &version), (&to_x, &to_x));
    assert_eq!(
        [columns(&admin, &b1).await, columns(&admin, &b1v).await],
        [json!([a2v, null]), json!([a2v, b1])]
    );
    assert_eq!(nested, (None, turns(&admin, &[&a1, &a2v, &b1v, &b2]).await));
    assert_eq!(
        [second.0, nested_second.0],
        [Some("resp_b1v".to_owned()), Some("resp_c1".to_owned())]
    );
    assert_eq!(
        path(&admin, &scope, &c1).await,
        [&*c1, &b2, &b1v, &a2v, &a1]
    );
}

/// The count of the Conversations and of the Runs of the Project.
async fn counts(admin: &Client, scope: &ProjectScope) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(
                  (SELECT count(*) FROM storyos.project_conversations
                    WHERE project_id = $1::text::uuid),
                  (SELECT count(*) FROM storyos.agent_runs WHERE project_id = $1::text::uuid))::text",
        &[&scope.project_id.as_ref()],
    )
    .await
}

/// Each refusal of a branch, and no refusal writes a Conversation or a Run. The named Run is
/// missing, of another Project, not a Run of the author, or not completed (in work, refused,
/// cancelled); then the Chapter, the order of `run_id`, the Skill selections, and the assistance.
/// A Run that is not completed with another open Chapter gets its own refusal. The Core table
/// gives the order of each other combination.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_refusal_of_a_branch_writes_no_conversation_and_no_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0xde0;
    let prefix = |index: u16| format!("{:03x}", lead + index);
    let (scope, chapter_id, a1) = queued(&store, &prefix(0)).await;
    complete(&store, &admin, &scope, &a1).await;
    let conversation_a = format!("018f0000-0000-7001-8000-00000006{}6", prefix(0));

    let storyos_application::MemoryWorkOutcome::Started(capture) =
        claim_due(&store, &admin, &scope, &conversation_a).await
    else {
        panic!("the claim must start a capture");
    };
    run_capture(&store, &admin, &scope, &capture.run_id).await;
    let (foreign_scope, _, foreign) = queued_run(&store, &prefix(1), authorized()).await;
    settle(&store, &admin, &foreign_scope, &foreign, &answer("resp_f")).await;
    open_window(&admin, &scope).await;
    let live = Admission {
        destination: authorized(),
        conversation: conversation_of(&prefix(0)),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, &prefix(2))
    .await;
    open_window(&admin, &scope).await;
    let rejected = Admission {
        destination: authorized(),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, &prefix(3))
    .await;
    let refusal = ScriptedAgentPlan::new(Observation::Rejected {
        condition: RejectionCondition::NoCondition,
        detail: "invalid_request".to_owned(),
    });
    settle(&store, &admin, &scope, &rejected, &refusal).await;
    open_window(&admin, &scope).await;
    let cancelled = Admission {
        destination: authorized(),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, &prefix(4))
    .await;
    let cancel = cancellation(&store, &scope, ((lead + 4) << 4) | 0xa, &cancelled).await;
    store
        .cancel_agent_run(&cancel.envelope, &cancel.input)
        .await
        .unwrap();
    let statuses = json_of(
        &admin,
        "SELECT jsonb_agg(status ORDER BY array_position($1::text[], run_id::text))::text
           FROM storyos.agent_runs WHERE run_id::text = ANY($1::text[])",
        &[&vec![live.as_str(), &rejected, &cancelled]],
    )
    .await;
    let before = counts(&admin, &scope).await;
    let (packages, ..) = selected();

    // Each case: the branch point, then a change of the request.
    type Change = Box<dyn Fn(&mut CreateAgentRunInput)>;
    let none: fn() -> Change = || Box::new(|_| {});
    let other_chapter: fn() -> Change =
        || Box::new(|input| input.chapter_id = uuid::Uuid::now_v7().to_string());
    let missing = uuid::Uuid::now_v7().to_string();
    let cases: Vec<(&str, Change)> = vec![
        (&missing, none()),
        (&foreign, none()),
        (&capture.run_id, none()),
        (&live, none()),
        (&rejected, none()),
        (&cancelled, none()),
        (&live, other_chapter()),
        (&a1, other_chapter()),
        (
            &a1,
            Box::new(|input| input.run_id = "018f0000-0000-7001-8000-000000000001".to_owned()),
        ),
        (
            &a1,
            Box::new(move |input| input.skill_selections = vec![packages[0].reference()]),
        ),
        (&a1, Box::new(|input| input.destination = None)),
    ];
    let mut refusals = Vec::new();
    for (index, (named, change)) in cases.into_iter().enumerate() {
        open_window(&admin, &scope).await;
        let mut call = Admission {
            destination: authorized(),
            place: after(named),
            ..Default::default()
        }
        .issued(
            &store,
            &scope,
            &chapter_id,
            &format!("{:03x}", 0xed3 + u16::try_from(index).unwrap()),
        )
        .await;
        change(&mut call.input);
        let result: Result<CreateAgentRunSettlement, CreateAgentRunCommandError> =
            store.create_agent_run(&call.envelope, &call.input).await;
        refusals.push(refused(result));
    }
    park_queued_author_runs(&admin).await;

    assert_eq!(statuses, json!(["queued", "refused", "cancelled"]));
    assert_eq!(
        refusals,
        [
            CreateAgentRunRefusal::RunNotInConversation,
            CreateAgentRunRefusal::RunNotInConversation,
            CreateAgentRunRefusal::RunNotInConversation,
            CreateAgentRunRefusal::RunNotCompleted,
            CreateAgentRunRefusal::RunNotCompleted,
            CreateAgentRunRefusal::RunNotCompleted,
            CreateAgentRunRefusal::RunNotCompleted,
            CreateAgentRunRefusal::InvalidChapterJoin,
            CreateAgentRunRefusal::ConversationBusy,
            CreateAgentRunRefusal::SkillSelectionUnavailable,
            CreateAgentRunRefusal::AssistanceUnavailable,
        ]
    );
    assert_eq!(counts(&admin, &scope).await, before);
}

/// The rows of the Conversation `conversation_id`: the Conversation, its Memory settings, and
/// each of its Runs.
async fn conversation_rows(admin: &Client, conversation_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(
                  (SELECT jsonb_agg(to_jsonb(conversation))
                     FROM storyos.project_conversations AS conversation
                    WHERE conversation_id = $1::text::uuid),
                  (SELECT jsonb_agg(to_jsonb(settings))
                     FROM storyos.conversation_memory_settings AS settings
                    WHERE conversation_id = $1::text::uuid),
                  (SELECT jsonb_agg(to_jsonb(run) ORDER BY run.run_id)
                     FROM storyos.agent_runs AS run WHERE conversation_id = $1::text::uuid))::text",
        &[&conversation_id],
    )
    .await
}

/// A branch is a new Conversation whose first Run comes after the named Run, also when that Run
/// is not the newest Run of its Conversation and a Run of that Conversation works. No row of that
/// Conversation changes, and the branch gets the Memory settings of a new Conversation. An exact
/// retry gets the same answer and makes no second Conversation. A message after a branch point
/// in its own Conversation does not see the branch.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_branch_is_a_new_conversation_after_its_run_and_copies_or_changes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0xeb4;
    let prefix = |index: u16| format!("{:03x}", lead + index);
    let (scope, chapter_id, a1) = queued_run(&store, &prefix(0), authorized()).await;
    settle(&store, &admin, &scope, &a1, &answer("resp_a1")).await;
    let runs = Runs {
        store: &store,
        admin: &admin,
        scope: &scope,
        chapter_id: &chapter_id,
        lead,
    };
    let a2 = runs.run(1, 0, RunPlace::AfterNewest, "resp_a2").await;
    open_window(&admin, &scope).await;
    let a3 = Admission {
        destination: authorized(),
        conversation: conversation_of(&prefix(0)),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, &prefix(2))
    .await;
    let conversation_a = format!("018f0000-0000-7001-8000-00000006{}6", prefix(0));
    let rows_before = conversation_rows(&admin, &conversation_a).await;
    let before = counts(&admin, &scope).await;
    open_window(&admin, &scope).await;
    let call = Admission {
        destination: authorized(),
        place: after(&a1),
        ..Default::default()
    }
    .issued(&store, &scope, &chapter_id, &prefix(3))
    .await;
    let branch = admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    );
    let rows_after = conversation_rows(&admin, &conversation_a).await;
    let after_branch = counts(&admin, &scope).await;
    let retry = admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    );
    let after_retry = counts(&admin, &scope).await;
    let settings = json_of(
        &admin,
        "SELECT jsonb_build_array(memory_settings_revision, use_enabled, contribution_enabled)::text
           FROM storyos.conversation_memory_settings WHERE conversation_id = $1::text::uuid",
        &[&branch.conversation_id],
    )
    .await;
    settle(&store, &admin, &scope, &a3, &answer("resp_a3")).await;
    let c1 = runs.run(4, 4, after(&a3), "resp_c1").await;
    let a4 = runs.run(5, 0, after(&a3), "resp_a4").await;
    let a5 = runs.run(6, 0, RunPlace::AfterNewest, "resp_a5").await;

    assert_eq!(rows_after, rows_before);
    assert_eq!(
        (after_branch[0].clone(), after_branch[1].clone()),
        (
            json!(before[0].as_i64().unwrap() + 1),
            json!(before[1].as_i64().unwrap() + 1)
        )
    );
    assert_eq!((&retry, &after_retry), (&branch, &after_branch));
    assert_ne!(branch.conversation_id, conversation_a);
    assert_eq!(
        (columns(&admin, &branch.run_id).await, settings),
        (
            json!([a1, null]),
            json!([branch.memory_settings_revision, true, true])
        )
    );
    assert_eq!(
        [
            columns(&admin, &c1).await,
            columns(&admin, &a4).await,
            columns(&admin, &a5).await
        ],
        [json!([a3, null]), json!([a3, null]), json!([a4, null])]
    );
    assert_eq!(path(&admin, &scope, &a5).await, [&*a5, &a4, &a3, &a2, &a1]);
    park_queued_author_runs(&admin).await;
}

/// A version of the first Run of a branch has the branch point before it, and its admission
/// closes the open change of the replaced first Run and not the open change of the branch point.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_version_of_the_first_run_of_a_branch_closes_only_the_changes_of_its_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0x87f;
    let (scope, chapter_id, x) = queued_run(&store, &format!("{lead:03x}"), authorized()).await;
    settle(&store, &admin, &scope, &x, &answer("resp_x")).await;
    let runs = Runs {
        store: &store,
        admin: &admin,
        scope: &scope,
        chapter_id: &chapter_id,
        lead,
    };
    let b1 = runs.run(1, 1, after(&x), "resp_b1").await;
    let of_b1 = proposal(
        &admin,
        &scope,
        &chapter_id,
        &b1,
        ("block_edit", "open"),
        &[PENDING],
    )
    .await;
    let of_x = proposal(
        &admin,
        &scope,
        &chapter_id,
        &x,
        ("block_edit", "open"),
        &[PENDING],
    )
    .await;
    open_window(&admin, &scope).await;
    let call = Admission {
        destination: authorized(),
        conversation: conversation_of(&runs.prefix(1)),
        place: version_of(&b1),
        ..Default::default()
    }
    .issued(&store, &scope, &chapter_id, &runs.prefix(2))
    .await;
    let version = admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    );
    park_queued_author_runs(&admin).await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            columns(&admin, &version.run_id).await,
            stored(&admin, &of_b1).await,
            stored(&admin, &of_x).await,
        ),
        (
            vec![of_b1],
            json!([x, b1]),
            json!(["superseded", version.run_id, pairs(&[RESOLVED])]),
            json!(["open", null, pairs(&[PENDING])]),
        )
    );
}
