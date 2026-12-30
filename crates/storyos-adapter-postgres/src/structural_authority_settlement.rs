use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, ProjectScope};
use uuid::Uuid;

use crate::command_sequence::{CommitCounters, one_row, unavailable};

mod compensation;
pub(crate) use compensation::{ObservedStructureFrontier, StructureCompensation};

pub(crate) struct StructureTransitionSequences {
    pub author_action_sequence: u64,
    pub authoritative_commit_sequence: u64,
    pub project_activity_position: u64,
    pub authoritative_commit_id: String,
    pub project_activity_event_id: String,
    pub snapshot_id: String,
}

pub(crate) struct CurrentChapterSequences {
    pub author_action_sequence: u64,
    pub project_activity_position: u64,
    pub project_activity_event_id: String,
    pub snapshot_id: String,
}

pub(crate) enum StructureAffectedIdentity<'a> {
    Volume {
        volume_id: &'a str,
    },
    Chapter {
        chapter_id: &'a str,
    },
    ChapterInitialRevision {
        chapter_id: &'a str,
        resulting_revision_id: &'a str,
    },
}

pub(crate) struct StructureCommitBinding<'a> {
    pub prior_manuscript_tree_revision: u64,
    pub resulting_manuscript_tree_revision: u64,
    pub identity: StructureAffectedIdentity<'a>,
}

impl StructureTransitionSequences {
    /// New identities, and the next numbers of `counters`.
    pub(crate) fn new(counters: &mut CommitCounters) -> Self {
        Self {
            author_action_sequence: counters.next_action(),
            authoritative_commit_sequence: counters.next_commit(),
            project_activity_position: counters.next_activity(),
            authoritative_commit_id: Uuid::now_v7().to_string(),
            project_activity_event_id: Uuid::now_v7().to_string(),
            snapshot_id: Uuid::now_v7().to_string(),
        }
    }
}

/// The kind of a tree row that a command renames or restores.
#[derive(Clone, Copy)]
pub(crate) enum TreeObject {
    Volume,
    Chapter,
}

/// Gives the Volume or the Chapter `object_id` the title `title`.
pub(crate) async fn rename_object(
    client: &Client,
    scope: &ProjectScope,
    kind: TreeObject,
    object_id: &str,
    title: &str,
) -> Result<(), ProjectCommandError> {
    let (kind, changed) = match kind {
        TreeObject::Volume => ("volume", "Volume row changed under FOR UPDATE"),
        TreeObject::Chapter => ("chapter", "Chapter row changed under FOR UPDATE"),
    };
    let renamed = client
        .execute(
            "UPDATE storyos.manuscript_objects
                SET title = $3
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = $4::text::uuid AND object_kind = $5",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &title,
                &object_id,
                &kind,
            ],
        )
        .await;
    one_row(renamed, changed)
}

/// Removes the Chapter of `removal` from the tree, with its Volume. The storage key of its place stays.
pub(crate) async fn insert_chapter_removal(
    client: &Client,
    scope: &ProjectScope,
    (chapter_id, volume_id): (&str, Option<&str>),
    receipt_id: &str,
    tree_revision: u64,
) -> Result<(), ProjectCommandError> {
    let inserted = client
        .execute(
            "INSERT INTO storyos.chapter_removal_decisions
               (owner_user_id, project_id, chapter_removal_decision_id, receipt_id,
                chapter_id, volume_id, tree_revision)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::uuid, $7::text::bigint)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &Uuid::now_v7().to_string(),
                &receipt_id,
                &chapter_id,
                &volume_id,
                &tree_revision.to_string(),
            ],
        )
        .await;
    one_row(inserted, "the removal of the Chapter has no row")
}

/// Removes the Volume `volume_id` from the tree. The storage key of its place stays.
pub(crate) async fn insert_volume_removal(
    client: &Client,
    scope: &ProjectScope,
    volume_id: &str,
    receipt_id: &str,
    tree_revision: u64,
) -> Result<(), ProjectCommandError> {
    let inserted = client
        .execute(
            "INSERT INTO storyos.volume_removal_decisions
               (owner_user_id, project_id, volume_removal_decision_id, receipt_id,
                volume_id, tree_revision)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::bigint)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &Uuid::now_v7().to_string(),
                &receipt_id,
                &volume_id,
                &tree_revision.to_string(),
            ],
        )
        .await;
    one_row(inserted, "the removal of the Volume has no row")
}

/// Takes the removal of the Volume or the Chapter `object_id` away, so that it is live again at the
/// place of its storage key. The Undo of a deletion and a restore both write it.
pub(crate) async fn take_removal_away(
    client: &Client,
    scope: &ProjectScope,
    kind: TreeObject,
    object_id: &str,
) -> Result<(), ProjectCommandError> {
    let statement = match kind {
        TreeObject::Volume => {
            "DELETE FROM storyos.volume_removal_decisions
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND volume_id = $3::text::uuid"
        }
        TreeObject::Chapter => {
            "DELETE FROM storyos.chapter_removal_decisions
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND chapter_id = $3::text::uuid"
        }
    };
    let taken = client
        .execute(
            statement,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &object_id,
            ],
        )
        .await;
    one_row(taken, "the removal decision of the tree row did not change")
}

/// Marks the changed Chapters for the passage index, and inserts the Authoritative Commit. The rows of
/// the tree go before this group, because the mark reads them.
pub(crate) async fn persist_structure_commit(
    client: &Client,
    scope: &ProjectScope,
    sequences: &StructureTransitionSequences,
    admission_id: &str,
    receipt_id: &str,
    binding: StructureCommitBinding<'_>,
) -> Result<(), ProjectCommandError> {
    // Only the first Revision of a Chapter gives the Commit a Revision pair.
    let (volume_id, chapter_id, object_id, revision_id) = match binding.identity {
        StructureAffectedIdentity::Volume { volume_id } => (Some(volume_id), None, None, None),
        StructureAffectedIdentity::Chapter { chapter_id } => (None, Some(chapter_id), None, None),
        StructureAffectedIdentity::ChapterInitialRevision {
            chapter_id,
            resulting_revision_id,
        } => (
            None,
            Some(chapter_id),
            Some(chapter_id),
            Some(resulting_revision_id),
        ),
    };
    // A Structure Transition changes the Chapter or the Chapters of the Volume (ADR 0095).
    let changed: Vec<&str> = volume_id.or(chapter_id).into_iter().collect();
    let commit = async {
        client
            .execute(
                "INSERT INTO storyos.authoritative_commits
                   (owner_user_id, project_id, authoritative_commit_id,
                    authoritative_commit_sequence, author_command_admission_id, receipt_id,
                    receipt_result_kind, prior_manuscript_tree_revision,
                    resulting_manuscript_tree_revision, affected_volume_id, affected_chapter_id,
                    manuscript_object_id, resulting_revision_id)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::numeric,
                         $5::text::uuid, $6::text::uuid, 'authoritative_applied',
                         $7::text::numeric, $8::text::numeric, $9::text::uuid, $10::text::uuid,
                         $11::text::uuid, $12::text::uuid)",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &sequences.authoritative_commit_id,
                    &sequences.authoritative_commit_sequence.to_string(),
                    &admission_id,
                    &receipt_id,
                    &binding.prior_manuscript_tree_revision.to_string(),
                    &binding.resulting_manuscript_tree_revision.to_string(),
                    &volume_id,
                    &chapter_id,
                    &object_id,
                    &revision_id,
                ],
            )
            .await
    };
    let (marked, inserted) = tokio::join!(
        biased;
        crate::passage_index_work::mark_passage_index_work(
            client,
            scope,
            crate::passage_index_work::MarkedChapters::Changed(&changed),
        ),
        commit,
    );
    marked.map_err(unavailable)?;
    one_row(inserted, "the Authoritative Commit has no row")
}

/// Moves the base Snapshot of each Editor Session of `editor_session_ids` to its Snapshot of
/// `snapshot_ids` and to the Head of the Chapter `chapter_id`. Gives the number of moved bases.
pub(crate) async fn update_session_bases(
    client: &Client,
    scope: &ProjectScope,
    editor_session_ids: &[&str],
    snapshot_ids: &[&str],
    chapter_id: &str,
    project_activity_position: u64,
) -> Result<u64, ProjectCommandError> {
    client
        .execute(
            "UPDATE storyos.editor_session_base_snapshots AS base
                SET snapshot_id = moved.snapshot_id::uuid,
                    chapter_object_id = head.manuscript_object_id,
                    authoritative_revision_id = head.current_revision_id,
                    project_activity_position = $6::text::numeric,
                    created_at = clock_timestamp()
               FROM unnest($3::text[], $4::text[]) AS moved(editor_session_id, snapshot_id),
                    storyos.authoritative_heads AS head
              WHERE base.owner_user_id = $1::text::uuid
                AND base.project_id = $2::text::uuid
                AND base.editor_session_id = moved.editor_session_id::uuid
                AND head.owner_user_id = $1::text::uuid
                AND head.project_id = $2::text::uuid
                AND head.manuscript_object_id = $5::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &editor_session_ids,
                &snapshot_ids,
                &chapter_id,
                &project_activity_position.to_string(),
            ],
        )
        .await
        .map_err(unavailable)
}

/// The Editor Sessions with their base Snapshot on the Chapter `chapter_id`.
pub(crate) async fn sessions_on_chapter(
    client: &Client,
    scope: &ProjectScope,
    chapter_id: &str,
) -> Result<Vec<String>, ProjectCommandError> {
    let sessions = client
        .query(
            "SELECT editor_session_id::text FROM storyos.editor_session_base_snapshots
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND chapter_object_id = $3::text::uuid
              ORDER BY editor_session_id",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(sessions.iter().map(|row| row.get(/*idx*/ 0)).collect())
}

/// Moves the base Snapshot of each Editor Session of `editor_session_ids` to the Head of
/// `chapter_id`, after the canonical Snapshot of the command. Each base gets a new canonical Snapshot
/// of its own at `project_activity_position`, because the Snapshot ID is the key of a base row and a
/// browser with no stored Activity cursor starts the Activity stream from its base Snapshot.
pub(crate) async fn rebind_sessions(
    client: &Client,
    scope: &ProjectScope,
    editor_session_ids: &[String],
    chapter_id: &str,
    project_activity_position: u64,
) -> Result<(), ProjectCommandError> {
    if editor_session_ids.is_empty() {
        return Ok(());
    }
    let sessions: Vec<&str> = editor_session_ids.iter().map(String::as_str).collect();
    let made: Vec<String> = sessions
        .iter()
        .map(|_| Uuid::now_v7().to_string())
        .collect();
    let snapshots: Vec<&str> = made.iter().map(String::as_str).collect();
    let (made, moved) = tokio::join!(
        biased;
        crate::snapshot::insert_canonical_snapshots(
            client,
            scope,
            &snapshots,
            project_activity_position,
        ),
        update_session_bases(
            client,
            scope,
            &sessions,
            &snapshots,
            chapter_id,
            project_activity_position,
        ),
    );
    made.map_err(unavailable)?;
    if moved? != sessions.len() as u64 {
        return Err(unavailable("the base of an Editor Session did not move"));
    }
    Ok(())
}
