//! The Compensations of a switch of the Chapter from before ADR 0152.

use storyos_application::UndoRecords;

use crate::command_replay::ReplayFault;
use crate::undo_compensation::CompensationReplay;

/// The records of a stored Compensation, for an exact retry. No Author Undo writes one now.
pub(crate) fn decode_current_chapter_compensation(
    replay: &CompensationReplay,
) -> Result<UndoRecords, ReplayFault> {
    let Some((snapshot_id, project_activity_position)) = replay.snapshot.clone() else {
        return Err(ReplayFault::Unavailable(
            "a Current Chapter Compensation has no Snapshot".into(),
        ));
    };
    Ok(UndoRecords::CurrentChapter {
        snapshot_id,
        project_activity_position,
    })
}
