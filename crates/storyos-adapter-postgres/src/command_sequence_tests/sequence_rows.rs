//! The commands of the common scenarios of the command sequence. A scenario file gives one base for each command, and
//! `sequence_rows!` gives the call of each command to its check, in the order of `SEQUENCE_KINDS`.

use storyos_contracts::CommandKind;

/// Builds the call of each command of `SEQUENCE_KINDS` from its base and gives it as the last argument to `check`.
/// Each name must be present in this order, so a missing row does not compile. The row `create_agent_run` also
/// takes `call <name>`, a call that the scenario made before, because the scenario parks its Run after the list.
macro_rules! sequence_rows {
    ($check:ident($($arg:expr),*), $store:expr, $admin:expr;
     create_volume: $create_volume:literal, update_volume: $update_volume:literal,
     delete_volume: $delete_volume:literal, create_chapter: $create_chapter:literal,
     update_chapter: $update_chapter:literal, delete_chapter: $delete_chapter:literal,
     update_project: $update_project:literal, set_current_chapter: $set_current_chapter:literal,
     update_project_assistance: $update_project_assistance:literal,
     update_project_instruction: $update_project_instruction:literal,
     delete_memory_entry: $delete_memory_entry:literal,
     reject_proposal_operations: $reject_proposal_operations:literal,
     withdraw_proposal: $withdraw_proposal:literal, pause_agent_run: $pause_agent_run:literal,
     cancel_agent_run: $cancel_agent_run:literal,
     create_agent_run: $create_agent_run:tt $($create_agent_run_call:ident)?,
     steer_agent_run: $steer_agent_run:literal,
     accept_proposal: $accept_proposal:literal $(,)?) => {{
        use $crate::shared_tests::{
            command_sequence_acceptance as acceptance, command_sequence_agent_run as agent_run,
            command_sequence_memory_entry as memory_entry,
            command_sequence_project_session as session,
            command_sequence_proposal_decision as decision,
            command_sequence_steer_agent_run as steer,
            command_sequence_structure as structure,
        };
        vec![
            $check($($arg,)* &structure::create_volume_call($store, $create_volume).await).await,
            $check($($arg,)* &structure::update_volume_call($store, $update_volume).await).await,
            $check($($arg,)* &structure::delete_volume_call($store, $delete_volume).await).await,
            $check($($arg,)* &structure::create_chapter_call($store, $create_chapter).await).await,
            $check($($arg,)* &structure::update_chapter_call($store, $update_chapter).await).await,
            $check($($arg,)* &structure::delete_chapter_call($store, $delete_chapter).await).await,
            $check($($arg,)* &session::update_project_call($store, $update_project).await).await,
            $check($($arg,)* &structure::set_current_chapter_call(
                $store, $set_current_chapter).await).await,
            $check($($arg,)* &session::update_project_assistance_call(
                $store, $update_project_assistance).await).await,
            $check($($arg,)* &session::update_project_instruction_call(
                $store, $update_project_instruction).await).await,
            $check($($arg,)* &memory_entry::delete_memory_entry_call(
                $store, $delete_memory_entry).await).await,
            $check($($arg,)* &decision::reject_proposal_operations_call(
                $store, $admin, $reject_proposal_operations).await).await,
            $check($($arg,)* &decision::withdraw_proposal_call(
                $store, $admin, $withdraw_proposal).await).await,
            $check($($arg,)* &agent_run::pause_agent_run_call(
                $store, $admin, $pause_agent_run).await).await,
            $check($($arg,)* &agent_run::cancel_agent_run_call(
                $store, $admin, $cancel_agent_run).await).await,
            $check($($arg,)* sequence_rows!(@create_agent_run
                $store, $create_agent_run $($create_agent_run_call)?)).await,
            $check($($arg,)* &steer::steer_agent_run_call(
                $store, $admin, $steer_agent_run).await).await,
            $check($($arg,)* &acceptance::accept_proposal_call(
                $store, $admin, $accept_proposal).await).await,
        ]
    }};
    (@create_agent_run $store:expr, call $call:ident) => { &$call };
    (@create_agent_run $store:expr, $base:literal) => {
        &agent_run::create_agent_run_call($store, $base).await
    };
}
pub(super) use sequence_rows;

/// The command kinds of the rows of `sequence_rows!`, in the same order.
pub(super) const SEQUENCE_KINDS: [CommandKind; 18] = [
    CommandKind::CreateVolume,
    CommandKind::UpdateVolume,
    CommandKind::DeleteVolume,
    CommandKind::CreateChapter,
    CommandKind::UpdateChapter,
    CommandKind::DeleteChapter,
    CommandKind::UpdateProject,
    CommandKind::SetCurrentChapter,
    CommandKind::UpdateProjectAssistance,
    CommandKind::UpdateProjectInstruction,
    CommandKind::DeleteMemoryEntry,
    CommandKind::RejectProposalOperations,
    CommandKind::WithdrawProposal,
    CommandKind::PauseAgentRun,
    CommandKind::CancelAgentRun,
    CommandKind::CreateAgentRun,
    CommandKind::SteerAgentRun,
    CommandKind::AcceptProposal,
];

/// Each command kind that has no row, with the reason.
const KINDS_WITHOUT_ROW: [(CommandKind, &str); 7] = [
    (
        CommandKind::CreateProject,
        "no ProjectCommand: it does not settle through the command sequence",
    ),
    (
        CommandKind::DeleteProject,
        "no ProjectCommand: it does not settle through the command sequence",
    ),
    (
        CommandKind::CreateEditorSession,
        "no ProjectCommand: it does not settle through the command sequence",
    ),
    (
        CommandKind::ExportProjectArchive,
        "an admit step and a Worker settlement: admit_tests.rs proves them",
    ),
    (
        CommandKind::ExportHumanReadableManuscript,
        "an admit step and a Worker settlement: admit_tests.rs proves them",
    ),
    (
        CommandKind::ApplyAuthorEdit,
        "own builder with an admit step: own row in declared_error_tests.rs and author_edit_tests.rs",
    ),
    (
        CommandKind::UndoLatestAuthorAction,
        "own builder for each undo case: own row in declared_error_tests.rs and undo_tests.rs",
    ),
];

#[test]
fn each_command_kind_has_one_row_or_a_reason() {
    let without_row = KINDS_WITHOUT_ROW.map(|(kind, _)| kind);
    let mut named: Vec<&str> = SEQUENCE_KINDS
        .iter()
        .chain(&without_row)
        .map(|kind| kind.as_str())
        .collect();
    named.sort_unstable();
    let mut all: Vec<&str> = CommandKind::ALL.iter().map(|kind| kind.as_str()).collect();
    all.sort_unstable();

    assert_eq!(named, all);
}
