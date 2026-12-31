//! The Compensation of a replacement: each Chapter that it changed gets its text of before again.
//! The record count of the Compensation follows the evidence, so the family does not use
//! `CompensationAdapter`, whose sequences do not.

use storyos_application::{ProjectCommandError, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;

use crate::author_edit::{ObservedProseFrontier, load_revisions_evidence};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    ActionDisposition, RevisionsSequences, RevisionsWrite, replayed_commits, write_revisions,
};
use crate::statement_cache::Client;
use crate::undo_compensation::{CompensationReplay, UndoRequest};

/// The Forward evidence of one replacement.
pub(crate) struct ObservedReplacement {
    pub(crate) sequence: u64,
    /// One for each changed Chapter.
    pub(crate) chapters: Vec<ObservedProseFrontier>,
}

impl ObservedReplacement {
    pub(crate) fn frontier_kind(&self) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleReplacement {
            each_head_restores: self
                .chapters
                .iter()
                .all(|chapter| chapter.head_lineage_revision_id == chapter.resulting_revision_id),
        }
    }

    /// The Heads that the Compensation replaces.
    pub(crate) fn current_heads(&self) -> Vec<String> {
        (self.chapters.iter())
            .map(|chapter| chapter.current_head_revision_id.clone())
            .collect()
    }
}

/// Loads the evidence of the replacement at `sequence`. `None` makes the action a Barrier.
pub(crate) async fn load_replacement(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<ObservedReplacement>, ProjectCommandError> {
    let chapters = load_revisions_evidence(client, command, sequence).await?;
    Ok(chapters
        .filter(|chapters| {
            !chapters.is_empty()
                && chapters
                    .iter()
                    .all(|chapter| chapter.prior_payload.is_some())
        })
        .map(|chapters| ObservedReplacement { sequence, chapters }))
}

/// Restores the prior Revision of each changed Chapter with one Compensation Author Action.
pub(crate) async fn compensate_replacement(
    client: &Client,
    command: &UndoRequest,
    evidence: &ObservedReplacement,
    sequences: RevisionsSequences,
    source_sequence: u64,
) -> Result<UndoRecords, ProjectCommandError> {
    let editor = (command.editor.as_ref()).ok_or(ProjectCommandError::BindingConflict)?;
    let chapters = (evidence.chapters.iter())
        .map(ObservedProseFrontier::restored_chapter)
        .collect::<Option<Vec<_>>>()
        .ok_or(ProjectCommandError::BindingConflict)?;
    let project_activity_position = sequences.project_activity_position;
    let commits = write_revisions(
        client,
        &command.project_scope,
        &command.ids,
        sequences,
        RevisionsWrite {
            effect: (),
            chapters,
            disposition: ActionDisposition::Compensation { source_sequence },
            editor_session_id: editor.editor_session_id.as_ref().to_owned(),
        },
    )
    .await?;
    Ok(UndoRecords::Revisions {
        commits,
        project_activity_position,
    })
}

/// Decodes the Compensation of a replacement from its commits and its canonical Snapshot.
pub(crate) fn decode_replacement_compensation(
    replay: &CompensationReplay,
) -> Result<UndoRecords, ReplayFault> {
    let (_, project_activity_position) = (replay.snapshot.as_ref())
        .ok_or_else(|| ReplayFault::Unavailable("a replacement Compensation is damaged".into()))?;
    Ok(UndoRecords::Revisions {
        commits: replayed_commits(replay.effect)?,
        project_activity_position: *project_activity_position,
    })
}
