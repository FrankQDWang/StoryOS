use crate::agent_run_work::complete_unavailable;
use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{
    ContextSourceClass, ContextSufficiency, CurrentPassageAssemblyRecord, OpenBlockProposal,
    OpenBlockProposalResult, open_block_proposal,
};

pub(crate) struct AdmittedTarget {
    pub chapter_id: String,
    pub collection: bool,
    pub block_id: String,
    pub revision_id: String,
    pub block_text: String,
}

struct TargetBinding<'a> {
    chapter_id: &'a str,
    revision_id: Option<&'a str>,
    block_ids: Option<&'a [String]>,
}

/// The Head of a live Chapter: the text of each Block, and the reserved Blocks of a call.
pub(crate) struct CurrentChapter {
    pub revision_id: String,
    texts: std::collections::BTreeMap<String, String>,
    reserved: Vec<String>,
}

/// The primary Context Assembly record of the active decision of the Run.
pub(crate) async fn active_record(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Option<CurrentPassageAssemblyRecord>, CompleteAgentRunError> {
    let row = client
        .query_one(
            "SELECT payload::text FROM storyos.operation_requirements
          WHERE owner_user_id=$1::text::uuid AND project_id=$2::text::uuid
            AND run_id=$3::text::uuid AND requirement_role='primary'
            AND decision_position=(SELECT active_decision_position FROM storyos.agent_runs
              WHERE owner_user_id=$1::text::uuid AND project_id=$2::text::uuid AND run_id=$3::text::uuid)",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let payload: serde_json::Value = serde_json::from_str(&row.get::<_, String>(0))
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(storyos_core::decode_assembly_record(&payload))
}

/// The Writing Scope of the active decision of the Run.
pub(crate) async fn step_scope(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Option<storyos_core::WritingScope>, CompleteAgentRunError> {
    let record = active_record(client, claim).await?;
    Ok(record.and_then(|record| record.operation_requirement.writing_scope))
}

pub(crate) async fn load_admitted_targets(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    chapter_id: &str,
    record: &CurrentPassageAssemblyRecord,
) -> Result<Vec<AdmittedTarget>, CompleteAgentRunError> {
    if let Some(collection) = &record.operation_requirement.passage_targets {
        if record.operation_requirement.chapter_id.as_deref() != Some(chapter_id) {
            return Ok(Vec::new());
        }
        let mut admitted = Vec::new();
        for target in collection {
            let binding = TargetBinding {
                chapter_id: &target.chapter_id,
                revision_id: Some(&target.base_authoritative_revision_id),
                block_ids: Some(&target.manuscript_block_ids),
            };
            let members =
                load_record_targets(client, claim, &target.chapter_id, record, binding).await?;
            if members.len() != target.manuscript_block_ids.len() {
                return Ok(Vec::new());
            }
            admitted.extend(members.into_iter().map(|mut member| {
                member.collection = true;
                member
            }));
        }
        return Ok(admitted);
    }
    let requirement = &record.operation_requirement;
    let Some(record_chapter_id) = requirement.chapter_id.as_deref() else {
        return Ok(Vec::new());
    };
    let binding = TargetBinding {
        chapter_id: record_chapter_id,
        revision_id: requirement.chapter_revision_id.as_deref(),
        block_ids: requirement.proposal_target_block_ids.as_deref(),
    };
    load_record_targets(client, claim, chapter_id, record, binding).await
}

async fn load_record_targets(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    chapter_id: &str,
    record: &CurrentPassageAssemblyRecord,
    binding: TargetBinding<'_>,
) -> Result<Vec<AdmittedTarget>, CompleteAgentRunError> {
    let requirement = &record.operation_requirement;
    let Some(revision_id) = binding.revision_id else {
        return Ok(Vec::new());
    };
    if requirement.run_id != claim.run_id
        || requirement.owner_user_id != claim.project_scope.owner_user_id.as_ref()
        || requirement.project_id != claim.project_scope.project_id.as_ref()
        || binding.chapter_id != chapter_id
        || !matches!(record.sufficiency, ContextSufficiency::Complete)
        || !record.selected.iter().any(|source| {
            source.source_class == ContextSourceClass::WorkingTarget
                && source.source_version == revision_id
        })
    {
        return Ok(Vec::new());
    }
    // The member array is NULL when the Revision has no member, so the payload stays undecoded.
    let row = client
        .query_opt(
            "SELECT membership.block_ids, convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_revisions AS revision
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              CROSS JOIN LATERAL (
                SELECT array_agg(member.manuscript_block_id::text
                                 ORDER BY member.block_order) AS block_ids
                  FROM storyos.manuscript_revision_members AS member
                 WHERE (member.owner_user_id, member.project_id, member.manuscript_object_id,
                        member.revision_id) =
                       (revision.owner_user_id, revision.project_id,
                        revision.manuscript_object_id, revision.revision_id)
              ) AS membership
              WHERE revision.owner_user_id = $1::text::uuid
                AND revision.project_id = $2::text::uuid
                AND revision.manuscript_object_id = $3::text::uuid
                AND revision.revision_id = $4::text::uuid
                AND membership.block_ids IS NOT NULL",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &chapter_id,
                &revision_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let Some(row) = row else {
        return Ok(Vec::new());
    };
    let ids: Vec<String> = row.get(/*idx*/ 0);
    let stored: String = row.get(/*idx*/ 1);
    let blocks = crate::manuscript_block::blocks_from_stored_payload(&stored, &ids);
    if blocks.len() != ids.len() {
        return Ok(Vec::new());
    }
    let all: Vec<AdmittedTarget> = ids
        .into_iter()
        .zip(blocks)
        .map(|(block_id, block)| AdmittedTarget {
            chapter_id: chapter_id.to_owned(),
            collection: false,
            block_id,
            revision_id: revision_id.to_owned(),
            block_text: block.text,
        })
        .collect();
    let Some(selected_ids) = binding.block_ids else {
        return Ok(if all.len() == 1 { all } else { Vec::new() });
    };
    let mut by_id: std::collections::BTreeMap<_, _> = all
        .into_iter()
        .map(|target| (target.block_id.clone(), target))
        .collect();
    Ok(selected_ids
        .iter()
        .map(|id| by_id.remove(id))
        .collect::<Option<Vec<_>>>()
        .unwrap_or_default())
}

/// Reads the Head of the Chapter `chapter_id` with the reservations of `block_ids`. `None` when the
/// Chapter is gone.
pub(crate) async fn load_current_chapter(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    chapter_id: &str,
    block_ids: &[&str],
) -> Result<Option<CurrentChapter>, CompleteAgentRunError> {
    let row = client
        .query_opt(
            "SELECT head.current_revision_id::text, convert_from(payload.canonical_bytes, 'UTF8'),
                    ARRAY(SELECT member.manuscript_block_id::text
                            FROM storyos.manuscript_revision_members AS member
                           WHERE (member.owner_user_id, member.project_id,
                                  member.manuscript_object_id, member.revision_id) =
                                 (head.owner_user_id, head.project_id,
                                  head.manuscript_object_id, head.current_revision_id)
                           ORDER BY member.block_order),
                    ARRAY(SELECT reservation.manuscript_block_id::text
                            FROM storyos.proposal_operations AS reservation
                           WHERE reservation.owner_user_id = head.owner_user_id
                             AND reservation.project_id = head.project_id
                             AND reservation.manuscript_block_id = ANY($4::text[]::uuid[])
                             AND reservation.reservation_state = 'unresolved')
               FROM storyos.authoritative_heads AS head
               JOIN storyos.authoritative_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id,
                     revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.manuscript_object_id,
                     head.current_revision_id)
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE head.owner_user_id = $1::text::uuid
                AND head.project_id = $2::text::uuid
                AND head.manuscript_object_id = $3::text::uuid
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                   WHERE removal.owner_user_id = head.owner_user_id
                     AND removal.project_id = head.project_id
                     AND removal.chapter_id = head.manuscript_object_id
                )",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &chapter_id,
                &block_ids,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(row.map(|row| {
        let member_ids: Vec<String> = row.get(/*idx*/ 2);
        let blocks = crate::manuscript_block::blocks_from_stored_payload(row.get(1), &member_ids);
        CurrentChapter {
            revision_id: row.get(/*idx*/ 0),
            texts: (blocks.into_iter())
                .map(|block| (block.manuscript_block_id, block.text))
                .collect(),
            reserved: row.get(/*idx*/ 3),
        }
    }))
}

/// Whether a change of the Block `block_id`, whose text was `read_text` when the model read it, can
/// open in the Head `current` of its Chapter.
pub(crate) fn check_open(
    current: Option<&CurrentChapter>,
    block_id: &str,
    read_text: &str,
) -> OpenBlockProposalResult {
    open_block_proposal(&OpenBlockProposal {
        scope_matches: true,
        read_text,
        current_text: current
            .and_then(|chapter| chapter.texts.get(block_id))
            .map(String::as_str),
        conflicting_reservation: current
            .is_some_and(|chapter| chapter.reserved.iter().any(|reserved| reserved == block_id)),
    })
}
