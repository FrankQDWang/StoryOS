//! The reads of one Author Edit. Each key of a read is in the request, so the reads go in one trip
//! to the database (ADR 0163).

use std::time::SystemTime;

use storyos_application::{ApplyAuthorEditCommand, ProjectCommandError, ProjectScope};

use super::takes_back::{NamedActions, named_actions};
use super::uses_versioned_payload;
use crate::author_edit_proposal::{LoadedProposalHeads, load_chapter_proposal_heads};
use crate::chapter_capture_schedule::chapter_due_at;
use crate::command_sequence::{CommitCounters, read_commit_counters, unavailable};
use crate::manuscript_block::load_revision_member_ids;
use crate::statement_cache::Client;

pub(crate) struct AuthorEditReads {
    pub(super) head: LockedHead,
    pub(super) proposals: LoadedProposalHeads,
    /// The facts of an edit of the Blocks. `None` for another edit.
    pub(super) blocks: Option<BlockReads>,
    /// The open Author Actions from the one that the save takes back. `None` for another save.
    pub(super) named_actions: Option<NamedActions>,
    /// The last used numbers of the Project, under their lock.
    pub(super) counters: CommitCounters,
}

/// The Authoritative Head of the Chapter, under its lock.
pub(super) struct LockedHead {
    pub(super) revision_id: String,
    pub(super) body: String,
    pub(super) chapter_removed: bool,
}

pub(super) struct BlockReads {
    /// The Blocks of the expected Revision, in order.
    pub(super) expected_member_ids: Vec<String>,
    pub(super) capture_due_at: SystemTime,
}

/// The statements go in the order of the locks: the Head, and then the counters.
pub(super) async fn read_author_edit(
    client: &Client,
    command: &ApplyAuthorEditCommand,
) -> Result<AuthorEditReads, ProjectCommandError> {
    let scope = &command.project_scope;
    let (head, proposals, blocks, named_actions, counters) = tokio::join!(
        biased;
        read_head(client, scope, &command.chapter_id),
        load_chapter_proposal_heads(client, command),
        async {
            match uses_versioned_payload(command) {
                true => read_blocks(client, command).await.map(Some),
                false => Ok(None),
            }
        },
        named_actions(client, command),
        read_commit_counters(client, scope),
    );
    Ok(AuthorEditReads {
        head: head?,
        proposals: proposals?,
        blocks: blocks?,
        named_actions: named_actions?,
        counters: counters?,
    })
}

async fn read_head(
    client: &Client,
    scope: &ProjectScope,
    chapter_id: &str,
) -> Result<LockedHead, ProjectCommandError> {
    let row = client
        .query_opt(
            "SELECT head.current_revision_id::text,
                    convert_from(payload.canonical_bytes, 'UTF8'),
                    EXISTS (
                      SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                       WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                             (head.owner_user_id, head.project_id, head.manuscript_object_id)
                    )
               FROM storyos.authoritative_heads AS head
               JOIN storyos.authoritative_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id,
                     revision.manuscript_object_id, revision.revision_id) =
                    (head.owner_user_id, head.project_id,
                     head.manuscript_object_id, head.current_revision_id)
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE head.owner_user_id = $1::text::uuid
                AND head.project_id = $2::text::uuid
                AND head.manuscript_object_id = $3::text::uuid
                FOR UPDATE OF head",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(ProjectCommandError::BindingConflict)?;
    Ok(LockedHead {
        revision_id: row.get(/*idx*/ 0),
        body: row.get(/*idx*/ 1),
        chapter_removed: row.get(/*idx*/ 2),
    })
}

async fn read_blocks(
    client: &Client,
    command: &ApplyAuthorEditCommand,
) -> Result<BlockReads, ProjectCommandError> {
    let scope = &command.project_scope;
    let (expected_member_ids, capture_due_at) = tokio::join!(
        biased;
        load_revision_member_ids(
            client,
            scope.owner_user_id.as_ref(),
            scope.project_id.as_ref(),
            &command.chapter_id,
            &command.expected_authoritative_revision_id,
        ),
        chapter_due_at(client, scope, &command.chapter_id),
    );
    Ok(BlockReads {
        expected_member_ids: expected_member_ids.map_err(unavailable)?,
        capture_due_at: capture_due_at.map_err(unavailable)?,
    })
}
