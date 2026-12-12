//! Author Undo of an Acceptance of a Proposal with a removal Operation (ADR 0116), and the
//! Derived Proposal that the Undo places.

use serde_json::{Value, json};
use storyos_application::{ProjectScope, ProposalReader};
use storyos_core::{
    PROSE_CHANGE_TEXT,
    ProposalOperationKind::{Removal, Replacement},
    SECOND_PROSE_CHANGE_TEXT, TransitionOutcome,
};

use super::removal_tests::{
    REMOVE_LAST, Selection, accept, chapter, chapter_head, proposed, read, texts,
};
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, SENTENCES};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::advance_chapter_head;
use crate::shared_tests::command_sequence_proposal_undo_chain::undo_call;
use crate::shared_tests::command_sequence_support::{run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::undo;
use crate::statement_cache::Client;

/// Each Proposal of the Project in order: its kind, the closure of its current Revision, and the
/// kind and resolution of each Operation.
async fn proposals(admin: &Client, scope: &ProjectScope) -> Value {
    let row = admin
        .query_one(
            "SELECT COALESCE(jsonb_agg(jsonb_build_array(proposal.kind, revision.closure,
                      (SELECT jsonb_agg(jsonb_build_array(operation.operation_kind,
                                                          operation.resolution)
                                        ORDER BY operation.operation_id)
                         FROM storyos.proposal_operations AS operation
                        WHERE operation.proposal_id = proposal.proposal_id))
                    ORDER BY proposal.proposal_id), '[]')::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON revision.revision_id = head.current_revision_id
              WHERE proposal.project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    serde_json::from_str(row.get(/*idx*/ 0)).unwrap()
}

/// The Author Undo cases of ADR 0116 (decisions 8, 15, and 16 of #2215). Each case gives the
/// outcome of the Undo, the Chapter after it, and each Proposal of the Project.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_of_an_acceptance_with_a_removal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut readers = Vec::new();
    for (lead, script, case, suffix) in [
        (0x520, REMOVE_LAST, "own", 0x3130),
        (0x528, " SCRIPT:remove_locations", "all", 0x3138),
        (0x530, REMOVE_LAST, "lineage", 0x3140),
        (0x5c8, REMOVE_LAST, "moved", 0x3170),
        (0xaa0, REMOVE_LAST, "earlier", 0x3148),
        (0xb88, REMOVE_LAST, "earlier_moved", 0x3178),
        (
            0xb98,
            " SCRIPT:remove_first_location",
            "placement_gone",
            0x3180,
        ),
        (0xf18, REMOVE_LAST, "derived", 0x3188),
        (0xac8, REMOVE_LAST, "reserved", 0x3190),
        (0xaa8, REMOVE_LAST, "main", 0x3158),
    ] {
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, script).await;
        fixture.source_run = run_id;
        let first = match case {
            "earlier" | "earlier_moved" | "derived" => Selection::Removals,
            "placement_gone" | "main" => Selection::One(0),
            _ => Selection::Each,
        };
        assert!(accept(&store, &admin, &fixture, &proposal_id, first, suffix).await);
        let accepted = chapter(&store, &fixture).await;
        if case.starts_with("earlier") || case == "placement_gone" {
            let later = Selection::One(1);
            assert!(accept(&store, &admin, &fixture, &proposal_id, later, suffix + 1).await);
        }
        let session = fixture.writer().0;
        let mut head = chapter_head(&admin, &fixture.chapter_id).await;
        fixture.expect_head(head.clone());
        match case {
            "lineage" => {
                fixture.edit_chapter(&store, 2, "Still, ").await;
                let edited = chapter_head(&admin, &fixture.chapter_id).await;
                let call = undo_call(
                    &store,
                    &admin,
                    &fixture.scope,
                    session.as_ref(),
                    &edited,
                    suffix + 3,
                );
                undo(&store, &call.await).await.unwrap();
                head = chapter_head(&admin, &fixture.chapter_id).await;
            }
            "moved" | "earlier_moved" | "placement_gone" => {
                let edited: Vec<_> = (accepted.iter().enumerate())
                    .map(|(index, _)| {
                        (
                            fixture
                                .block(index + usize::from(case == "placement_gone"))
                                .to_owned(),
                            "Later.".to_owned(),
                        )
                    })
                    .collect();
                head = advance_chapter_head(&admin, &head, &edited).await;
            }
            "derived" => {
                // As `a_drifted_acceptance_undo_places_a_derived_or_a_reversal_proposal`: a
                // closed lineage of the Proposal derives a new Proposal.
                let closed = format!(
                    "UPDATE storyos.proposal_revisions SET closure = 'withdrawn'
                      WHERE proposal_id = '{proposal_id}'::uuid"
                );
                run_without_foreign_keys(&admin, &closed).await;
            }
            "reserved" => {
                fixture.run(&store, &admin, 2, REVISE, Vec::new()).await;
            }
            _ => {}
        }
        let call = undo_call(
            &store,
            &admin,
            &fixture.scope,
            session.as_ref(),
            &head,
            suffix + 2,
        );
        let outcome = match undo(&store, &call.await).await.unwrap().outcome {
            TransitionOutcome::Applied(_) => "Applied".to_owned(),
            other => format!("{other:?}"),
        };
        observed.push((
            case,
            outcome,
            chapter(&store, &fixture).await,
            proposals(&admin, &fixture.scope).await,
        ));
        if case == "own" {
            // The readers of a reopened removal Operation see it as before the Acceptance.
            fixture.expect_head(chapter_head(&admin, &fixture.chapter_id).await);
            let removal = fixture.candidates(&admin).await[3].clone();
            let prefix = CandidateChange::Prefix("Still, ");
            let edit = (fixture.candidate_edit(&store, &admin, &removal, 3, prefix)).await;
            let effect = store.apply_author_edit(&edit).await.unwrap().effect;
            let again = accept(
                &store,
                &admin,
                &fixture,
                &proposal_id,
                Selection::Each,
                suffix + 4,
            )
            .await;
            readers.push((
                format!("{effect:?}"),
                again,
                chapter(&store, &fixture).await == accepted,
            ));
        }
    }

    let sentences = |indices: [usize; 3]| texts(&indices.map(|index| (index, SENTENCES[index])));
    let all = texts(&[0, 1, 2, 3].map(|index| (index, SENTENCES[index])));
    let later = |first: usize| texts(&[first, first + 1, first + 2].map(|index| (index, "Later.")));
    let (r, x, p, a) = ("replacement", "removal", "pending", "applied");
    let edit = |closure: &str, operations: Value| json!(["block_edit", closure, operations]);
    let reopened = json!([edit("open", json!([[r, p], [r, p], [r, p], [x, p]]))]);
    let (applied, unavailable) = ("Applied", "Refused(SourceUnavailable)");
    let expected = [
        ("own", applied, all.clone(), reopened.clone()),
        (
            "all",
            applied,
            all.clone(),
            json!([edit("open", json!([[x, p], [x, p], [x, p], [x, p]]))]),
        ),
        ("lineage", applied, all.clone(), reopened.clone()),
        (
            "moved",
            unavailable,
            later(0),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
        (
            "earlier",
            applied,
            sentences([0, 1, 2]),
            json!([edit("open", json!([[r, p], [r, p], [r, p], [x, a]]))]),
        ),
        (
            "earlier_moved",
            applied,
            later(0),
            json!([
                edit("open", json!([[r, p], [r, a], [r, p], [x, a]])),
                ["reversal", "open", [[r, p]]]
            ]),
        ),
        (
            "placement_gone",
            unavailable,
            later(1),
            json!([edit("open", json!([[x, a], [r, a], [r, p], [r, p]]))]),
        ),
        (
            "derived",
            applied,
            all.clone(),
            json!([
                edit("withdrawn", json!([[r, p], [r, p], [r, p], [x, a]])),
                edit("open", json!([[x, p]]))
            ]),
        ),
        (
            "reserved",
            applied,
            all.clone(),
            json!([
                edit("open", json!([[r, a], [r, a], [r, a], [x, a]])),
                edit("open", json!([[r, p], [r, p], [r, p]]))
            ]),
        ),
        ("main", applied, all, reopened),
    ]
    .map(|(case, outcome, chapter, proposals)| (case, outcome.to_owned(), chapter, proposals));
    assert_eq!(observed, expected);
    // After the Undo, the reopened removal is no candidate to edit, and its second Acceptance
    // removes the Block again.
    assert_eq!(
        readers,
        [("Refused { reason: TargetMismatch }".to_owned(), true, true)]
    );
}

/// Author Undo of the current Acceptance on `head`, and the Chapter Head after it.
async fn undo_on(
    store: &crate::PostgresProjectReader,
    admin: &Client,
    fixture: &crate::shared_tests::agent_run_propose_edit_revise::Fixture,
    head: &str,
    suffix: u16,
) -> String {
    let session = fixture.writer().0;
    let call = undo_call(store, admin, &fixture.scope, session.as_ref(), head, suffix);
    let outcome = undo(store, &call.await).await.unwrap().outcome;
    assert!(
        matches!(outcome, TransitionOutcome::Applied(_)),
        "{outcome:?}"
    );
    chapter_head(admin, &fixture.chapter_id).await
}

/// The newest Proposal of the Project.
async fn newest_proposal(admin: &Client, scope: &ProjectScope) -> String {
    admin
        .query_one(
            "SELECT proposal_id::text FROM storyos.proposals
              WHERE project_id = $1::text::uuid ORDER BY proposal_id DESC LIMIT 1",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// A Derived Proposal of an ordered Proposal keeps the order only among its own Operations, so
/// the author can accept it. Its placement is the Block of its first Operation, and its candidate
/// text is the candidate of that Operation.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_derived_proposal_of_an_ordered_proposal_can_be_accepted() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, script, case, suffix) in [
        (0xb08, "", "replacement", 0x31a0),
        (0xb28, REMOVE_LAST, "removal", 0x31b0),
    ] {
        let script = format!(" Keep them in order.{script}");
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, &script).await;
        fixture.source_run = run_id;
        // The first Acceptance applies the Operations before the last one of the Derived
        // Proposal, and a closed lineage of the Proposal derives a new Proposal (as
        // `a_drifted_acceptance_undo_places_a_derived_or_a_reversal_proposal`).
        let last = if case == "replacement" { 1 } else { 3 };
        let (before, one) = (Selection::Before(last), Selection::One(last));
        assert!(accept(&store, &admin, &fixture, &proposal_id, before, suffix).await);
        assert!(accept(&store, &admin, &fixture, &proposal_id, one, suffix + 1).await);
        let head = chapter_head(&admin, &fixture.chapter_id).await;
        let closed = format!(
            "UPDATE storyos.proposal_revisions SET closure = 'withdrawn'
              WHERE proposal_id = '{proposal_id}'::uuid"
        );
        run_without_foreign_keys(&admin, &closed).await;
        undo_on(&store, &admin, &fixture, &head, suffix + 2).await;
        let derived = newest_proposal(&admin, &fixture.scope).await;
        let record = store
            .read_proposal(&fixture.scope, &derived)
            .await
            .unwrap()
            .unwrap();
        let operations = read(&store, &fixture, &derived).await.1;
        let placement = (
            super::removal_tests::index(&fixture, &record.manuscript_block_id),
            record.candidate_text,
            record.operation_id == record.operations[0].operation_id,
        );
        let applied = accept(
            &store,
            &admin,
            &fixture,
            &derived,
            Selection::Each,
            suffix + 10,
        )
        .await;
        observed.push((
            case,
            operations,
            placement,
            applied,
            chapter(&store, &fixture).await,
        ));
    }

    let (first, second) = (PROSE_CHANGE_TEXT, SECOND_PROSE_CHANGE_TEXT);
    let pending = "pending".to_owned();
    let (one, three) = (Some(1), Some(3));
    let expected = [
        (
            "replacement",
            vec![(Replacement, one, second.to_owned(), pending.clone())],
            (one, second.to_owned(), true),
            true,
            texts(&[
                (0, first),
                (1, second),
                (2, SENTENCES[2]),
                (3, SENTENCES[3]),
            ]),
        ),
        (
            "removal",
            vec![(Removal, three, String::new(), pending)],
            (three, String::new(), true),
            true,
            texts(&[(0, first), (1, second), (2, second)]),
        ),
    ];
    assert_eq!(observed, expected);
}
