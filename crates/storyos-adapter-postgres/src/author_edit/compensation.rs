//! The prose Compensation of Author Undo: it restores the Revision before one applied Author
//! Edit through the `AuthoritativeRevision` profile (ADR 0076).

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, UndoRecords};
use storyos_core::{AuthorUndoFrontierKind, chapter_capture_due};

use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    ActionDisposition, AuthoritativeRevision, ChapterWrite, CommitCounters, RevisionBase,
    RevisionMembers, RevisionSequences, RevisionWrite, SettlementProfile, SingleRecordSet,
    unavailable, write_revision,
};
use crate::manuscript_block::{blocks_from_stored_payload, display_body_from_stored};
use crate::undo_compensation::{CompensationAdapter, CompensationReplay, UndoRequest};
use crate::undo_frontier::head_lineage_revisions;

/// The Forward evidence of one Chapter Revision that the Compensation reverses. An Author Edit and an
/// Acceptance have one, and a replacement has one for each changed Chapter.
pub(crate) struct ObservedProseFrontier {
    pub sequence: u64,
    pub chapter_id: String,
    pub resulting_revision_id: String,
    pub prior_revision_id: String,
    /// `None` when the stored text is absent.
    pub prior_payload: Option<String>,
    /// The count of the Block members of the prior Revision.
    pub prior_member_count: usize,
    pub current_head_revision_id: String,
    /// The Revision that the Head restores (ADR 0067).
    pub head_lineage_revision_id: String,
    pub capture_due_at: SystemTime,
}

/// Restores the Revision before one applied Author Edit.
pub(crate) struct ProseCompensation;

impl CompensationAdapter for ProseCompensation {
    type Forward = ();
    type Evidence = ObservedProseFrontier;
    type Sequences = RevisionSequences;

    async fn load(
        client: &Client,
        command: &UndoRequest,
        (): (),
        sequence: u64,
    ) -> Result<Option<ObservedProseFrontier>, ProjectCommandError> {
        let evidence = load_revision_evidence(client, command, sequence).await?;
        Ok(evidence.filter(|evidence| evidence.prior_payload.is_some()))
    }

    fn frontier_kind(evidence: &ObservedProseFrontier) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleDirectAuthorAction {
            resulting_revision_id: evidence.resulting_revision_id.clone(),
        }
    }

    fn allocate(counters: &mut CommitCounters) -> RevisionSequences {
        AuthoritativeRevision::allocate(counters)
    }

    fn commit_ids(sequences: &RevisionSequences) -> Vec<String> {
        AuthoritativeRevision::commit_ids(sequences)
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        evidence: &ObservedProseFrontier,
        sequences: RevisionSequences,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        compensate_revision(client, command, evidence, sequences, source_sequence).await
    }

    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        decode_revision_compensation(replay)
    }
}

impl ObservedProseFrontier {
    /// The new Revision that gives the Chapter its prior text again. `None` when the store does not
    /// hold that text.
    pub(crate) fn restored_chapter(&self) -> Option<ChapterWrite> {
        Some(ChapterWrite {
            chapter_id: self.chapter_id.clone(),
            prior_revision_id: self.current_head_revision_id.clone(),
            payload: self.prior_payload.clone()?,
            members: RevisionMembers::CopyFrom {
                revision_id: self.prior_revision_id.clone(),
                count: self.prior_member_count,
            },
            capture_due_at: self.capture_due_at,
        })
    }
}

/// The evidence of a Forward Author Action that changed one Chapter.
pub(crate) async fn load_revision_evidence(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<ObservedProseFrontier>, ProjectCommandError> {
    let revisions = load_revisions_evidence(client, command, sequence).await?;
    Ok(revisions.and_then(|revisions| revisions.into_iter().next()))
}

/// Reads the Commit, the prior payload, the current Head with its lineage, and the due time of the
/// capture for each Chapter that the Forward Author Action at `sequence` changed. `None` when a
/// record is absent.
pub(crate) async fn load_revisions_evidence(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Option<Vec<ObservedProseFrontier>>, ProjectCommandError> {
    let (rows, lineages) = tokio::join!(
        biased;
        read_revisions_evidence(client, command, sequence),
        head_lineage_revisions(client, command, sequence),
    );
    let (rows, mut lineages) = (rows?, lineages?);
    let revision = |row: &tokio_postgres::Row| {
        let current_head_revision_id: String = row.get::<_, Option<_>>(/*idx*/ 4)?;
        let chapter_id: String = row.get::<_, Option<_>>(/*idx*/ 0)?;
        let lineage = lineages.remove(&chapter_id);
        Some(ObservedProseFrontier {
            sequence,
            chapter_id,
            resulting_revision_id: row.get::<_, Option<_>>(/*idx*/ 1)?,
            prior_revision_id: row.get::<_, Option<_>>(/*idx*/ 2)?,
            prior_payload: row.get(/*idx*/ 3),
            prior_member_count: row.get::<_, i64>(/*idx*/ 7) as usize,
            head_lineage_revision_id: lineage.unwrap_or_else(|| current_head_revision_id.clone()),
            current_head_revision_id,
            capture_due_at: chapter_capture_due(row.get(/*idx*/ 5), row.get(/*idx*/ 6)),
        })
    };
    Ok(rows.iter().map(revision).collect())
}

/// Each column of a record is null when the record is absent.
async fn read_revisions_evidence(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<Vec<tokio_postgres::Row>, ProjectCommandError> {
    client
        .query(
            "SELECT commit.manuscript_object_id::text,
                    commit.resulting_revision_id::text,
                    commit.prior_revision_id::text,
                    convert_from(prior_payload.canonical_bytes, 'UTF8'),
                    head.current_revision_id::text,
                    clock_timestamp(),
                    (SELECT max(capture.started_at) FROM storyos.memory_captures AS capture
                      WHERE (capture.owner_user_id, capture.project_id, capture.chapter_id) =
                            (commit.owner_user_id, commit.project_id,
                             commit.manuscript_object_id)),
                    (SELECT count(*) FROM storyos.manuscript_revision_members AS member
                      WHERE (member.owner_user_id, member.project_id, member.manuscript_object_id,
                             member.revision_id) =
                            (commit.owner_user_id, commit.project_id,
                             commit.manuscript_object_id, commit.prior_revision_id))
               FROM storyos.author_action_entries AS action
          LEFT JOIN storyos.authoritative_commits AS commit
                 ON (commit.owner_user_id, commit.project_id, commit.receipt_id,
                     commit.receipt_result_kind) =
                    (action.owner_user_id, action.project_id, action.receipt_id,
                     action.receipt_result_kind)
          LEFT JOIN storyos.authoritative_heads AS head
                 ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                    (action.owner_user_id, action.project_id, commit.manuscript_object_id)
          LEFT JOIN storyos.authoritative_revisions AS prior_revision
                 ON (prior_revision.owner_user_id, prior_revision.project_id,
                     prior_revision.manuscript_object_id, prior_revision.revision_id) =
                    (action.owner_user_id, action.project_id, commit.manuscript_object_id,
                     commit.prior_revision_id)
          LEFT JOIN storyos.authoritative_payloads AS prior_payload
                 ON (prior_payload.owner_user_id, prior_payload.project_id,
                     prior_payload.payload_id) =
                    (prior_revision.owner_user_id, prior_revision.project_id,
                     prior_revision.payload_id)
              WHERE action.owner_user_id = $1::text::uuid
                AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
                AND action.disposition = 'forward'
              ORDER BY commit.authoritative_commit_sequence",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)
}

/// Restores the prior Revision of `frontier` as a new Revision with a Compensation Author
/// Action through the `AuthoritativeRevision` profile.
pub(crate) async fn compensate_revision(
    client: &Client,
    command: &UndoRequest,
    frontier: &ObservedProseFrontier,
    sequences: RevisionSequences,
    source_sequence: u64,
) -> Result<UndoRecords, ProjectCommandError> {
    let editor = command
        .editor
        .as_ref()
        .ok_or(ProjectCommandError::BindingConflict)?;
    let applied = write_revision(
        client,
        &command.project_scope,
        &command.ids,
        sequences,
        RevisionWrite {
            effect: (),
            chapter: frontier
                .restored_chapter()
                .ok_or(ProjectCommandError::BindingConflict)?,
            disposition: ActionDisposition::Compensation { source_sequence },
            editor_session_id: editor.editor_session_id.as_ref().to_owned(),
            session_base: RevisionBase::Required,
            reports_session: false,
        },
    )
    .await?;
    Ok(UndoRecords::Revision {
        authoritative_commit_id: applied.ids.authoritative_commit_id,
        revision_id: applied.ids.revision_id,
        body: applied.body,
        blocks: applied.blocks,
        project_activity_position: applied.project_activity_position,
        proposal_id: None,
        proposal_revision_id: None,
    })
}

/// Decodes a prose or Acceptance Compensation from the Revision that its Commit binds.
pub(crate) fn decode_revision_compensation(
    replay: &CompensationReplay,
) -> Result<UndoRecords, ReplayFault> {
    let damaged = || ReplayFault::Unavailable("a Revision Compensation is damaged".into());
    let revision = replay.revision.ok_or_else(damaged)?;
    let activity = revision.activity.as_ref().ok_or_else(damaged)?;
    if activity.authoritative_commit_id != revision.authoritative_commit_id
        || activity.resulting_revision_id != revision.revision_id
    {
        return Err(damaged());
    }
    let blocks = blocks_from_stored_payload(&revision.payload, &revision.member_block_ids);
    Ok(UndoRecords::Revision {
        authoritative_commit_id: revision.authoritative_commit_id.clone(),
        revision_id: revision.revision_id.clone(),
        body: display_body_from_stored(&revision.payload, &blocks),
        blocks,
        project_activity_position: activity
            .project_activity_position
            .parse()
            .map_err(|_| damaged())?,
        proposal_id: None,
        proposal_revision_id: None,
    })
}
