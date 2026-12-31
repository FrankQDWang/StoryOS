use super::sequence_rows::SEQUENCE_KINDS;
use storyos_application::{
    AcceptProposalInput, CreateChapterInput, CreateVolumeInput, DeleteChapterInput,
    DeleteMemoryEntryInput, DeleteVolumeInput, RejectProposalOperationsInput,
    RestoreManuscriptObjectInput, SetCurrentChapterInput, UpdateChapterInput,
    UpdateMemoryEntryInput, UpdateProjectAssistanceInput, UpdateProjectInput,
    UpdateProjectInstructionInput, UpdateVolumeInput, WithdrawProposalInput,
};
use storyos_application::{
    CancelAgentRunInput, ChapterId, EditorSessionId, PauseAgentRunInput, VolumeId,
};
use storyos_contracts::CommandKind;
use storyos_core::{AssistanceAvailability, CreateChapterPlacement};
use uuid::Uuid;

use crate::PostgresProjectReader;

use crate::shared_tests::agent_run_propose_replacement::{
    BOAT, CHOOSE_REPLACEMENT_PLACE, REFUSE_REPLACEMENT, choose_replacement_place,
    refuse_replacement, stored_suggestion,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal, acceptance_rows,
};
use crate::shared_tests::command_sequence_agent_run::{
    CANCEL_AGENT_RUN, CREATE_AGENT_RUN, PAUSE_AGENT_RUN, cancel_agent_run, create_agent_run,
    create_agent_run_call, park_run, pause_agent_run, seed_run,
};
use crate::shared_tests::command_sequence_memory_entry::{
    DELETE_MEMORY_ENTRY, UPDATE_MEMORY_ENTRY, seed_entry_of_type, seed_memory_entry,
};
use crate::shared_tests::command_sequence_project_session::{
    UPDATE_PROJECT, UPDATE_PROJECT_ASSISTANCE, UPDATE_PROJECT_INSTRUCTION,
};
use crate::shared_tests::command_sequence_proposal_decision::{
    REJECT_PROPOSAL_OPERATIONS, WITHDRAW_PROPOSAL, move_head_away, pending_proposal,
    reject_proposal_operations, withdraw_proposal, withdrawable_proposal,
};
use crate::shared_tests::command_sequence_replace::{
    NEW_NAME, OLD_NAME, REPLACE_ALL_MATCHES, named_manuscript, replace_all_matches, replacement,
    write_first_block,
};
use crate::shared_tests::command_sequence_replay::move_to_earlier_base;
use crate::shared_tests::command_sequence_steer_agent_run::{
    STEER_AGENT_RUN, steer_agent_run, steering,
};
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, CREATE_VOLUME, DELETE_CHAPTER, DELETE_VOLUME, RESTORE_MANUSCRIPT_OBJECT,
    SET_CURRENT_CHAPTER, UPDATE_CHAPTER, UPDATE_VOLUME, create_chapter, create_volume,
    delete_chapter, delete_volume, new_chapter, new_volume, restore_manuscript_object,
    restore_manuscript_object_call, update_chapter, update_volume,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, SequenceError, issued, replayed_outcome, seed_project, stores, two_chapter_writer,
    with_new_request_ids,
};
use crate::shared_tests::delete_memory_entry::delete;
use crate::shared_tests::test_leads::block_suffix;

const MISSING_VOLUME: &str = "018f0000-0000-7001-8000-00000000ffff";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_outcome_replays_its_first_settlement_and_writes_only_its_profile_records() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let missing_volume = VolumeId::new(MISSING_VOLUME);
    let missing_chapter = ChapterId::new(MISSING_VOLUME);
    let mut observed = Vec::new();

    let scope = seed_project(&store, "5d00").await;
    for (suffix, title, expected_tree_revision) in [
        (0x5d01, "Volume", 1),
        (0x5d02, "Volume", 1),
        (0x5d03, "", 2),
    ] {
        let input = CreateVolumeInput {
            volume_id: None,
            title: title.to_owned(),
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &CREATE_VOLUME, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, create_volume).await;
        observed.push((CREATE_VOLUME.kind, outcome));
    }

    let scope = seed_project(&store, "5d10").await;
    let volume = new_volume(
        &store, &scope, /*suffix*/ 0x5d11, /*expected_tree_revision*/ 1,
    )
    .await;
    for (suffix, volume_id, expected_tree_revision) in [
        (0x5d12, &volume, 2),
        (0x5d13, &volume, 3),
        (0x5d14, &volume, 2),
        (0x5d15, &missing_volume, 3),
    ] {
        let input = UpdateVolumeInput {
            volume_id: volume_id.clone(),
            title: "Renamed".to_owned(),
            order: 1,
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &UPDATE_VOLUME, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, update_volume).await;
        observed.push((UPDATE_VOLUME.kind, outcome));
    }

    let scope = seed_project(&store, "5d20").await;
    let volume = new_volume(
        &store, &scope, /*suffix*/ 0x5d21, /*expected_tree_revision*/ 1,
    )
    .await;
    for (suffix, volume_id, expected_tree_revision) in [
        (0x5d22, &volume, 2),
        (0x5d23, &volume, 3),
        (0x5d24, &volume, 2),
        (0x5d25, &missing_volume, 3),
    ] {
        let input = DeleteVolumeInput {
            volume_id: volume_id.clone(),
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &DELETE_VOLUME, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, delete_volume).await;
        observed.push((DELETE_VOLUME.kind, outcome));
    }

    let scope = seed_project(&store, "5d30").await;
    let volume = new_volume(
        &store, &scope, /*suffix*/ 0x5d31, /*expected_tree_revision*/ 1,
    )
    .await;
    for (suffix, volume_id, expected_tree_revision) in [
        (0x5d32, &volume, 2),
        (0x5d33, &volume, 2),
        (0x5d34, &missing_volume, 3),
    ] {
        let input = CreateChapterInput {
            identity: None,
            volume_id: volume_id.as_ref().to_owned(),
            title: "Chapter".to_owned(),
            placement: CreateChapterPlacement::Append,
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &CREATE_CHAPTER, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, create_chapter).await;
        observed.push((CREATE_CHAPTER.kind, outcome));
    }

    let scope = seed_project(&store, "5d40").await;
    let volume = new_volume(
        &store, &scope, /*suffix*/ 0x5d41, /*expected_tree_revision*/ 1,
    )
    .await;
    let chapter = new_chapter(
        &store, &scope, /*suffix*/ 0x5d42, &volume, /*expected_tree_revision*/ 2,
    )
    .await;
    for (suffix, chapter_id, expected_tree_revision) in [
        (0x5d43, &chapter, 3),
        (0x5d44, &chapter, 4),
        (0x5d45, &chapter, 3),
        (0x5d46, &missing_chapter, 4),
    ] {
        let input = UpdateChapterInput {
            volume_id: None,
            chapter_id: chapter_id.clone(),
            title: "Renamed".to_owned(),
            order: 1,
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &UPDATE_CHAPTER, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, update_chapter).await;
        observed.push((UPDATE_CHAPTER.kind, outcome));
    }

    let scope = seed_project(&store, "5d50").await;
    let volume = new_volume(
        &store, &scope, /*suffix*/ 0x5d51, /*expected_tree_revision*/ 1,
    )
    .await;
    new_chapter(
        &store, &scope, /*suffix*/ 0x5d52, &volume, /*expected_tree_revision*/ 2,
    )
    .await;
    let chapter = new_chapter(
        &store, &scope, /*suffix*/ 0x5d53, &volume, /*expected_tree_revision*/ 3,
    )
    .await;
    for (suffix, chapter_id, expected_tree_revision) in [
        (0x5d54, &chapter, 4),
        (0x5d55, &chapter, 5),
        (0x5d56, &chapter, 4),
        (0x5d57, &missing_chapter, 5),
    ] {
        let input = DeleteChapterInput {
            chapter_id: chapter_id.clone(),
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &DELETE_CHAPTER, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, delete_chapter).await;
        observed.push((DELETE_CHAPTER.kind, outcome));
    }

    let scope = seed_project(&store, "5d60").await;
    for (suffix, title, expected_revision) in [
        (0x5d61, "Renamed", 1),
        (0x5d62, "Renamed", 2),
        (0x5d63, "Other", 1),
    ] {
        let input = UpdateProjectInput {
            title: title.to_owned(),
            expected_revision,
            listing: None,
            paragraph_first_line: None,
        };
        let call = issued(&store, &scope, suffix, &UPDATE_PROJECT, input).await;
        let outcome = replayed_outcome(
            &store,
            &admin,
            &call,
            async |store: &PostgresProjectReader, call: &CommandCall<UpdateProjectInput>| {
                store.update_project(&call.envelope, &call.input).await
            },
        )
        .await;
        observed.push((UPDATE_PROJECT.kind, outcome));
    }

    let (scope, chapter_a, chapter_b, revision_b, editor_session_id) =
        two_chapter_writer(&store, /*base*/ 0x5d80).await;
    for (suffix, chapter_id, expected_current_chapter_id) in [
        (0x5d89, &chapter_b, &chapter_a),
        (0x5d8a, &chapter_b, &chapter_b),
        (0x5d8b, &chapter_a, &chapter_a),
        (0x5d8c, &MISSING_VOLUME.to_owned(), &chapter_b),
    ] {
        let input = SetCurrentChapterInput {
            editor_session_id: EditorSessionId::new(editor_session_id.clone()),
            chapter_id: chapter_id.clone(),
            expected_current_chapter_id: expected_current_chapter_id.clone(),
            expected_target_revision_id: revision_b.clone(),
        };
        let call = issued(&store, &scope, suffix, &SET_CURRENT_CHAPTER, input).await;
        let outcome = replayed_outcome(
            &store,
            &admin,
            &call,
            async |store: &PostgresProjectReader, call: &CommandCall<SetCurrentChapterInput>| {
                store.set_current_chapter(&call.envelope, &call.input).await
            },
        )
        .await;
        observed.push((SET_CURRENT_CHAPTER.kind, outcome));
    }

    let scope = seed_project(&store, "5d90").await;
    for (suffix, availability, expected_revision) in [
        (0x5d91, AssistanceAvailability::Available, 0),
        (0x5d92, AssistanceAvailability::Available, 1),
        (0x5d93, AssistanceAvailability::Unavailable, 0),
        (0x5d94, AssistanceAvailability::Unavailable, 1),
    ] {
        let input = UpdateProjectAssistanceInput {
            availability,
            expected_revision,
            destination: Some(storyos_core::DeploymentDestination::HostFakeToolLoop),
        };
        let call = issued(&store, &scope, suffix, &UPDATE_PROJECT_ASSISTANCE, input).await;
        let outcome = replayed_outcome(
            &store,
            &admin,
            &call,
            async |store: &PostgresProjectReader,
                   call: &CommandCall<UpdateProjectAssistanceInput>| {
                store
                    .update_project_assistance(&call.envelope, &call.input)
                    .await
            },
        )
        .await;
        observed.push((UPDATE_PROJECT_ASSISTANCE.kind, outcome));
    }

    let scope = seed_project(&store, "ef40").await;
    for (suffix, text, expected_revision) in [
        (0xef41, "Write in the past tense.", 0),
        (0xef42, "Write in the past tense.", 1),
        (0xef43, "A stale text.", 0),
        (0xef44, "", 1),
    ] {
        let input = UpdateProjectInstructionInput {
            text: text.to_owned(),
            expected_revision,
        };
        let call = issued(&store, &scope, suffix, &UPDATE_PROJECT_INSTRUCTION, input).await;
        let outcome = replayed_outcome(
            &store,
            &admin,
            &call,
            async |store: &PostgresProjectReader,
                   call: &CommandCall<UpdateProjectInstructionInput>| {
                store
                    .update_project_instruction(&call.envelope, &call.input)
                    .await
                    .map_err(SequenceError::sequence)
            },
        )
        .await;
        observed.push((UPDATE_PROJECT_INSTRUCTION.kind, outcome));
    }

    // A delete of a changed entry, the applied delete, and a delete of the deleted entry.
    let scope = seed_project(&store, "ad40").await;
    let memory_entry_id = seed_memory_entry(&admin, &scope).await;
    for (suffix, expected_version) in [(0xad41, 2), (0xad42, 1), (0xad43, 1)] {
        let input = DeleteMemoryEntryInput {
            memory_entry_id: memory_entry_id.clone(),
            expected_version,
        };
        let call = issued(&store, &scope, suffix, &DELETE_MEMORY_ENTRY, input).await;
        let outcome = replayed_outcome(
            &store,
            &admin,
            &call,
            async |store: &PostgresProjectReader, call: &CommandCall<DeleteMemoryEntryInput>| {
                store
                    .delete_memory_entry(&call.envelope, &call.input)
                    .await
                    .map_err(SequenceError::sequence)
            },
        )
        .await;
        observed.push((DELETE_MEMORY_ENTRY.kind, outcome));
    }

    // A change of a changed entry, the applied change, the same change again, and a change of the
    // entry after its delete.
    let scope = seed_project(&store, "ae70").await;
    let memory_entry_id = seed_entry_of_type(&admin, &scope, "other").await;
    for (suffix, expected_version) in [(0xae71, 2), (0xae72, 1), (0xae73, 2), (0xae75, 3)] {
        if suffix == 0xae75 {
            let deleted = delete(&store, &scope, 0xae74, &memory_entry_id, 2).await;
            assert!(deleted.is_ok(), "{deleted:?}");
        }
        let input = UpdateMemoryEntryInput {
            memory_entry_id: memory_entry_id.clone(),
            expected_version,
            title: "渡口".to_owned(),
            text: "渡口在桥的上游。".to_owned(),
        };
        let call = issued(&store, &scope, suffix, &UPDATE_MEMORY_ENTRY, input).await;
        let outcome = replayed_outcome(
            &store,
            &admin,
            &call,
            async |store: &PostgresProjectReader, call: &CommandCall<UpdateMemoryEntryInput>| {
                store
                    .update_memory_entry(&call.envelope, &call.input)
                    .await
                    .map_err(SequenceError::sequence)
            },
        )
        .await;
        observed.push((UPDATE_MEMORY_ENTRY.kind, outcome));
    }

    let mut rejection_records = Vec::new();
    let (scope, pending) = pending_proposal(&store, &admin, /*base*/ 0x7b00).await;
    let stale = RejectProposalOperationsInput {
        proposal_revision_id: Uuid::now_v7().to_string(),
        ..pending.clone()
    };
    let (changed_scope, changed) = pending_proposal(&store, &admin, /*base*/ 0x7b10).await;
    move_head_away(
        &admin,
        &changed_scope,
        &changed.expected_authoritative_revision_id,
    )
    .await;
    for (scope, suffix, input) in [
        (&scope, 0x7b09, pending.clone()),
        (&scope, 0x7b0a, pending),
        (&scope, 0x7b0b, stale),
        (&changed_scope, 0x7b19, changed),
    ] {
        let call = issued(&store, scope, suffix, &REJECT_PROPOSAL_OPERATIONS, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, reject_proposal_operations).await;
        observed.push((REJECT_PROPOSAL_OPERATIONS.kind, outcome));
        rejection_records.push(
            admin
                .query_one(
                    "SELECT count(*) FROM storyos.proposal_rejection_receipts
                      WHERE rejection_receipt_id = $1::text::uuid",
                    &[&call.envelope.ids.receipt_id],
                )
                .await
                .unwrap()
                .get::<_, i64>(/*idx*/ 0),
        );
    }

    let (scope, open) = withdrawable_proposal(&store, &admin, /*base*/ 0x7440).await;
    let mut withdrawal_receipts = Vec::new();
    for (suffix, proposal_revision_id) in [
        (0x7449, open.proposal_revision_id.clone()),
        (0x744a, open.proposal_revision_id.clone()),
        (0x744b, Uuid::now_v7().to_string()),
    ] {
        let input = WithdrawProposalInput {
            proposal_revision_id,
            ..open.clone()
        };
        let call = issued(&store, &scope, suffix, &WITHDRAW_PROPOSAL, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, withdraw_proposal).await;
        observed.push((WITHDRAW_PROPOSAL.kind, outcome));
        withdrawal_receipts.push(call.envelope.ids.receipt_id);
    }
    let (scope, open) = withdrawable_proposal(&store, &admin, /*base*/ 0x7450).await;
    move_head_away(&admin, &scope, &open.expected_authoritative_revision_id).await;
    let call = issued(
        &store,
        &scope,
        /*suffix*/ 0x7459,
        &WITHDRAW_PROPOSAL,
        open,
    )
    .await;
    let outcome = replayed_outcome(&store, &admin, &call, withdraw_proposal).await;
    observed.push((WITHDRAW_PROPOSAL.kind, outcome));
    withdrawal_receipts.push(call.envelope.ids.receipt_id);
    let mut withdrawal_records = Vec::new();
    for receipt_id in &withdrawal_receipts {
        let records: i64 = admin
            .query_one(
                "SELECT count(*) FROM storyos.proposal_withdrawals
                  WHERE withdrawal_receipt_id = $1::text::uuid",
                &[receipt_id],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        withdrawal_records.push(records);
    }

    let scope = seed_project(&store, "b210").await;
    let (waiting, completed) = (Uuid::now_v7().to_string(), Uuid::now_v7().to_string());
    seed_run(&admin, &scope, &waiting, "waiting").await;
    seed_run(&admin, &scope, &completed, "completed").await;
    for (suffix, run_id) in [(0xb211, &waiting), (0xb212, &waiting), (0xb213, &completed)] {
        let input = PauseAgentRunInput {
            run_id: run_id.clone(),
        };
        let call = issued(&store, &scope, suffix, &PAUSE_AGENT_RUN, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, pause_agent_run).await;
        observed.push((PAUSE_AGENT_RUN.kind, outcome));
    }

    let scope = seed_project(&store, "d510").await;
    let (waiting, completed) = (Uuid::now_v7().to_string(), Uuid::now_v7().to_string());
    seed_run(&admin, &scope, &waiting, "waiting").await;
    seed_run(&admin, &scope, &completed, "completed").await;
    for (suffix, run_id) in [(0xd511, &waiting), (0xd512, &waiting), (0xd513, &completed)] {
        let input = CancelAgentRunInput {
            run_id: run_id.clone(),
        };
        let call = issued(&store, &scope, suffix, &CANCEL_AGENT_RUN, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, cancel_agent_run).await;
        observed.push((CANCEL_AGENT_RUN.kind, outcome));
    }

    let call = create_agent_run_call(&store, /*base*/ 0xb320).await;
    let outcome = replayed_outcome(&store, &admin, &call, create_agent_run).await;
    park_run(&admin, &call).await;
    observed.push((CREATE_AGENT_RUN.kind, outcome));

    let scope = seed_project(&store, "c710").await;
    let (waiting, completed) = (Uuid::now_v7().to_string(), Uuid::now_v7().to_string());
    seed_run(&admin, &scope, &waiting, "waiting").await;
    seed_run(&admin, &scope, &completed, "completed").await;
    for (suffix, run_id) in [(0xc711, &waiting), (0xc712, &waiting), (0xc713, &completed)] {
        let input = steering(&admin, run_id, /*characters*/ 12).await;
        let call = issued(&store, &scope, suffix, &STEER_AGENT_RUN, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, steer_agent_run).await;
        observed.push((STEER_AGENT_RUN.kind, outcome));
    }

    // An invalid Acceptance makes its Proposal ineligible, and an applied Acceptance resolves it,
    // so each case has its own Proposal. The 0xa810 Proposal has an earlier base, so its Acceptance
    // replaces the Block text.
    let mut acceptance_records = Vec::new();
    for base in [0xa800, 0xa810, 0xa860] {
        let (scope, acceptance, _chapter_a_head) = acceptable_proposal(&store, &admin, base).await;
        let inputs = match base {
            0xa800 => vec![AcceptProposalInput {
                validation_receipt_id: Uuid::now_v7().to_string(),
                ..acceptance
            }],
            0xa810 => {
                move_to_earlier_base(&admin, &acceptance).await;
                vec![acceptance]
            }
            _ => vec![
                AcceptProposalInput {
                    proposal_revision_id: Uuid::now_v7().to_string(),
                    ..acceptance.clone()
                },
                acceptance,
            ],
        };
        for (offset, input) in (9..).zip(inputs) {
            let call = issued(
                &store,
                &scope,
                block_suffix(base, offset),
                &ACCEPT_PROPOSAL,
                input,
            )
            .await;
            let outcome = replayed_outcome(&store, &admin, &call, accept_proposal).await;
            acceptance_records.push(acceptance_rows(&admin, &call.envelope.ids.receipt_id).await);
            observed.push((ACCEPT_PROPOSAL.kind, outcome));
        }
    }

    let call = restore_manuscript_object_call(&store, /*base*/ 0x5ea0).await;
    let (scope, chapter) = (
        &call.envelope.project_scope,
        &call.input.manuscript_object_id,
    );
    for (suffix, object_id, expected_tree_revision) in [
        (0x5eab, chapter.as_str(), 3),
        (0x5eac, chapter, 4),
        // A live Chapter is the goal of the command, also at the earlier tree revision.
        (0x5ead, chapter, 4),
        (0x5eae, MISSING_VOLUME, 5),
    ] {
        let input = RestoreManuscriptObjectInput {
            manuscript_object_id: object_id.to_owned(),
            expected_tree_revision,
        };
        let call = issued(&store, scope, suffix, &RESTORE_MANUSCRIPT_OBJECT, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, restore_manuscript_object).await;
        observed.push((RESTORE_MANUSCRIPT_OBJECT.kind, outcome));
    }

    let (scope, chapters, session) = named_manuscript(&store, &admin, /*base*/ 0x2ef0).await;
    let of_each_chapter = "山".repeat(1024);
    for (suffix, texts) in [
        (0x2ef9, (OLD_NAME, NEW_NAME)),
        (0x2efa, ("没有", "")),
        (0x2efb, ("山", of_each_chapter.as_str())),
    ] {
        if suffix == 0x2efb {
            let long = "山".repeat(1024);
            write_first_block(&store, &admin, &scope, &chapters[1], &long).await;
        }
        let call = replacement(&store, &scope, &session, suffix, texts).await;
        let outcome = replayed_outcome(&store, &admin, &call, replace_all_matches).await;
        observed.push((REPLACE_ALL_MATCHES.kind, outcome));
    }
    // The refusal closes the suggestion for the last choice.
    let mut choices = Vec::new();
    let suggested = stored_suggestion(&store, &admin, /*base*/ 0x57d0).await;
    let scope = &suggested.scope;
    let suffix = |index: u16| block_suffix(0x57d0, index);
    for (index, input) in [
        (9, suggested.choice(BOAT, /*place*/ 0, /*change*/ false)),
        (10, suggested.choice(BOAT, /*place*/ 0, /*change*/ false)),
        (11, suggested.choice("later", /*place*/ 0, /*change*/ true)),
    ] {
        let call = issued(
            &store,
            scope,
            suffix(index),
            &CHOOSE_REPLACEMENT_PLACE,
            input,
        )
        .await;
        let outcome = replayed_outcome(&store, &admin, &call, choose_replacement_place).await;
        choices.push((CHOOSE_REPLACEMENT_PLACE.kind, outcome));
    }
    for index in [12, 13] {
        let input = suggested.refusal();
        let call = issued(&store, scope, suffix(index), &REFUSE_REPLACEMENT, input).await;
        let outcome = replayed_outcome(&store, &admin, &call, refuse_replacement).await;
        observed.push((REFUSE_REPLACEMENT.kind, outcome));
    }
    let closed = suggested.choice(BOAT, /*place*/ 0, /*change*/ true);
    let call = issued(&store, scope, suffix(14), &CHOOSE_REPLACEMENT_PLACE, closed).await;
    let outcome = replayed_outcome(&store, &admin, &call, choose_replacement_place).await;
    choices.push((CHOOSE_REPLACEMENT_PLACE.kind, outcome));
    observed.extend(choices);

    // Receipt, Author Action, Activity, Commit, and Snapshot rows of each outcome.
    let action_applied = ("authoritative_applied", [1, 1, 0, 0, 0]);
    let structural_applied = ("authoritative_applied", [1, 1, 1, 1, 1]);
    let chapter_selection_applied = ("authoritative_applied", [1, 1, 1, 0, 1]);
    let activity_applied = ("authoritative_applied", [1, 0, 1, 0, 0]);
    let proposal_closure_changed = ("proposal_closure_changed", [1, 1, 0, 0, 0]);
    let operations_resolved = ("proposal_operations_resolved", [1, 1, 0, 0, 0]);
    let no_effect = ("no_effect", [1, 0, 0, 0, 0]);
    let invalid = ("invalid", [1, 0, 0, 0, 0]);
    let steering_retained = ("no_effect", [1, 0, 1, 0, 0]);
    let conflicted = ("conflicted", [1, 0, 0, 0, 0]);
    let refused = ("refused", [1, 0, 0, 0, 0]);
    assert_eq!(
        observed
            .iter()
            .map(|(kind, (result_kind, rows))| (*kind, (result_kind.as_str(), *rows)))
            .collect::<Vec<_>>(),
        vec![
            (CommandKind::CreateVolume, structural_applied),
            (CommandKind::CreateVolume, conflicted),
            (CommandKind::CreateVolume, refused),
            (CommandKind::UpdateVolume, structural_applied),
            (CommandKind::UpdateVolume, no_effect),
            (CommandKind::UpdateVolume, conflicted),
            (CommandKind::UpdateVolume, refused),
            (CommandKind::DeleteVolume, structural_applied),
            (CommandKind::DeleteVolume, no_effect),
            (CommandKind::DeleteVolume, conflicted),
            (CommandKind::DeleteVolume, refused),
            (CommandKind::CreateChapter, structural_applied),
            (CommandKind::CreateChapter, conflicted),
            (CommandKind::CreateChapter, refused),
            (CommandKind::UpdateChapter, structural_applied),
            (CommandKind::UpdateChapter, no_effect),
            (CommandKind::UpdateChapter, conflicted),
            (CommandKind::UpdateChapter, refused),
            (CommandKind::DeleteChapter, structural_applied),
            (CommandKind::DeleteChapter, no_effect),
            (CommandKind::DeleteChapter, conflicted),
            (CommandKind::DeleteChapter, refused),
            (CommandKind::UpdateProject, activity_applied),
            (CommandKind::UpdateProject, no_effect),
            (CommandKind::UpdateProject, conflicted),
            (CommandKind::SetCurrentChapter, chapter_selection_applied),
            (CommandKind::SetCurrentChapter, no_effect),
            (CommandKind::SetCurrentChapter, conflicted),
            (CommandKind::SetCurrentChapter, refused),
            (CommandKind::UpdateProjectAssistance, activity_applied),
            (CommandKind::UpdateProjectAssistance, no_effect),
            (CommandKind::UpdateProjectAssistance, conflicted),
            (CommandKind::UpdateProjectAssistance, activity_applied),
            (CommandKind::UpdateProjectInstruction, activity_applied),
            (CommandKind::UpdateProjectInstruction, no_effect),
            (CommandKind::UpdateProjectInstruction, conflicted),
            (CommandKind::UpdateProjectInstruction, activity_applied),
            (CommandKind::DeleteMemoryEntry, conflicted),
            (CommandKind::DeleteMemoryEntry, activity_applied),
            (CommandKind::DeleteMemoryEntry, no_effect),
            (CommandKind::UpdateMemoryEntry, conflicted),
            (CommandKind::UpdateMemoryEntry, activity_applied),
            (CommandKind::UpdateMemoryEntry, no_effect),
            (CommandKind::UpdateMemoryEntry, conflicted),
            (CommandKind::RejectProposalOperations, operations_resolved),
            (CommandKind::RejectProposalOperations, refused),
            (CommandKind::RejectProposalOperations, refused),
            (CommandKind::RejectProposalOperations, conflicted),
            (CommandKind::WithdrawProposal, proposal_closure_changed),
            (CommandKind::WithdrawProposal, no_effect),
            (CommandKind::WithdrawProposal, refused),
            (CommandKind::WithdrawProposal, conflicted),
            (CommandKind::PauseAgentRun, activity_applied),
            (CommandKind::PauseAgentRun, no_effect),
            (CommandKind::PauseAgentRun, conflicted),
            (CommandKind::CancelAgentRun, activity_applied),
            (CommandKind::CancelAgentRun, no_effect),
            (CommandKind::CancelAgentRun, conflicted),
            (CommandKind::CreateAgentRun, activity_applied),
            (CommandKind::SteerAgentRun, steering_retained),
            (CommandKind::SteerAgentRun, steering_retained),
            (CommandKind::SteerAgentRun, conflicted),
            (CommandKind::AcceptProposal, invalid),
            (CommandKind::AcceptProposal, structural_applied),
            (CommandKind::AcceptProposal, refused),
            (CommandKind::AcceptProposal, structural_applied),
            (CommandKind::RestoreManuscriptObject, conflicted),
            (CommandKind::RestoreManuscriptObject, structural_applied),
            (CommandKind::RestoreManuscriptObject, no_effect),
            (CommandKind::RestoreManuscriptObject, refused),
            // The two changed Chapters have one Commit each.
            (
                CommandKind::ReplaceAllMatches,
                ("authoritative_applied", [1, 1, 1, 2, 1])
            ),
            (CommandKind::ReplaceAllMatches, no_effect),
            (CommandKind::ReplaceAllMatches, refused),
            (CommandKind::RefuseReplacement, action_applied),
            (CommandKind::RefuseReplacement, refused),
            (CommandKind::ChooseReplacementPlace, activity_applied),
            (CommandKind::ChooseReplacementPlace, no_effect),
            (CommandKind::ChooseReplacementPlace, conflicted),
            (CommandKind::ChooseReplacementPlace, refused),
        ]
    );
    // The cases have one block of each command of the common list, in its order.
    let mut kinds: Vec<CommandKind> = observed.iter().map(|(kind, _)| *kind).collect();
    kinds.dedup();
    assert_eq!(kinds, SEQUENCE_KINDS);
    // The child Receipt and validation condition rows of each Acceptance outcome.
    assert_eq!(acceptance_records, vec![[1, 1], [1, 0], [1, 0], [1, 0]]);
    assert_eq!(rejection_records, vec![1; 4]);
    assert_eq!(withdrawal_records, vec![1, 0, 0, 0]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_after_a_later_settlement_returns_the_captured_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let scope = seed_project(&store, "9840").await;
    let mut renames = Vec::new();
    for (suffix, title, expected_revision) in [(0x9841, "Renamed", 1), (0x9842, "Later", 2)] {
        let input = UpdateProjectInput {
            title: title.to_owned(),
            expected_revision,
            listing: None,
            paragraph_first_line: None,
        };
        let call = issued(&store, &scope, suffix, &UPDATE_PROJECT, input).await;
        let settled = store.update_project(&call.envelope, &call.input).await;
        renames.push((with_new_request_ids(&call), settled.unwrap()));
    }
    let (retry, first) = &renames[0];
    let replayed = store.update_project(&retry.envelope, &retry.input).await;

    // The later reorder writes a later Snapshot, Commit, and tree revision than the first one.
    let scope = seed_project(&store, "8c60").await;
    let first_volume = new_volume(&store, &scope, 0x8c61, /*expected_tree_revision*/ 1).await;
    let second_volume = new_volume(&store, &scope, 0x8c62, /*expected_tree_revision*/ 2).await;
    let mut reorders = Vec::new();
    for (suffix, volume_id, expected_tree_revision) in
        [(0x8c69, second_volume, 3), (0x8c6a, first_volume, 4)]
    {
        let input = UpdateVolumeInput {
            volume_id,
            title: "Moved".to_owned(),
            order: 1,
            expected_tree_revision,
        };
        let call = issued(&store, &scope, suffix, &UPDATE_VOLUME, input).await;
        let settled = update_volume(&store, &call).await;
        reorders.push((with_new_request_ids(&call), settled.unwrap()));
    }
    let (reorder_retry, first_reorder) = &reorders[0];
    let replayed_reorder = update_volume(&store, reorder_retry).await;
    assert_eq!(
        (replayed.unwrap(), replayed_reorder.unwrap()),
        (first.clone(), first_reorder.clone())
    );
}
