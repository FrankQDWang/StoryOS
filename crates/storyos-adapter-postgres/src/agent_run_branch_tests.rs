//! The first message of a branch: a new Conversation after a Run of another one (ADR 0140).

use serde_json::{Value, json};
use storyos_application::{
    ConversationSelection, CreateAgentRunCommandError, CreateAgentRunInput,
    CreateAgentRunSettlement, Observation, ProjectScope, RejectionCondition, RunPlace,
};
use storyos_core::{ADVISORY_TEXT, CreateAgentRunRefusal, EarlierMessageKind, EarlierTurnMessage};

use super::place_tests::answer;
use super::supersession_tests::{PENDING, RESOLVED, pairs, proposal, stored};
use super::{after, open_window, path, version_of};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, queued, settle as settle_steered, steering,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::create_agent_run::{admitted, refused};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::{park_queued_author_runs, run_capture};
use crate::shared_tests::memory_work_schedule::claim_due;
use crate::shared_tests::model_gateway::{Admission, queued_run};
use crate::shared_tests::runtime_qualification::{ScriptedAgentPlan, authorized, settle};
use crate::shared_tests::skill_instruction_context::selected;
use crate::shared_tests::test_leads::{lead_prefix, lead_suffix};
use crate::statement_cache::Client;

/// The first request of a Run as the Host sent it: the prior response and the earlier turns.
type Sent = (Option<String>, Value);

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
        lead_prefix(self.lead, index)
    }

    /// The selection of the Conversation of the lead `conversation`, or a new one for its own.
    fn conversation(&self, index: u16, conversation: u16) -> ConversationSelection {
        match index == conversation {
            true => ConversationSelection::New,
            false => conversation_of(&self.prefix(conversation)),
        }
    }

    /// Admits the Run of `index` in the Conversation of `conversation`, and settles it.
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
        let turns = request.earlier_turns.map(|earlier| {
            let turns = (earlier.turns.iter())
                .map(|turn| {
                    (turn.messages.iter())
                        .map(role_and_text)
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>();
            json!({"older_turns_left_out": earlier.older_turns_left_out, "turns": turns})
        });
        (run_id, (request.previous_response_reference, json!(turns)))
    }

    /// Admits the Run of `index` in a new Conversation at `place`, with two RunSteps.
    async fn two_steps(&self, index: u16, place: RunPlace) -> String {
        open_window(self.admin, self.scope).await;
        let run_id = Admission {
            message: "SCRIPT:blank_first",
            place,
            ..Default::default()
        }
        .admit(self.store, self.scope, self.chapter_id, &self.prefix(index))
        .await;
        complete(self.store, self.admin, self.scope, &run_id).await;
        run_id
    }
}

/// The role and the text of one message of an earlier turn, as the wire form sends it.
fn role_and_text(message: &EarlierTurnMessage) -> (&'static str, &str) {
    let role = match message.source.message_kind {
        EarlierMessageKind::Author => "author",
        EarlierMessageKind::Answer => "answer",
    };
    (role, &message.text)
}

/// The earlier turns of a request, each one with the role and the text of each message in order.
fn turns(turns: &[&[(&str, &str)]]) -> Value {
    json!({"older_turns_left_out": false, "turns": turns})
}

/// For each decision request of the Run: whether it names a prior response, and its earlier turns.
async fn wire(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(wire ? 'previous_response_reference',
                      wire->'earlier_turns') ORDER BY model_attempt_id)::text
           FROM storyos.model_attempts,
                LATERAL (SELECT (payload #>> '{wire,serialized_payload}')::jsonb) AS w(wire)
          WHERE run_id = $1::text::uuid AND attempt_role = 'decision'",
        &[&run_id],
    )
    .await
}

/// For each RunStep of the Run: the Run and the kind of each earlier-turn source of its context.
async fn recorded(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg((SELECT jsonb_agg(jsonb_build_array(source->>'run_id',
                                                               source->>'message_kind'))
                             FROM jsonb_array_elements(
                                    payload #> '{operation_requirement,earlier_turns,sources}')
                                  AS source)
                      ORDER BY decision_position)::text
           FROM storyos.context_assembly_manifests
          WHERE run_id = $1::text::uuid AND manifest_role = 'decision'",
        &[&run_id],
    )
    .await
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

/// The first requests of a branch, of its branch, and of a version send the turns of the path to X.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_first_request_of_a_branch_sends_the_turns_of_the_path_to_its_branch_point() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0xd93;
    // The first Run reads a steering input at RunStep 1.
    let (scope, chapter_id, a1) = queued(&store, &format!("{lead:03x}")).await;
    let input = steering(
        &store,
        &scope,
        lead_suffix(lead, 0xa),
        &a1,
        "Keep the voice.",
        None,
    )
    .await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Steer(vec![input]),
    );
    settle_steered(&store, &admin, &scope, &a1, &author)
        .await
        .unwrap();
    let runs = Runs {
        store: &store,
        admin: &admin,
        scope: &scope,
        chapter_id: &chapter_id,
        lead,
    };
    let a2 = runs.run(1, 0, RunPlace::AfterNewest, "resp_a2").await;
    let a2v = runs.run(2, 0, version_of(&a2), "resp_a2v").await;
    let b1 = runs.two_steps(3, after(&a2v)).await;
    let (b1v, version) = runs.sent(4, 3, version_of(&b1), "resp_b1v").await;
    let (b2, second) = runs.sent(5, 3, RunPlace::AfterNewest, "resp_b2").await;
    let (c1, nested) = runs.sent(6, 6, after(&b2), "resp_c1").await;
    let (_, nested_second) = runs.sent(7, 6, RunPlace::AfterNewest, "resp_c2").await;
    park_queued_author_runs(&admin).await;

    let a1_turn = [
        ("author", "Help with this passage."),
        ("author", "Keep the voice."),
        ("answer", ADVISORY_TEXT),
    ];
    let a2v_turn = [("author", "Message 2."), ("answer", "Answer resp_a2v.")];
    let to_x = turns(&[&a1_turn, &a2v_turn]);
    let sources = json!([
        [a1, "author"],
        [a1, "author"],
        [a1, "answer"],
        [a2v, "author"],
        [a2v, "answer"]
    ]);
    assert_eq!(wire(&admin, &b1).await[0], json!([false, to_x]));
    assert_eq!(recorded(&admin, &b1).await, json!([sources, sources]));
    assert_eq!(version, (None, to_x.clone()));
    assert_eq!(
        [columns(&admin, &b1).await, columns(&admin, &b1v).await],
        [json!([a2v, null]), json!([a2v, b1])]
    );
    let b1v_turn = [("author", "Message 4."), ("answer", "Answer resp_b1v.")];
    let b2_turn = [("author", "Message 5."), ("answer", "Answer resp_b2.")];
    assert_eq!(
        nested,
        (None, turns(&[&a1_turn, &a2v_turn, &b1v_turn, &b2_turn]))
    );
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

/// Each refusal of a branch writes no Conversation and no Run; the Core table gives the order.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_refusal_of_a_branch_writes_no_conversation_and_no_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0xde0;
    let prefix = |index: u16| lead_prefix(lead, index);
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
    let cancel = cancellation(&store, &scope, lead_suffix(lead, 0x4a), &cancelled).await;
    store
        .cancel_agent_run(&cancel.envelope, &cancel.input)
        .await
        .unwrap();
    // A completed Run with no final answer.
    open_window(&admin, &scope).await;
    let empty = Admission {
        message: "SCRIPT:empty_final_answer",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, &prefix(5))
    .await;
    complete(&store, &admin, &scope, &empty).await;
    let statuses = json_of(
        &admin,
        "SELECT jsonb_agg(status ORDER BY array_position($1::text[], run_id::text))::text
           FROM storyos.agent_runs WHERE run_id::text = ANY($1::text[])",
        &[&vec![live.as_str(), &rejected, &cancelled, &empty]],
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
        (&empty, none()),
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
            &lead_prefix([0xed3, 0xe38][index / 8], u16::try_from(index % 8).unwrap()),
        )
        .await;
        change(&mut call.input);
        let result: Result<CreateAgentRunSettlement, CreateAgentRunCommandError> =
            store.create_agent_run(&call.envelope, &call.input).await;
        refusals.push(refused(result));
    }
    park_queued_author_runs(&admin).await;

    assert_eq!(
        statuses,
        json!(["queued", "refused", "cancelled", "completed"])
    );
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
            CreateAgentRunRefusal::RunNotCompleted,
            CreateAgentRunRefusal::InvalidChapterJoin,
            CreateAgentRunRefusal::ConversationBusy,
            CreateAgentRunRefusal::SkillSelectionUnavailable,
            CreateAgentRunRefusal::AssistanceUnavailable,
        ]
    );
    assert_eq!(counts(&admin, &scope).await, before);
}

/// The rows of the Conversation, its Memory settings, and each of its Runs.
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

/// A branch at a Run that is not the newest copies no row; a retry makes no Conversation.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_branch_is_a_new_conversation_after_its_run_and_copies_or_changes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let lead = 0xeb4;
    let prefix = |index: u16| lead_prefix(lead, index);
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

/// A version of the first Run of a branch closes the changes of its turn, not a change of X.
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
