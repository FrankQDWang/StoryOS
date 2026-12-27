//! The round trips of the settings, of the Memory Entry commands, and of a Withdrawal on a warm
//! connection (#2700).

use storyos_application::{
    DeleteMemoryEntryInput, UpdateProjectAssistanceInput, UpdateProjectInput,
};
use storyos_core::{AssistanceAvailability, ProjectListing, TransitionOutcome};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_memory_entry::{
    DELETE_MEMORY_ENTRY, delete_memory_entry_call, update_memory_entry_call,
};
use crate::shared_tests::command_sequence_project_session::{
    UPDATE_PROJECT, UPDATE_PROJECT_ASSISTANCE, update_project_assistance_call, update_project_call,
    update_project_instruction_call,
};
use crate::shared_tests::command_sequence_proposal_decision::withdraw_proposal_call;
use crate::shared_tests::command_sequence_support::{issued, stores, with_new_request_ids};
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::waits::counted_round_trips;
use crate::update_project_assistance::read_assistance_record;

/// Settles one applied command, records its round trips under `name`, and gives its response.
macro_rules! settle {
    ($observed:ident, $name:literal, $store:ident.$method:ident($call:expr)) => {{
        let call = $call;
        let (settled, trips) =
            counted_round_trips($store.$method(&call.envelope, &call.input)).await;
        let settled = settled.unwrap();
        assert!(
            matches!(settled.outcome, TransitionOutcome::Applied(_)),
            "{}",
            $name
        );
        $observed.push(($name, trips));
        settled.response
    }};
}

/// The first binding writes its records in the group of the response, which reads them.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_setting_and_memory_command_and_a_withdrawal_have_a_fixed_number_of_round_trips() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // The first pass prepares each statement on the connection.
    for [project, instruction, entry, character, proposal, assistance] in [
        [0x1800_u16, 0x1870, 0x18c0, 0x18d0, 0x18f0, 0x1900],
        [0x1d00, 0x1d50, 0x1d70, 0x1d90, 0x1db0, 0x1ef0],
    ] {
        observed.clear();
        let call = update_project_call(&store, project).await;
        let renamed = settle!(observed, "rename", store.update_project(&call));
        assert_eq!(renamed.title, "Renamed");
        let archive = UpdateProjectInput {
            expected_revision: 2,
            listing: Some(ProjectListing::Archived),
            ..call.input.clone()
        };
        let key = block_suffix(project, /*offset*/ 0xa);
        let scope = &call.envelope.project_scope;
        let call = issued(&store, scope, key, &UPDATE_PROJECT, archive).await;
        settle!(observed, "archive", store.update_project(&call));

        let call = update_project_instruction_call(&store, instruction).await;
        settle!(
            observed,
            "instruction",
            store.update_project_instruction(&call)
        );

        let call = update_memory_entry_call(&store, entry).await;
        settle!(observed, "edit an entry", store.update_memory_entry(&call));
        let delete = DeleteMemoryEntryInput {
            memory_entry_id: call.input.memory_entry_id.clone(),
            expected_version: 2,
        };
        let key = block_suffix(entry, /*offset*/ 0xa);
        let scope = &call.envelope.project_scope;
        let call = issued(&store, scope, key, &DELETE_MEMORY_ENTRY, delete).await;
        settle!(
            observed,
            "delete an entry",
            store.delete_memory_entry(&call)
        );

        // The background work has an entry of the same character, so the delete makes an intent pass
        // due.
        let call = delete_memory_entry_call(&store, character).await;
        let copy = format!(
            "INSERT INTO storyos.memory_entry_versions
               (owner_user_id, project_id, memory_entry_id, entry_number, version,
                memory_revision, state, entry_type, origin, title, description, text, cause,
                source_references)
             SELECT owner_user_id, project_id, gen_random_uuid(), 2, 1, 2, state, entry_type,
                    'conversation', title, description, text, cause, source_references
               FROM storyos.memory_entry_versions WHERE memory_entry_id = '{entry}';
             UPDATE storyos.project_memory_heads SET memory_revision = 2, next_entry_number = 3
              WHERE project_id = '{project}'",
            entry = call.input.memory_entry_id,
            project = call.envelope.project_scope.project_id.as_ref(),
        );
        admin.batch_execute(&copy).await.unwrap();
        settle!(
            observed,
            "delete a character",
            store.delete_memory_entry(&call)
        );
        let scope = &call.envelope.project_scope;
        let due = "DELETE FROM storyos.memory_work_schedules
                    WHERE project_id = $1::text::uuid AND work_kind = 'intent_pass'";
        let due = admin.execute(due, &[&scope.project_id.as_ref()]).await;
        assert_eq!(due.unwrap(), 1);

        let call = withdraw_proposal_call(&store, &admin, proposal).await;
        settle!(observed, "withdraw", store.withdraw_proposal(&call));

        let call = update_project_assistance_call(&store, assistance).await;
        let scope = &call.envelope.project_scope;
        let bound = settle!(
            observed,
            "first binding",
            store.update_project_assistance(&call)
        );
        let current = read_assistance_record(&admin, scope).await.unwrap();
        assert!(current.is_some());
        assert_eq!(bound.assistance, current);
        let retry = with_new_request_ids(&call);
        let repeated = store
            .update_project_assistance(&retry.envelope, &retry.input)
            .await
            .unwrap();
        assert_eq!(repeated.response, bound);
        let change = UpdateProjectAssistanceInput {
            availability: AssistanceAvailability::Unavailable,
            expected_revision: 1,
            ..call.input.clone()
        };
        let key = block_suffix(assistance, /*offset*/ 0xa);
        let call = issued(&store, scope, key, &UPDATE_PROJECT_ASSISTANCE, change).await;
        let changed = settle!(
            observed,
            "assistance",
            store.update_project_assistance(&call)
        );
        assert_eq!(
            changed.assistance.map(|record| record.availability),
            Some(AssistanceAvailability::Unavailable)
        );
    }

    assert_eq!(
        observed,
        [
            ("rename", 3),
            ("archive", 3),
            ("instruction", 3),
            ("edit an entry", 3),
            ("delete an entry", 3),
            ("delete a character", 5),
            ("withdraw", 3),
            ("first binding", 4),
            ("assistance", 4),
        ]
    );
}
