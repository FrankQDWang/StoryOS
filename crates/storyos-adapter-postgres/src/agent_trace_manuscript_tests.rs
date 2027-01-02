//! The evidence of a Run with real PostgreSQL and the fake model of the tool loop profile. Chapter A
//! has "Rain." and "Wind.", and Fog has "Fog came." and "Fog left.". Test prefix leads `e7`, `d2`, `0f`,
//! `ef`, `fa`, `fd`, `cb`, `85`, and `be`. The next Run of a Conversation has the larger prefix.

use serde_json::json;
use storyos_application::{CacheSetting, CacheUse, RunPlace};
use storyos_core::{BatchEvidence, GivenText, OpeningText, ProposalSelectionIntent};

use super::*;
use crate::agent_run_observation::encode_usage;
use crate::provider_evidence::{encode_cache_setting, encode_cache_use};
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle, steering};
use crate::shared_tests::agent_run_submit_research::research_project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::{run_without_foreign_keys, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::open_blocks::Fixture;
use crate::shared_tests::research_source::SEARCH_TEXT;

const NOTHING: GivenText = GivenText {
    new: 0,
    overlap_in_batch: 0,
    repeat_of_opening: 0,
    repeat_of_earlier_call: 0,
    repeat_of_earlier_run: 0,
    reread: 0,
};

async fn evidence_of(
    store: &PostgresProjectReader,
    fixture: &Fixture,
    run_id: &str,
) -> AgentTraceManuscript {
    (store.agent_trace_manuscript(&fixture.scope, run_id).await)
        .unwrap()
        .expect("the evidence of the Run")
}

/// Criteria 1 and 2: each call names the response that made it and the request that had its result, and
/// each batch counts new text, overlap, and repeats. The next Run of the Conversation counts the text of
/// this Run as a repeat.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_evidence_follows_each_read_to_its_request_and_counts_the_repeats() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "e73", 0xe750).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = format!(
        "SCRIPT:read_chapter 2:1-1;2,2;9\nSCRIPT:propose_block {}",
        fog[1]
    );
    let first = fixture.run(&store, "e76", &message).await;
    complete(&store, &admin, &fixture.scope, &first).await;
    let next = admitted(
        &store,
        &fixture.scope,
        &fixture.chapter_a,
        "e77",
        "SCRIPT:read_chapter 1,2",
        conversation_of("e76"),
    )
    .await;
    complete(&store, &admin, &fixture.scope, &next).await;

    let run = evidence_of(&store, &fixture, &first).await;
    let a_head = read_head(&admin, &fixture.chapter_a).await.revision_id;
    let fog_head = read_head(&admin, &fixture.fog).await.revision_id;
    assert_eq!(
        run.scope,
        AgentTraceScope {
            manuscript: "project",
            current_chapter: Some((fixture.chapter_a.clone(), a_head.clone())),
        }
    );
    let opening = OpeningText {
        decision_position: 0,
        chapter_id: fixture.chapter_a.clone(),
        revision_id: a_head,
        blocks: 2,
        chars: 10,
    };
    assert_eq!(run.evidence.opening, [opening]);
    let calls: Vec<_> = (run.calls.iter())
        .map(|call| {
            let delivery = call.delivery.as_ref().expect("the request with the result");
            assert_ne!(
                delivery.attempt_id.as_deref(),
                Some(call.attempt_id.as_str())
            );
            assert_eq!(delivery.state, AgentTraceRequestState::Sent);
            (
                call.position,
                call.call_position,
                call.state,
                call.refusal.as_deref(),
                call.omission_record,
                delivery.position,
            )
        })
        .collect();
    let (settled, refused) = (ToolCallState::Settled, ToolCallState::Refused);
    let not_found = storyos_core::ChapterReadRefusal::NotFound.label();
    assert_eq!(
        calls,
        [
            (0, 0, settled, None, true, 1),
            (1, 0, settled, None, true, 2),
            (1, 1, settled, None, true, 2),
            (2, 0, refused, Some(not_found), false, 3),
        ]
    );
    let batch = |decision_position, calls, given| BatchEvidence {
        decision_position,
        calls,
        given,
    };
    assert_eq!(
        run.evidence.batches,
        [
            batch(0, 1, GivenText { new: 9, ..NOTHING }),
            batch(
                1,
                2,
                GivenText {
                    new: 9,
                    overlap_in_batch: 9,
                    repeat_of_earlier_call: 18,
                    reread: 27,
                    ..NOTHING
                }
            ),
            batch(2, 1, NOTHING),
        ]
    );
    let [draft] = &run.drafts[..] else {
        panic!("{:?}", run.drafts);
    };
    assert_eq!(
        (
            draft.position,
            &draft.base_revision_id,
            draft.block,
            draft.proposal_id.is_some()
        ),
        (3, &fog_head, Some(2), true)
    );
    assert_eq!((run.model_turns, run.continued_runs), (4, 0));
    let (change, answer) = (run.first_paragraph.change_us, run.first_paragraph.answer_us);
    assert!(change.is_some_and(|change| change > 0) && answer >= change);
    assert_eq!(
        (run.usage.model_requests, run.usage.unknown_requests),
        (4, 4)
    );

    // A Run from before the Host Tool `propose_edit` has the locations in its Decision, and no call.
    let stored = (admin.execute(
        "UPDATE storyos.model_attempts
            SET payload = jsonb_set(payload, '{decision,locations}', payload #> '{proposed_edit,locations}')
                          - 'proposed_edit'
          WHERE run_id = $1::text::uuid AND payload ? 'proposed_edit'",
        &[&first],
    ))
    .await
    .unwrap();
    assert_eq!(stored, 1);
    let earlier_form = AgentTraceDraft {
        tool_call_id: None,
        ..draft.clone()
    };
    assert_eq!(
        evidence_of(&store, &fixture, &first).await.drafts,
        [earlier_form]
    );

    let run = evidence_of(&store, &fixture, &next).await;
    assert_eq!(run.continued_runs, 1);
    let given = GivenText {
        repeat_of_opening: 10,
        repeat_of_earlier_run: 18,
        reread: 28,
        ..NOTHING
    };
    assert_eq!(run.evidence.batches, [batch(0, 2, given)]);

    // The next Run does not get the result of a read beside the `finish` call of this Run.
    let message =
        r#"SCRIPT:refuse read_chapter {"chapter":2,"first_block":null,"last_block":null}"#;
    let beside = fixture.run(&store, "e78", message).await;
    complete(&store, &admin, &fixture.scope, &beside).await;
    let after = admitted(
        &store,
        &fixture.scope,
        &fixture.chapter_a,
        "e79",
        "SCRIPT:read_chapter 2",
        conversation_of("e78"),
    )
    .await;
    complete(&store, &admin, &fixture.scope, &after).await;
    let batch_of_fog = [batch(0, 1, GivenText { new: 18, ..NOTHING })];
    for (run_id, continued_runs) in [(&beside, 0), (&after, 1)] {
        let run = evidence_of(&store, &fixture, run_id).await;
        assert_eq!(run.calls[0].state, settled);
        assert_eq!(
            (run.continued_runs, &run.evidence.batches[..]),
            (continued_runs, &batch_of_fog[..])
        );
    }
}

/// Criterion 1: a read whose Block is above the limit gives a part of it and leaves out the next Block,
/// and a later call goes on from it. A call from before the record does not say what it left out. The
/// time of the first change is of the one that opened.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_evidence_gives_the_cut_block_the_omitted_block_and_the_call_that_goes_on() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let limit = usize::try_from(storyos_core::CONTEXT_ITEM_TOKEN_LIMIT).unwrap();
    let long = "x".repeat(limit - 20);
    let sentences = [long.as_str(), "Wind."];
    let fixture = Fixture::with(&store, &admin, "d23", 0xd250, &sentences).await;
    let message = "SCRIPT:read_chapter 1;1:2-null";
    let run_id = fixture.run(&store, "d26", message).await;
    complete(&store, &admin, &fixture.scope, &run_id).await;

    let run = evidence_of(&store, &fixture, &run_id).await;
    let [first, second] = &run.evidence.calls[..] else {
        panic!("{:?}", run.evidence.calls);
    };
    let [cut] = &first.returned[..] else {
        panic!("{:?}", first.returned);
    };
    assert_eq!(
        (cut.block, cut.first_char, cut.block_chars),
        (1, 0, limit - 20)
    );
    assert!(cut.chars > 0 && cut.chars < cut.block_chars);
    let omitted: Vec<_> = (first.omitted.iter())
        .map(|omitted| (omitted.reason, &omitted.blocks[..]))
        .collect();
    assert_eq!(
        omitted,
        [(storyos_core::OmissionReason::ResultLimit, &[2][..])]
    );
    let expands: Vec<_> = (second.expands.iter())
        .map(|expansion| (&expansion.tool_call_id, &expansion.blocks[..]))
        .collect();
    assert_eq!(expands, [(&first.tool_call_id, &[2][..])]);
    let kept = |call: usize| {
        run.calls[call]
            .delivery
            .as_ref()
            .unwrap()
            .kept_result_tokens
    };
    // The read makes the cut, and the projection of the next request cuts nothing more.
    assert_eq!([kept(0), kept(1)], [None, None]);

    admin
        .execute(
            "UPDATE storyos.model_attempts SET payload = payload - 'unshown_blocks' - 'first_paragraph_at'
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let old = evidence_of(&store, &fixture, &run_id).await;
    assert!(old.calls.iter().all(|call| !call.omission_record));
    assert_eq!(old.first_paragraph, AgentTraceFirstParagraph::default());

    // The Host refuses the change of the first response, and the second one opens.
    let refused_once = fixture
        .run(
            &store,
            "d27",
            "Revise these passages in the narrator voice. SCRIPT:propose_refused_once",
        )
        .await;
    complete(&store, &admin, &fixture.scope, &refused_once).await;
    let run = evidence_of(&store, &fixture, &refused_once).await;
    let times: Vec<i64> = (admin.query(
        "SELECT (extract(epoch FROM (attempt.payload #>> '{first_paragraph_at,change}')::timestamptz)
                   * 1000000 - extract(epoch FROM receipt.created_at) * 1000000)::bigint
           FROM storyos.model_attempts AS attempt
           JOIN storyos.agent_runs AS run USING (owner_user_id, project_id, run_id)
           JOIN storyos.domain_receipts AS receipt
             ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                (run.owner_user_id, run.project_id, run.receipt_id)
          WHERE run.run_id = $1::text::uuid AND attempt.payload #> '{first_paragraph_at,change}' IS NOT NULL
          ORDER BY attempt.decision_position",
        &[&refused_once],
    ))
    .await
    .unwrap()
    .iter()
    .map(|row| row.get(/*idx*/ 0))
    .collect();
    let [_, opened] = times[..] else {
        panic!("{times:?}");
    };
    let opened_at: Vec<_> = (run.drafts.iter())
        .filter(|draft| draft.proposal_id.is_some())
        .map(|draft| draft.position)
        .collect();
    assert_eq!(opened_at, [1, 1]);
    assert_eq!(run.first_paragraph.change_us, Some(opened));

    // A request that did not leave is no model request and no model turn.
    let counts = |run: &AgentTraceManuscript| (run.model_turns, run.usage.model_requests);
    let (turns, requests) = counts(&run);
    admin
        .execute(
            "UPDATE storyos.model_attempts
                SET payload = payload || '{\"submission\": \"not_submitted\"}'::jsonb
              WHERE run_id = $1::text::uuid AND decision_position = 0",
            &[&refused_once],
        )
        .await
        .unwrap();
    let run = evidence_of(&store, &fixture, &refused_once).await;
    assert_eq!(run.requests[0].state, AgentTraceRequestState::NotSent);
    assert_eq!(counts(&run), (turns - 1, requests - 1));
}

/// The evidence reads the values that the store encodes for a usage and a cache use. The provider refuses the second request,
/// and the Host sends it again: the refused request has its usage, and the next one answers the position.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_evidence_reads_the_stored_usage_and_the_request_that_the_provider_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "cbb", 0xcbc0).await;
    let script = "SCRIPT:read_chapter 2\nSCRIPT:step-reference-expires";
    let run_id = fixture.run(&store, "cbd", script).await;
    complete(&store, &admin, &fixture.scope, &run_id).await;
    let attempts: Vec<(String, String)> = (admin.query(
        "SELECT attempt_role, model_attempt_id::text FROM storyos.model_attempts
          WHERE run_id = $1::text::uuid
          ORDER BY decision_position, attempt_role = 'rejected_create' DESC",
        &[&run_id],
    ))
    .await
    .unwrap()
    .iter()
    .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
    .collect();
    let [(_, first), (role, refused), (_, answered)] = &attempts[..] else {
        panic!("{attempts:?}");
    };
    assert_eq!(role, "rejected_create");
    let reported = ModelUsage::Reported {
        input_tokens: 100,
        output_tokens: 10,
    };
    let estimated = ModelUsage::Estimated {
        input_tokens: 7,
        output_tokens: 3,
    };
    let cached = CacheUse::Reported {
        cached_input_tokens: 40,
    };
    for (attempt_id, usage, cache_use) in [
        (first, reported, cached),
        (refused, estimated, CacheUse::Unknown),
    ] {
        let mut cache = encode_cache_setting(CacheSetting::DestinationDefault);
        cache["observed"] = encode_cache_use(cache_use);
        let record = json!({"usage": encode_usage(usage), "cache": cache}).to_string();
        admin
            .execute(
                "UPDATE storyos.model_attempts SET payload = payload || $2::text::jsonb
                  WHERE model_attempt_id = $1::text::uuid",
                &[attempt_id, &record],
            )
            .await
            .unwrap();
    }

    let run = evidence_of(&store, &fixture, &run_id).await;
    let tokens = |input, output| AgentTraceTokens {
        requests: 1,
        input,
        output,
    };
    assert_eq!(
        run.usage,
        AgentTraceUsage {
            model_requests: 3,
            reported: tokens(100, 10),
            cached_input: 40,
            cached_requests: 1,
            estimated: tokens(7, 3),
            unknown_requests: 1,
        }
    );
    let requests = |run: &AgentTraceManuscript| -> Vec<_> {
        (run.requests.iter())
            .map(|request| (request.attempt_id.clone(), request.state))
            .collect()
    };
    let (sent, refusal) = (
        AgentTraceRequestState::Sent,
        AgentTraceRequestState::Refused,
    );
    assert_eq!(
        requests(&run),
        [(Some(first.clone()), sent), (Some(answered.clone()), sent)]
    );

    // The Run stops before the second send.
    let statement =
        format!("DELETE FROM storyos.model_attempts WHERE model_attempt_id = '{answered}'");
    run_without_foreign_keys(&admin, &statement).await;
    let run = evidence_of(&store, &fixture, &run_id).await;
    assert_eq!(
        (requests(&run), run.model_turns),
        (
            vec![
                (Some(first.clone()), sent),
                (Some(refused.clone()), refusal)
            ],
            2
        )
    );
}

/// A Steering Input that comes before a request opens the next RunStep, and the position of that request sends nothing.
/// The evidence names the position whose request went out: for the opening text, and for the result of a read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_evidence_gives_a_text_to_the_position_whose_request_went_out() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "be9", 0xbea0).await;
    for (prefix, suffix, request, opening) in [("beb", 0xbed0, 1, 1), ("bec", 0xbed1, 2, 0)] {
        let run_id = fixture.run(&store, prefix, "SCRIPT:read_chapter 2").await;
        let text = "SCRIPT:read_chapter 2\nKeep the voice.";
        let input = steering(&store, &fixture.scope, suffix, &run_id, text, None).await;
        let author = AuthorAt::new(
            &store,
            Moment::BeforeRequest(request),
            AuthorAction::Steer(vec![input]),
        );
        settle(&store, &admin, &fixture.scope, &run_id, &author)
            .await
            .unwrap();

        let run = evidence_of(&store, &fixture, &run_id).await;
        let sent = AgentTraceRequestState::Sent;
        let [text] = &run.evidence.opening[..] else {
            panic!("{:?}", run.evidence.opening);
        };
        let read = run.calls[0]
            .delivery
            .as_ref()
            .expect("the request with the result");
        assert_eq!(
            (
                text.decision_position,
                read.position,
                read.state,
                run.model_turns
            ),
            (opening, 2, sent, run.requests.len()),
            "{request}"
        );
    }
}

/// Each citation of a research result names its claim and its source: a Source Snapshot, or a Source Gap.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_evidence_names_the_snapshot_and_the_gap_that_a_research_result_cites() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("85d").await;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for (prefix, tool, source, text, kind, ids) in [
        (
            "85e",
            "web_search",
            "$SOURCE",
            SEARCH_TEXT,
            "snapshot",
            "SELECT jsonb_agg(source_snapshot_id ORDER BY entry_position)::text FROM storyos.source_snapshots
              WHERE run_id = $1::text::uuid",
        ),
        (
            "85f",
            "web_fetch",
            "$GAP",
            "Error fetching https://example.org/c: CRAWL_NOT_FOUND",
            "gap",
            "SELECT jsonb_agg(source_gap_id ORDER BY gap_position)::text FROM storyos.source_gaps
              WHERE run_id = $1::text::uuid",
        ),
    ] {
        let arguments = json!({"summary": "The tides.", "claims": [
            {"text": "High water came at 10.42.", "citations": [source]},
            {"text": "Low water came at 4.10.", "citations": [source]},
        ]});
        let message = format!("SCRIPT:submit_research once {tool} {arguments}");
        let run_id = project.settle(prefix, &message, text).await;
        let evidence = (project
            .store
            .agent_trace_manuscript(&project.scope, &run_id)
            .await)
            .unwrap()
            .expect("the evidence of the Run");
        let sources = json_of(&project.admin, ids, &[&run_id]).await;
        let artifact: String = (project.admin.query_one(
            "SELECT research_artifact_id::text FROM storyos.research_artifacts
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        ))
        .await
        .unwrap()
        .get(/*idx*/ 0);
        expected.push([1, 2].map(|claim| AgentTraceResearchCitation {
            position: 1,
            research_artifact_id: artifact.clone(),
            claim,
            kind: kind.to_owned(),
            source_id: sources[0].as_str().unwrap().to_owned(),
        }));
        observed.push(evidence.research_citations);
    }
    assert_eq!(observed, expected);
}

#[test]
fn the_usage_keeps_reported_estimated_and_unknown_requests_apart() {
    let reported = ModelUsage::Reported {
        input_tokens: 100,
        output_tokens: 10,
    };
    let estimated = ModelUsage::Estimated {
        input_tokens: 7,
        output_tokens: 3,
    };
    let requests = [
        (reported, Some(40)),
        (reported, None),
        (estimated, None),
        (ModelUsage::Unknown, None),
    ];
    let tokens = |requests, input, output| AgentTraceTokens {
        requests,
        input,
        output,
    };
    assert_eq!(
        usage(&requests),
        AgentTraceUsage {
            model_requests: 4,
            reported: tokens(2, 200, 20),
            cached_input: 40,
            cached_requests: 1,
            estimated: tokens(1, 7, 3),
            unknown_requests: 1,
        }
    );
}

/// A new version of the answer, a rejection, and an Undo of an Acceptance keep the words of a draft out of
/// the manuscript text that a later Run gets. After the Undo the words are a waiting suggestion again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_words_of_a_discarded_draft_are_in_no_later_manuscript_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "0f3", 0xefa0).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let words = "Ravens took the harbour.";
    let draft = format!("SCRIPT:propose_text {} {words}", a[0]);
    let look = format!("SCRIPT:search_manuscript {words}\nSCRIPT:read_chapter 1");
    let complete = async |run_id: String| {
        complete(&store, &admin, &fixture.scope, &run_id).await;
        run_id
    };
    let next = async |prefix: &str, message: &str, place| {
        let admission = Admission {
            message,
            conversation: conversation_of("efb"),
            place,
            ..Default::default()
        };
        let chapter_id = &fixture.chapter_a;
        complete((admission.admit(&store, &fixture.scope, chapter_id, prefix)).await).await
    };
    // The characters of the Chapter in the request, the Blocks that the search found, the characters that
    // the read gave, and the waiting suggestions.
    let looked = async |prefix: &str, place| {
        let run_id = next(prefix, &look, place).await;
        let evidence = evidence_of(&store, &fixture, &run_id).await.evidence;
        let [search, read] = &evidence.calls[..] else {
            panic!("{:?}", evidence.calls);
        };
        let suggestions = json_of(
            &admin,
            "SELECT jsonb_path_query_array(payload,
                      '$.operation_requirement.open_candidates[*].candidate_text')::text
               FROM storyos.operation_requirements
              WHERE run_id = $1::text::uuid AND decision_position = 0
                AND requirement_role = 'primary'",
            &[&run_id],
        )
        .await;
        let given: usize = read.returned.iter().map(|span| span.chars).sum();
        (
            evidence.opening[0].chars,
            search.returned.len(),
            given,
            suggestions,
        )
    };
    let first = complete(fixture.run(&store, "efb", &draft).await).await;
    let version = looked("efc", RunPlace::VersionOf { run_id: first }).await;
    let rejected = next("efd", &draft, RunPlace::AfterNewest).await;
    let reject = (fixture.decision(
        &store,
        &admin,
        &rejected,
        ProposalSelectionIntent::Reject,
        0xefa6,
    ))
    .await;
    fixture.act(&store, reject).await;
    let rejection = looked("efe", RunPlace::AfterNewest).await;
    let accepted = next("eff", &draft, RunPlace::AfterNewest).await;
    let accept = (fixture.decision(
        &store,
        &admin,
        &accepted,
        ProposalSelectionIntent::Accept,
        0xefa7,
    ))
    .await;
    fixture.act(&store, accept).await;
    let acceptance = looked("fa3", RunPlace::AfterNewest).await;
    let undo = AuthorAction::Undo {
        scope: fixture.scope.clone(),
        editor_session_id: fixture.session.clone(),
        suffix: 0xef90,
    };
    fixture.act(&store, undo).await;
    let undone = looked("fd0", RunPlace::AfterNewest).await;

    assert_eq!(
        [version, rejection, acceptance, undone],
        [
            (10, 0, 10, json!([])),
            (10, 0, 10, json!([])),
            (29, 1, 29, json!([])),
            (10, 0, 10, json!([words])),
        ]
    );
}
