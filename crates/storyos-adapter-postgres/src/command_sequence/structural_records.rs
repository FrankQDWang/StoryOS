//! The record writes that the `Structural` and `ChapterSelection` profiles share (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandEnvelope, ProjectCommandError};

use super::records::insert_applied_activity;
use super::{ActionDisposition, PersistFacts, PersistInput, insert_author_action, unavailable};
use crate::structural_authority_settlement::{
    StructureCommitBinding, StructureTransitionSequences, persist_structure_commit,
    rebind_sessions, update_session_bases,
};

/// The settlement facts that `Structural` and `ChapterSelection` read: the locked Project facts
/// that guard the Project update, and the Activity kind of the command.
pub(crate) struct StructuralInput {
    pub(super) tree_revision: u64,
    pub(super) current_chapter_id: Option<String>,
    pub(super) activity_kind: &'static str,
}

impl PersistInput for StructuralInput {
    fn from_facts(facts: &PersistFacts<'_>) -> Self {
        Self {
            tree_revision: facts.project.tree_revision,
            current_chapter_id: facts.project.current_chapter_id.clone(),
            activity_kind: facts.activity_kind,
        }
    }
}

/// The Editor Session base Snapshots that move.
pub(super) enum SessionBaseRebind<'a> {
    Keep,
    /// The base of each Editor Session moves to the Head of the Chapter and to a Snapshot of its own.
    Sessions {
        editor_session_ids: &'a [String],
        chapter_id: &'a str,
    },
    /// The base of the Editor Session moves to the Head of the Chapter and to the canonical Snapshot
    /// of the settlement. A missing session base is a binding conflict.
    Session {
        editor_session_id: &'a str,
        chapter_id: &'a str,
    },
}

/// The Authoritative Commit of a `Structural` settlement.
pub(super) struct StructureCommit<'a> {
    pub(super) sequences: &'a StructureTransitionSequences,
    pub(super) binding: StructureCommitBinding<'a>,
}

/// The records of one applied Structural Authority Settlement.
pub(super) struct StructuralRecords<'a> {
    pub(super) input: &'a StructuralInput,
    pub(super) resulting_tree_revision: u64,
    pub(super) resulting_current_chapter_id: Option<&'a str>,
    pub(super) author_action_sequence: u64,
    pub(super) project_activity_position: u64,
    pub(super) project_activity_event_id: &'a str,
    pub(super) snapshot_id: &'a str,
    /// The command fields of the Activity payload.
    pub(super) activity: serde_json::Value,
    /// The profile field that the Activity payload adds.
    pub(super) activity_field: (&'static str, String),
    /// `ChapterSelection` has no Authoritative Commit.
    pub(super) commit: Option<StructureCommit<'a>>,
    pub(super) session_base: SessionBaseRebind<'a>,
}

/// Writes the guarded Project update, the Activity record, the Authoritative Commit, the Forward
/// Author Action, the canonical Snapshot, and the session base rebind. They go together, in this order.
pub(super) async fn persist_structural_records(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    records: StructuralRecords<'_>,
) -> Result<(), ProjectCommandError> {
    let scope = &envelope.project_scope;
    let ids = &envelope.ids;
    let prior = records.input;
    let position = records.project_activity_position;
    let commit_id = records
        .commit
        .as_ref()
        .map(|commit| commit.sequences.authoritative_commit_id.as_str());
    let project = async {
        client
            .execute(
                "UPDATE storyos.projects
                    SET tree_revision = $3::text::bigint, current_chapter_id = $5::text::uuid
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND tree_revision = $4::text::bigint
                    AND current_chapter_id IS NOT DISTINCT FROM $6::text::uuid",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &records.resulting_tree_revision.to_string(),
                    &prior.tree_revision.to_string(),
                    &records.resulting_current_chapter_id,
                    &prior.current_chapter_id,
                ],
            )
            .await
    };
    let commit = async {
        let Some(StructureCommit { sequences, binding }) = records.commit else {
            return Ok(());
        };
        persist_structure_commit(
            client,
            scope,
            sequences,
            &ids.author_command_admission_id,
            &ids.receipt_id,
            binding,
        )
        .await
    };
    let session_base = async {
        match records.session_base {
            SessionBaseRebind::Keep => Ok(()),
            SessionBaseRebind::Sessions {
                editor_session_ids,
                chapter_id,
            } => rebind_sessions(client, scope, editor_session_ids, chapter_id, position).await,
            SessionBaseRebind::Session {
                editor_session_id,
                chapter_id,
            } => {
                let moved = update_session_bases(
                    client,
                    scope,
                    &[editor_session_id],
                    &[records.snapshot_id],
                    chapter_id,
                    position,
                )
                .await?;
                match moved {
                    1 => Ok(()),
                    _ => Err(ProjectCommandError::BindingConflict),
                }
            }
        }
    };
    let activity_fields = [records.activity_field];
    let (updated, activity, commit, action, snapshot, session_base) = tokio::join!(
        biased;
        project,
        insert_applied_activity(
            client,
            envelope,
            prior.activity_kind,
            position,
            records.project_activity_event_id,
            records.activity,
            &activity_fields,
        ),
        commit,
        insert_author_action(
            client,
            scope,
            records.author_action_sequence,
            &ActionDisposition::Forward,
            commit_id,
            &ids.receipt_id,
        ),
        crate::snapshot::persist_canonical_snapshot(client, scope, records.snapshot_id, position),
        session_base,
    );
    if updated.map_err(unavailable)? != 1 {
        return Err(unavailable(
            "tree revision or Current Chapter changed under FOR UPDATE",
        ));
    }
    activity?;
    commit.map_err(unavailable)?;
    action?;
    snapshot.map_err(unavailable)?;
    session_base
}
