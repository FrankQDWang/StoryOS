#[path = "command_sequence_tests/support.rs"]
mod support;

#[path = "command_sequence_tests/structure_tests.rs"]
mod structure;

#[path = "command_sequence_tests/acceptance_tests.rs"]
mod acceptance;

#[path = "command_sequence_tests/accepted_candidate_split_tests.rs"]
mod accepted_candidate_split;

#[path = "command_sequence_tests/first_line_tests.rs"]
mod first_line;

#[path = "command_sequence_tests/project_session_tests.rs"]
mod project_session;

#[path = "command_sequence_tests/proposal_decision_tests.rs"]
mod proposal_decision;

#[path = "command_sequence_tests/proposal_state_replay_tests.rs"]
mod proposal_state_replay;

#[path = "command_sequence_tests/agent_run_tests.rs"]
mod agent_run;

#[path = "command_sequence_tests/admit_tests.rs"]
mod admit;

#[path = "command_sequence_tests/steer_agent_run_tests.rs"]
mod steer_agent_run;

#[path = "command_sequence_tests/background_run_tests.rs"]
pub(crate) mod background_run;

#[path = "command_sequence_tests/sequence_rows_tests.rs"]
mod sequence_rows;

#[path = "command_sequence_tests/replay_tests.rs"]
mod replay;

#[path = "command_sequence_tests/retry_tests.rs"]
mod retry;

#[path = "command_sequence_tests/revision_write_tests.rs"]
mod revision_write;

#[path = "command_sequence_tests/rollback_tests.rs"]
mod rollback;

#[path = "command_sequence_tests/declared_surface_tests.rs"]
mod declared_surface;

#[path = "command_sequence_tests/damaged_evidence_tests.rs"]
mod damaged_evidence;

#[path = "command_sequence_tests/declared_error_tests.rs"]
mod declared_error;

#[path = "command_sequence_tests/save_takes_back_tests.rs"]
mod save_takes_back;

#[path = "command_sequence_tests/candidate_takes_back_tests.rs"]
mod candidate_takes_back;

#[path = "command_sequence_tests/undo_tests.rs"]
mod undo;

#[path = "command_sequence_tests/undo_chain_tests.rs"]
mod undo_chain;

#[path = "command_sequence_tests/proposal_undo_chain_tests.rs"]
mod proposal_undo_chain;

#[path = "command_sequence_tests/proposal_acceptance_undo_chain_tests.rs"]
mod proposal_acceptance_undo_chain;

#[path = "command_sequence_tests/rejection_undo_tests.rs"]
mod rejection_undo;

#[path = "command_sequence_tests/rejection_undo_base_tests.rs"]
mod rejection_undo_base;

#[path = "command_sequence_tests/author_edit_tests.rs"]
mod author_edit;

#[path = "command_sequence_tests/response_state_tests.rs"]
mod response_state;

#[path = "command_sequence_tests/secondary_operation_tests.rs"]
mod secondary_operation;

#[path = "command_sequence_tests/memory_entry_tests.rs"]
mod memory_entry;

#[path = "command_sequence_tests/chapter_capture_due_tests.rs"]
mod chapter_capture_due;

// The rollback test support names these private type aliases of the command sequence.
pub(crate) use super::surface::{Effect, RowsWrite};

#[path = "command_sequence_tests/race_tests.rs"]
mod race;

#[path = "command_sequence_tests/wait_tests.rs"]
mod wait;

#[path = "command_sequence_tests/kind_wait_tests.rs"]
mod kind_wait;

#[path = "command_sequence_tests/create_identity_tests.rs"]
mod create_identity;

#[path = "command_sequence_tests/settings_wait_tests.rs"]
mod settings_wait;

#[path = "command_sequence_tests/undo_wait_tests.rs"]
mod undo_wait;

#[path = "command_sequence_tests/undo_group_tests.rs"]
mod undo_group;
