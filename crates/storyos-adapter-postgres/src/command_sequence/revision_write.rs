//! The writes of one Authoritative Revision after its Domain Receipt.
//!
//! The statements go together, in one trip to the database, when the command read the due time of the
//! capture before. No other statement uses an answer of another one. Their results are examined in the order of the statements, so the error is the error
//! of the statement that failed, not the `25P02` of a statement after it. A count that refuses the
//! command is examined at the place of its statement in that order.

use std::time::SystemTime;

use storyos_application::{
    AuthorCommandAdmissionIds, EditorSessionError, ProjectCommandError, ProjectScope,
    RevisionApplied,
};
use uuid::Uuid;

use super::authoritative_revision::{
    RevisionBase, RevisionMembers, RevisionSequences, RevisionWrite,
};
use super::{insert_author_action, unavailable};
use crate::chapter_capture_schedule::{chapter_due_at, write_due};
use crate::editor_session::{SessionReads, session_reads};
use crate::manuscript_block::{
    blocks_from_stored_payload, copy_revision_members, display_body_from_stored,
    load_revision_member_ids, persist_revision_members_from_blocks, stored_block_ids,
    upgrade_and_copy_revision_members,
};
use crate::passage_index_work::{MarkedChapters, mark_passage_index_work};
use crate::snapshot::persist_canonical_snapshot;
use crate::statement_cache::Client;

impl<E> RevisionWrite<E> {
    /// The effect, and the write without it. The futures of a group borrow the write, so they are
    /// `Send` only when the effect is `Sync`, and a command does not promise that.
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
            capture_due_at: self.capture_due_at,
            reports_session: self.reports_session,
        };
        (self.effect, write)
    }
}

/// Writes the new Revision and its authority records after the Domain Receipt.
pub(crate) async fn write_revision<E>(
    client: &Client,
    scope: &ProjectScope,
    ids: &AuthorCommandAdmissionIds,
    sequences: RevisionSequences,
    write: RevisionWrite<E>,
) -> Result<RevisionApplied<E>, ProjectCommandError> {
    let (effect, write) = write.split_effect();
    // The box keeps the future of each command small on the stack.
    let (copied_members, authority) = Box::pin(async {
        let head = write_head(client, scope, ids, &sequences, &write);
        match write.capture_due_at {
            Some(due_at) => {
                let (head, authority) = tokio::join!(
                    biased;
                    head,
                    write_authority(client, scope, ids, &sequences, &write, due_at),
                );
                Ok::<_, ProjectCommandError>((head?, authority?))
            }
            None => {
                let (head, due_at) = tokio::join!(
                    biased;
                    head,
                    chapter_due_at(client, scope, &write.chapter_id),
                );
                let copied_members = head?;
                let due_at = due_at.map_err(unavailable)?;
                let authority =
                    write_authority(client, scope, ids, &sequences, &write, due_at).await?;
                Ok((copied_members, authority))
            }
        }
    })
    .await?;
    let WrittenAuthority {
        base_moved,
        mut member_ids,
        mut session,
    } = authority;
    if !copied_members {
        member_ids = upgraded_member_ids(client, scope, &sequences, &write).await?;
    }
    let blocks = blocks_from_stored_payload(&write.payload, &member_ids);
    if session.is_none() && write.reports_session && base_moved {
        let reads = session_reads(client, scope, &write.editor_session_id).await;
        session = Some(reads.map_err(session_problem)?);
    }
    let session = match session {
        Some(reads) => reads
            .session(client, scope, &write.editor_session_id, blocks.clone())
            .await
            .map_err(session_problem)?,
        None => None,
    };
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

/// The text, the Revision with its members, and the move of the Chapter head to it. It gives
/// `false` when the Revision to copy has no members.
async fn write_head(
    client: &Client,
    scope: &ProjectScope,
    ids: &AuthorCommandAdmissionIds,
    sequences: &RevisionSequences,
    write: &RevisionWrite<()>,
) -> Result<bool, ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let revision = &sequences.ids;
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
                copy_revision_members(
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
    let changed = [write.chapter_id.as_str()];
    let (payload_row, revision_row, member_rows, envelope_row, head_updates, index_work) = tokio::join!(
        biased;
        payload_row,
        revision_row,
        member_rows,
        envelope_row,
        head_updates,
        mark_passage_index_work(client, scope, MarkedChapters::Changed(&changed)),
    );
    payload_row.map_err(unavailable)?;
    revision_row.map_err(unavailable)?;
    let has_members = member_rows.map_err(unavailable)? > 0;
    envelope_row.map_err(unavailable)?;
    if head_updates.map_err(unavailable)? != 1 {
        return Err(ProjectCommandError::BindingConflict);
    }
    index_work.map_err(unavailable)?;
    Ok(has_members)
}

/// Gives the earlier Revision that the write copies its one Block, and copies it. It gives the
/// Block identities of the new Revision.
async fn upgraded_member_ids(
    client: &Client,
    scope: &ProjectScope,
    sequences: &RevisionSequences,
    write: &RevisionWrite<()>,
) -> Result<Vec<String>, ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let revision_id = &sequences.ids.revision_id;
    let copied = match &write.members {
        RevisionMembers::CopyFrom(source_revision_id) => upgrade_and_copy_revision_members(
            client,
            owner_user_id,
            project_id,
            &write.chapter_id,
            source_revision_id,
            revision_id,
        )
        .await
        .map_err(unavailable)?,
        RevisionMembers::Blocks(_) => 0,
    };
    if copied == 0 {
        return Err(unavailable("the new revision members were not copied"));
    }
    load_revision_member_ids(
        client,
        owner_user_id,
        project_id,
        &write.chapter_id,
        revision_id,
    )
    .await
    .map_err(unavailable)
}

/// The answers of `write_authority`.
struct WrittenAuthority {
    base_moved: bool,
    /// The Block identities of the new Revision, in order.
    member_ids: Vec<String>,
    /// `None` when the base of the Session can stay, or when the response has no Session.
    session: Option<SessionReads>,
}

/// The records of the commit, and the reads of the response, which come after each write of the
/// profile.
async fn write_authority(
    client: &Client,
    scope: &ProjectScope,
    ids: &AuthorCommandAdmissionIds,
    sequences: &RevisionSequences,
    write: &RevisionWrite<()>,
    due_at: SystemTime,
) -> Result<WrittenAuthority, ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let revision = &sequences.ids;
    let author_action_sequence = sequences.author_action_sequence.to_string();
    let position = sequences.project_activity_position.to_string();
    let base_snapshot_id = Uuid::now_v7().to_string();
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
    let written_ids = match &write.members {
        RevisionMembers::CopyFrom(_) => None,
        RevisionMembers::Blocks(blocks) => stored_block_ids(blocks),
    };
    let member_ids = async {
        match written_ids {
            Some(ids) => Ok(ids),
            None => {
                load_revision_member_ids(
                    client,
                    owner_user_id,
                    project_id,
                    &write.chapter_id,
                    &revision.revision_id,
                )
                .await
            }
        }
    };
    // A required base moves, or the command is refused, so the reads after the move can go with it.
    // The base of an Acceptance can stay, and then the Session has no read.
    let required = matches!(write.session_base, RevisionBase::Required);
    let session = async {
        match write.reports_session && required {
            true => session_reads(client, scope, &write.editor_session_id)
                .await
                .map(Some),
            false => Ok(None),
        }
    };
    let (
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
    capture_work.map_err(unavailable)?;
    commit_row.map_err(unavailable)?;
    action_row?;
    event_row.map_err(unavailable)?;
    let base_moved = base_updates.map_err(unavailable)? == 1;
    if required && !base_moved {
        return Err(ProjectCommandError::BindingConflict);
    }
    snapshot_rows.map_err(unavailable)?;
    Ok(WrittenAuthority {
        base_moved,
        member_ids: member_ids.map_err(unavailable)?,
        session: session.map_err(session_problem)?,
    })
}

fn session_problem(error: EditorSessionError) -> ProjectCommandError {
    match error {
        EditorSessionError::Unavailable(source) => ProjectCommandError::Unavailable(source),
        _ => ProjectCommandError::BindingConflict,
    }
}
