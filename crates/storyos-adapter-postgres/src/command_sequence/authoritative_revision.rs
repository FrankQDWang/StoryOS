//! The `AuthoritativeRevision` settlement profile: one new Authoritative Revision of a Chapter
//! with its Commit, Author Action, Activity record, session base, and canonical Snapshot
//! (ADR 0076).

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{
    AuthoritativeAppliedIds, ProjectCommandEnvelope, ProjectCommandError, RevisionApplied,
};
use storyos_core::ManuscriptBlock;
use uuid::Uuid;

use super::revision_write::write_revision;
use super::{CommitCounters, SettlementProfile, SingleRecordSet};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::manuscript_block::{blocks_from_stored_payload, display_body_from_stored};

/// The sequence and the identities of the Commit of one Chapter with its new Revision.
pub(crate) struct ChapterCommitIds {
    pub(super) authoritative_commit_sequence: u64,
    pub(crate) authoritative_commit_id: String,
    pub(crate) revision_id: String,
    pub(super) payload_id: String,
}

impl ChapterCommitIds {
    /// New identities, and the next commit number of `counters`.
    pub(super) fn new(counters: &mut CommitCounters) -> Self {
        Self {
            authoritative_commit_sequence: counters.next_commit(),
            authoritative_commit_id: Uuid::now_v7().to_string(),
            revision_id: Uuid::now_v7().to_string(),
            payload_id: Uuid::now_v7().to_string(),
        }
    }
}

/// The scope sequences and identities that one new Authoritative Revision uses.
pub(crate) struct RevisionSequences {
    pub(crate) author_action_sequence: u64,
    pub(crate) project_activity_position: u64,
    pub(super) project_activity_event_id: String,
    pub(crate) commit: ChapterCommitIds,
}

/// The Author Action disposition of one applied outcome (ADR 0076).
#[derive(Clone, Copy)]
pub(crate) enum ActionDisposition {
    Forward,
    /// The Compensation of the Forward Author Action at `source_sequence`.
    Compensation {
        source_sequence: u64,
    },
}

impl ActionDisposition {
    /// The `disposition` and the `compensated_source_sequence` of the Author Action.
    pub(super) fn columns(&self) -> (&'static str, Option<String>) {
        match self {
            Self::Forward => ("forward", None),
            Self::Compensation { source_sequence } => {
                ("compensation", Some(source_sequence.to_string()))
            }
        }
    }
}

/// The move of the base Snapshot of the Editor Session to the new Revision.
pub(crate) enum RevisionBase {
    /// Moves the base when it is on the prior Revision. Another base stays.
    WhenOnPrior,
    /// Moves the base when it is on the Chapter of the new Revision, also from an earlier Revision of that Chapter,
    /// because another Editor Session can write the Chapter (ADR 0107). A base on another Chapter is a binding
    /// conflict.
    Required,
}

/// The Manuscript Blocks of the new Revision, in order.
pub(crate) enum RevisionMembers {
    /// The members of this earlier Revision of the Chapter.
    CopyFrom {
        revision_id: String,
        /// The count of the members. An earlier Revision can have none.
        count: usize,
    },
    /// These Blocks of a versioned edit.
    Blocks(Vec<ManuscriptBlock>),
}

/// The new text of one Chapter.
pub(crate) struct ChapterWrite {
    pub(crate) chapter_id: String,
    /// The current head that the new Revision replaces: its parent, and the guard of the Head and
    /// session base updates.
    pub(crate) prior_revision_id: String,
    /// The canonical bytes of the new Revision payload.
    pub(crate) payload: String,
    pub(crate) members: RevisionMembers,
    /// The due time of the capture of the Chapter.
    pub(crate) capture_due_at: SystemTime,
}

/// The applied writes of one command of the profile. The profile writes every authority record.
pub(crate) struct RevisionWrite<E> {
    pub(crate) effect: E,
    pub(crate) chapter: ChapterWrite,
    pub(crate) disposition: ActionDisposition,
    /// The Editor Session whose base Snapshot moves to the new Revision.
    pub(crate) editor_session_id: String,
    pub(crate) session_base: RevisionBase,
    /// The command reads the Editor Session state after a base move (ADR 0106). Author Undo gives
    /// the state for each of its outcomes, so its sequence reads it (`answer_session`).
    pub(crate) reports_session: bool,
}

impl RevisionSequences {
    /// New identities, and the next numbers of `counters`.
    fn new(counters: &mut CommitCounters) -> Self {
        Self {
            author_action_sequence: counters.next_action(),
            project_activity_position: counters.next_activity(),
            project_activity_event_id: Uuid::now_v7().to_string(),
            commit: ChapterCommitIds::new(counters),
        }
    }
}

pub(crate) struct AuthoritativeRevision;

impl SingleRecordSet for AuthoritativeRevision {
    fn allocate(counters: &mut CommitCounters) -> RevisionSequences {
        RevisionSequences::new(counters)
    }
}

impl SettlementProfile for AuthoritativeRevision {
    type Sequences = RevisionSequences;
    type Write<E: Send> = RevisionWrite<E>;
    type Applied<E: Send> = RevisionApplied<E>;
    type Input = ();

    fn commit_ids(sequences: &RevisionSequences) -> Vec<String> {
        vec![sequences.commit.authoritative_commit_id.clone()]
    }

    fn revision_ids(sequences: &RevisionSequences) -> Vec<String> {
        vec![sequences.commit.revision_id.clone()]
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        (): (),
        sequences: RevisionSequences,
        write: RevisionWrite<E>,
    ) -> Result<RevisionApplied<E>, ProjectCommandError> {
        write_revision(
            client,
            &envelope.project_scope,
            &envelope.ids,
            sequences,
            write,
        )
        .await
    }

    fn replay<E: Send>(
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<RevisionApplied<E>, ReplayFault> {
        let damaged = || ReplayFault::Unavailable("the Authoritative Revision is damaged".into());
        let revision = replay.revision.as_ref().ok_or_else(damaged)?;
        let activity = revision.activity.as_ref().ok_or_else(damaged)?;
        let author_action_sequence = replay
            .author_action_sequence
            .as_deref()
            .ok_or_else(damaged)?;
        if activity.author_action_sequence != author_action_sequence
            || activity.authoritative_commit_id != revision.authoritative_commit_id
            || activity.resulting_revision_id != revision.revision_id
        {
            return Err(damaged());
        }
        let blocks = blocks_from_stored_payload(&revision.payload, &revision.member_block_ids);
        Ok(RevisionApplied {
            effect: decode()?,
            ids: AuthoritativeAppliedIds {
                revision_id: revision.revision_id.clone(),
                payload_id: revision.payload_id.clone(),
                authoritative_commit_id: revision.authoritative_commit_id.clone(),
                project_activity_event_id: activity.project_activity_event_id.clone(),
            },
            author_action_sequence: author_action_sequence.parse().map_err(|_| damaged())?,
            project_activity_position: activity
                .project_activity_position
                .parse()
                .map_err(|_| damaged())?,
            body: display_body_from_stored(&revision.payload, &blocks),
            blocks,
            // A replay comes after the first run, when other commands can have moved the base.
            session: None,
        })
    }
}
