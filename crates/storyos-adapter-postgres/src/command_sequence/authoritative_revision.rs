//! The `AuthoritativeRevision` settlement profile: one new Authoritative Revision of a Chapter
//! with its Commit, Author Action, Activity record, session base, and canonical Snapshot
//! (ADR 0076).

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{
    AuthorCommandAdmissionIds, AuthoritativeAppliedIds, EditorSession, EditorSessionError,
    ProjectCommandEnvelope, ProjectCommandError, ProjectScope, RevisionApplied,
};
use storyos_core::ManuscriptBlock;
use uuid::Uuid;

use super::{
    CommitCounters, SettlementProfile, SingleRecordSet, allocate_commit_counters,
    insert_author_action, unavailable,
};
use crate::chapter_capture_schedule::{chapter_due_at, write_due};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::editor_session::session_reads;
use crate::manuscript_block::{
    blocks_from_stored_payload, copy_or_upgrade_revision_members, display_body_from_stored,
    load_revision_member_ids, persist_revision_members_from_blocks,
};
use crate::passage_index_work::{MarkedChapters, mark_passage_index_work};
use crate::snapshot::persist_canonical_snapshot;

/// The scope sequences and identities that one new Authoritative Revision uses.
pub(crate) struct RevisionSequences {
    pub(crate) author_action_sequence: u64,
    authoritative_commit_sequence: u64,
    pub(crate) project_activity_position: u64,
    pub(crate) ids: AuthoritativeAppliedIds,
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
    CopyFrom(String),
    /// These Blocks of a versioned edit.
    Blocks(Vec<ManuscriptBlock>),
}

/// The applied writes of one command of the profile. The profile writes every authority record.
pub(crate) struct RevisionWrite<E> {
    pub(crate) effect: E,
    pub(crate) chapter_id: String,
    /// The current head that the new Revision replaces: its parent, and the guard of the Head and
    /// session base updates.
    pub(crate) prior_revision_id: String,
    /// The canonical bytes of the new Revision payload.
    pub(crate) payload: String,
    pub(crate) members: RevisionMembers,
    pub(crate) disposition: ActionDisposition,
    /// The Editor Session whose base Snapshot moves to the new Revision.
    pub(crate) editor_session_id: String,
    pub(crate) session_base: RevisionBase,
    /// The response of the command has the Editor Session state after a base move (ADR 0106). The
    /// response of Author Undo has no state, so Undo reads no Editor Session.
    pub(crate) reports_session: bool,
}

impl<E> RevisionWrite<E> {
    /// The effect, and the write without it, which two steps can share.
    fn split_effect(self) -> (E, RevisionWrite<()>) {
        let write = RevisionWrite {
            effect: (),
            chapter_id: self.chapter_id,
            prior_revision_id: self.prior_revision_id,
            payload: self.payload,
            members: self.members,
            disposition: self.disposition,
            editor_session_id: self.editor_session_id,
            session_base: self.session_base,
            reports_session: self.reports_session,
        };
        (self.effect, write)
    }
}

pub(crate) struct AuthoritativeRevision;

impl SingleRecordSet for AuthoritativeRevision {
    async fn allocate(
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<RevisionSequences, ProjectCommandError> {
        let CommitCounters {
            author_action_sequence,
            authoritative_commit_sequence,
            project_activity_position,
        } = allocate_commit_counters(client, scope).await?;
        Ok(RevisionSequences {
            author_action_sequence,
            authoritative_commit_sequence,
            project_activity_position,
            ids: AuthoritativeAppliedIds {
                revision_id: Uuid::now_v7().to_string(),
                payload_id: Uuid::now_v7().to_string(),
                authoritative_commit_id: Uuid::now_v7().to_string(),
                project_activity_event_id: Uuid::now_v7().to_string(),
            },
        })
    }
}

impl SettlementProfile for AuthoritativeRevision {
    type Sequences = RevisionSequences;
    type Write<E: Send> = RevisionWrite<E>;
    type Applied<E: Send> = RevisionApplied<E>;
    type Input = ();

    fn commit_ids(sequences: &RevisionSequences) -> Vec<String> {
        vec![sequences.ids.authoritative_commit_id.clone()]
    }

    fn revision_ids(sequences: &RevisionSequences) -> Vec<String> {
        vec![sequences.ids.revision_id.clone()]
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

/// Writes the new Revision and its authority records after the Domain Receipt.
///
/// The statements go in two groups. No statement uses an answer of its own group, so a group is
/// one trip to the database. Each group takes its results in the order of its statements, so the
/// error is the error of the statement that failed, not the `25P02` of a statement after it.
pub(crate) async fn write_revision<E>(
    client: &Client,
    scope: &ProjectScope,
    ids: &AuthorCommandAdmissionIds,
    sequences: RevisionSequences,
    write: RevisionWrite<E>,
) -> Result<RevisionApplied<E>, ProjectCommandError> {
    let (effect, write) = write.split_effect();
    // The boxes keep the future of each command small on the stack.
    let due_at = Box::pin(write_text(client, scope, &sequences.ids, &write)).await?;
    let (blocks, session) = Box::pin(write_authority(
        client, scope, ids, &sequences, &write, due_at,
    ))
    .await?;
    Ok(RevisionApplied {
        effect,
        body: display_body_from_stored(&write.payload, &blocks),
        blocks,
        session: session.map(Box::new),
        ids: sequences.ids,
        author_action_sequence: sequences.author_action_sequence,
        project_activity_position: sequences.project_activity_position,
    })
}

/// The first group: the text, the Revision, and its members. It gives the due time of the capture
/// of the Chapter. The members are last, because a copy from a Revision with no members sends more
/// statements.
async fn write_text(
    client: &Client,
    scope: &ProjectScope,
    revision: &AuthoritativeAppliedIds,
    write: &RevisionWrite<()>,
) -> Result<SystemTime, ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let payload_row = async {
        client
            .execute(
                "INSERT INTO storyos.authoritative_payloads
                   (owner_user_id, project_id, payload_id, canonical_bytes)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, convert_to($4, 'UTF8'))",
                &[
                    &owner_user_id,
                    &project_id,
                    &revision.payload_id,
                    &write.payload,
                ],
            )
            .await
    };
    let revision_row = async {
        client
            .execute(
                "INSERT INTO storyos.authoritative_revisions
                   (owner_user_id, project_id, manuscript_object_id, revision_id, payload_id)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid)",
                &[
                    &owner_user_id,
                    &project_id,
                    &write.chapter_id,
                    &revision.revision_id,
                    &revision.payload_id,
                ],
            )
            .await
    };
    let member_rows = async {
        match &write.members {
            RevisionMembers::CopyFrom(source_revision_id) => {
                copy_or_upgrade_revision_members(
                    client,
                    owner_user_id,
                    project_id,
                    &write.chapter_id,
                    source_revision_id,
                    &revision.revision_id,
                )
                .await
            }
            RevisionMembers::Blocks(blocks) => {
                persist_revision_members_from_blocks(
                    client,
                    owner_user_id,
                    project_id,
                    &write.chapter_id,
                    &revision.revision_id,
                    blocks,
                )
                .await
            }
        }
    };
    let (payload_row, revision_row, due_at, member_rows) = tokio::join!(
        biased;
        payload_row,
        revision_row,
        chapter_due_at(client, scope, &write.chapter_id),
        member_rows,
    );
    payload_row.map_err(unavailable)?;
    revision_row.map_err(unavailable)?;
    let due_at = due_at.map_err(unavailable)?;
    if member_rows.map_err(unavailable)? == 0 {
        return Err(unavailable("the new revision members were not copied"));
    }
    Ok(due_at)
}

/// The second group: the records that make the Revision the head of its Chapter, and the reads of
/// the response, which come after each write of the command.
async fn write_authority(
    client: &Client,
    scope: &ProjectScope,
    ids: &AuthorCommandAdmissionIds,
    sequences: &RevisionSequences,
    write: &RevisionWrite<()>,
    due_at: SystemTime,
) -> Result<(Vec<ManuscriptBlock>, Option<EditorSession>), ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let revision = &sequences.ids;
    let author_action_sequence = sequences.author_action_sequence.to_string();
    let position = sequences.project_activity_position.to_string();
    let base_snapshot_id = Uuid::now_v7().to_string();
    let envelope_row = async {
        client
            .execute(
                "INSERT INTO storyos.authoritative_revision_envelopes
                   (owner_user_id, project_id, manuscript_object_id, revision_id, parent_revision_id,
                    schema_revision, creator_kind, creator_ref, receipt_id, receipt_result_kind,
                    cause_kind, payload_digest)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid, 'storyos.authoritative-revision-envelope.v1',
                         'author_command_admission', $6::text::uuid, $7::text::uuid,
                         'authoritative_applied', 'direct_author_action', $8)",
                &[
                    &owner_user_id,
                    &project_id,
                    &write.chapter_id,
                    &revision.revision_id,
                    &write.prior_revision_id,
                    &ids.author_command_admission_id,
                    &ids.receipt_id,
                    &crate::author_edit::sha256_hex(write.payload.as_bytes()),
                ],
            )
            .await
    };
    let head_updates = async {
        client
            .execute(
                "UPDATE storyos.authoritative_heads SET current_revision_id = $4::text::uuid
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND manuscript_object_id = $3::text::uuid
                    AND current_revision_id = $5::text::uuid",
                &[
                    &owner_user_id,
                    &project_id,
                    &write.chapter_id,
                    &revision.revision_id,
                    &write.prior_revision_id,
                ],
            )
            .await
    };
    let commit_row = async {
        client
            .execute(
                "INSERT INTO storyos.authoritative_commits
                   (owner_user_id, project_id, authoritative_commit_id, authoritative_commit_sequence,
                    manuscript_object_id, prior_revision_id, resulting_revision_id,
                    author_command_admission_id, receipt_id, receipt_result_kind)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::numeric,
                         $5::text::uuid, $6::text::uuid, $7::text::uuid, $8::text::uuid,
                         $9::text::uuid, 'authoritative_applied')",
                &[
                    &owner_user_id,
                    &project_id,
                    &revision.authoritative_commit_id,
                    &sequences.authoritative_commit_sequence.to_string(),
                    &write.chapter_id,
                    &write.prior_revision_id,
                    &revision.revision_id,
                    &ids.author_command_admission_id,
                    &ids.receipt_id,
                ],
            )
            .await
    };
    let event_row = async {
        client
            .execute(
                "INSERT INTO storyos.project_activity_events
                   (owner_user_id, project_id, project_activity_position,
                    project_activity_event_id, event_kind, receipt_id,
                    receipt_result_kind, authoritative_commit_id,
                    resulting_revision_id, author_action_sequence)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric,
                         $4::text::uuid, 'authoritative_author_edit_applied',
                         $5::text::uuid, 'authoritative_applied', $6::text::uuid,
                         $7::text::uuid, $8::text::numeric)",
                &[
                    &owner_user_id,
                    &project_id,
                    &position,
                    &revision.project_activity_event_id,
                    &ids.receipt_id,
                    &revision.authoritative_commit_id,
                    &revision.revision_id,
                    &author_action_sequence,
                ],
            )
            .await
    };
    let base_updates = async {
        client
            .execute(
                "UPDATE storyos.editor_session_base_snapshots AS snapshot
                    SET snapshot_id = $4::text::uuid,
                        authoritative_revision_id = $5::text::uuid,
                        project_activity_position = $6::text::numeric,
                        created_at = clock_timestamp()
                  WHERE snapshot.owner_user_id = $1::text::uuid
                    AND snapshot.project_id = $2::text::uuid
                    AND snapshot.editor_session_id = $3::text::uuid
                    AND snapshot.chapter_object_id = $8::text::uuid
                    AND ($9::bool OR snapshot.authoritative_revision_id = $7::text::uuid)",
                &[
                    &owner_user_id,
                    &project_id,
                    &write.editor_session_id,
                    &base_snapshot_id,
                    &revision.revision_id,
                    &position,
                    &write.prior_revision_id,
                    &write.chapter_id,
                    &matches!(write.session_base, RevisionBase::Required),
                ],
            )
            .await
    };
    // The command wrote the members of its Blocks, so it does not read them back.
    let member_ids = async {
        match &write.members {
            RevisionMembers::CopyFrom(_) => {
                load_revision_member_ids(
                    client,
                    owner_user_id,
                    project_id,
                    &write.chapter_id,
                    &revision.revision_id,
                )
                .await
            }
            RevisionMembers::Blocks(blocks) => Ok(blocks
                .iter()
                .map(|block| block.manuscript_block_id.clone())
                .collect()),
        }
    };
    let session = async {
        match write.reports_session {
            true => session_reads(client, scope, &write.editor_session_id)
                .await
                .map(Some),
            false => Ok(None),
        }
    };
    let changed = [write.chapter_id.as_str()];
    let (
        envelope_row,
        head_updates,
        index_work,
        capture_work,
        commit_row,
        action_row,
        event_row,
        base_updates,
        snapshot_rows,
        member_ids,
        session,
    ) = tokio::join!(
        biased;
        envelope_row,
        head_updates,
        mark_passage_index_work(client, scope, MarkedChapters::Changed(&changed)),
        write_due(client, scope, &write.chapter_id, due_at),
        commit_row,
        insert_author_action(
            client,
            scope,
            sequences.author_action_sequence,
            &write.disposition,
            Some(&revision.authoritative_commit_id),
            &ids.receipt_id,
        ),
        event_row,
        base_updates,
        persist_canonical_snapshot(
            client,
            scope,
            &base_snapshot_id,
            sequences.project_activity_position,
        ),
        member_ids,
        session,
    );
    envelope_row.map_err(unavailable)?;
    if head_updates.map_err(unavailable)? != 1 {
        return Err(ProjectCommandError::BindingConflict);
    }
    index_work.map_err(unavailable)?;
    capture_work.map_err(unavailable)?;
    commit_row.map_err(unavailable)?;
    action_row?;
    event_row.map_err(unavailable)?;
    let base_moved = base_updates.map_err(unavailable)? == 1;
    match write.session_base {
        RevisionBase::WhenOnPrior => {}
        RevisionBase::Required => {
            if !base_moved {
                return Err(ProjectCommandError::BindingConflict);
            }
        }
    }
    snapshot_rows.map_err(unavailable)?;
    let blocks = blocks_from_stored_payload(&write.payload, &member_ids.map_err(unavailable)?);
    // The Editor Session is on the new Revision only after a move of its base.
    let session = session
        .and_then(|reads| match reads {
            Some(reads) if base_moved => reads.session(&write.editor_session_id, blocks.clone()),
            Some(_) | None => Ok(None),
        })
        .map_err(|error| match error {
            EditorSessionError::Unavailable(source) => ProjectCommandError::Unavailable(source),
            _ => ProjectCommandError::BindingConflict,
        })?;
    Ok((blocks, session))
}
