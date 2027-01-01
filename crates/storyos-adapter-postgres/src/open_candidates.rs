//! The open suggestions of Chapters: the pending candidate of each reserved Block (ADR 0117).

use std::collections::HashSet;

use storyos_application::{DeclaredTarget, ProjectScope};
use storyos_core::{
    ContextSufficiency, CurrentPassageAssemblyRecord, DeclaredTargetKind, OpenCandidate,
};

use crate::statement_cache::{Client, GenericClient};

/// Whether `operation` is the open suggestion of its Block. `revision` is the head revision of its
/// `proposal`. A Proposal keeps its base when the Chapter head moves, so an earlier base does not
/// close a candidate (ADR 0064).
macro_rules! open_candidate_condition {
    () => {
        "(proposal.kind = 'block_edit' AND revision.closure = 'open'
          AND revision.generation = 'ready' AND revision.candidate_blocks IS NULL
          AND operation.candidate_blocks IS NULL AND operation.resolution = 'pending'
          AND operation.reservation_state = 'unresolved')"
    };
}
pub(crate) use open_candidate_condition;

/// The Blocks of a Project that an open Proposal reserves.
#[derive(Default)]
pub(crate) struct ReservedBlocks {
    /// The open suggestions of the read Chapters. A change of such a Block is a new version of
    /// its suggestion.
    pub(crate) candidates: Vec<OpenCandidate>,
    /// The Operations of `candidates` that remove their Block (ADR 0116).
    pub(crate) removals: HashSet<String>,
    /// Each other reserved Block, for example of a Reversal Proposal. No call can change it.
    pub(crate) held: HashSet<String>,
}

/// Reads the reserved Blocks of the Project, with the open suggestions of the Chapters
/// `texts_of`, or of every Chapter with `None`. Their order is fixed, because it goes into the
/// request record.
pub(crate) async fn read(
    client: &Client,
    scope: &ProjectScope,
    texts_of: Option<&[&str]>,
) -> Result<ReservedBlocks, tokio_postgres::Error> {
    let rows = client
        .query(
            concat!(
                "SELECT operation.manuscript_block_id::text, proposal.chapter_id::text,
                        revision.base_authoritative_revision_id::text, proposal.proposal_id::text,
                        operation.operation_id::text, revision.revision_id::text,
                        CASE WHEN ",
                open_candidate_condition!(),
                " AND ($3::text[] IS NULL OR proposal.chapter_id::text = ANY($3::text[]))
                             THEN operation.candidate_text END,
                        operation.operation_kind = 'removal'
                   FROM storyos.proposal_operations AS operation
                   JOIN storyos.proposals AS proposal USING (owner_user_id, project_id, proposal_id)
                   LEFT JOIN storyos.proposal_heads AS head
                     USING (owner_user_id, project_id, proposal_id)
                   LEFT JOIN storyos.proposal_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                         revision.revision_id) =
                        (head.owner_user_id, head.project_id, head.proposal_id,
                         head.current_revision_id)
                  WHERE operation.owner_user_id = $1::text::uuid
                    AND operation.project_id = $2::text::uuid
                    AND operation.reservation_state = 'unresolved'
                  ORDER BY operation.operation_id"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &texts_of,
            ],
        )
        .await?;
    let mut reserved = ReservedBlocks::default();
    for row in rows {
        let manuscript_block_id = row.get(/*idx*/ 0);
        match row.get(/*idx*/ 6) {
            Some(candidate_text) => {
                let operation_id: String = row.get(/*idx*/ 4);
                if row.get(/*idx*/ 7) {
                    reserved.removals.insert(operation_id.clone());
                }
                reserved.candidates.push(OpenCandidate {
                    manuscript_block_id,
                    chapter_id: row.get(/*idx*/ 1),
                    base_authoritative_revision_id: row.get(/*idx*/ 2),
                    proposal_id: row.get(/*idx*/ 3),
                    operation_id,
                    revision_id: row.get(/*idx*/ 5),
                    candidate_text,
                });
            }
            None => {
                reserved.held.insert(manuscript_block_id);
            }
        }
    }
    Ok(reserved)
}

/// The Blocks of the Project that have an open suggestion. An edit of the author does not change such a
/// Block (ADR 0125).
pub(crate) async fn suggested_blocks(
    client: &impl GenericClient,
    scope: &ProjectScope,
) -> Result<HashSet<String>, tokio_postgres::Error> {
    let rows = client
        .query(
            "SELECT operation.manuscript_block_id::text
               FROM storyos.proposal_operations AS operation
               JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id,
                     head.current_revision_id)
              WHERE operation.owner_user_id = $1::text::uuid
                AND operation.project_id = $2::text::uuid
                AND operation.reservation_state = 'unresolved'
                AND operation.resolution = 'pending'
                AND revision.closure = 'open'",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await?;
    Ok(rows.iter().map(|row| row.get(/*idx*/ 0)).collect())
}

/// Puts into the requirement of `record` each suggestion of `open` that its request gives the
/// model: one of a Chapter of the Working text, or one that a Selection Reference names.
pub(crate) fn record_shown(record: &mut CurrentPassageAssemblyRecord, open: &[OpenCandidate]) {
    let chapters = storyos_core::request_chapters(record);
    let references = (record.operation_requirement.selection_references.iter()).flatten();
    let named: Vec<_> = references
        .filter_map(|admitted| admitted.candidate())
        .map(|(target, _)| (target.proposal_id, target.operation_id))
        .collect();
    let shown = open.iter().filter(|candidate| {
        (named.iter()).any(|(proposal, operation)| {
            *proposal == candidate.proposal_id && *operation == candidate.operation_id
        }) || (chapters.iter()).any(|chapter| {
            chapter.chapter_id == candidate.chapter_id
                && (chapter.read_blocks.as_ref())
                    .is_none_or(|blocks| blocks.contains(&candidate.manuscript_block_id))
        })
    });
    record.operation_requirement.open_candidates = Some(shown.cloned().collect());
}

/// Gives each open suggestion of `record` its declared target, in the place of its Block.
pub(crate) fn declare(record: &CurrentPassageAssemblyRecord, declared: &mut Vec<DeclaredTarget>) {
    if !matches!(record.sufficiency, ContextSufficiency::Complete) {
        return;
    }
    for candidate in record
        .operation_requirement
        .open_candidates
        .iter()
        .flatten()
    {
        let place = declared.iter().position(|target| {
            target.chapter_id == candidate.chapter_id
                && target.block_id == candidate.manuscript_block_id
        });
        let target = DeclaredTarget {
            chapter_id: candidate.chapter_id.clone(),
            block_id: candidate.manuscript_block_id.clone(),
            base_revision_id: candidate.base_authoritative_revision_id.clone(),
            collection: false,
            kind: DeclaredTargetKind::PendingCandidate,
            extent: storyos_core::BlockExtent::Whole,
            block_text: candidate.candidate_text.clone(),
        };
        match place {
            Some(place) => declared[place] = target,
            None => declared.push(target),
        }
    }
}
