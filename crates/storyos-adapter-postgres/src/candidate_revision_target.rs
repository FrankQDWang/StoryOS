use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{
    ContextSourceClass, DeclaredTargetKind, OpenBlockProposal, ProposalCandidateTarget,
    ProposalOperationKind, open_block_proposal,
};

pub(crate) struct CandidateTarget {
    pub block_id: String,
    pub base_revision_id: String,
    pub text: String,
}

/// Whether `target` of the Chapter `chapter_id` names a removal Operation on a Revision of its
/// Proposal (ADR 0116). A later Revision keeps the Operation, so an earlier one also names it.
pub(crate) async fn is_removal(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
    target: &ProposalCandidateTarget,
) -> Result<bool, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT 1 FROM storyos.proposals AS proposal
               JOIN storyos.proposal_revisions AS revision
                 USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_operations AS operation
                 USING (owner_user_id, project_id, proposal_id)
              WHERE proposal.owner_user_id=$1::text::uuid AND proposal.project_id=$2::text::uuid
                AND proposal.chapter_id=$3::text::uuid AND proposal.proposal_id=$4::text::uuid
                AND operation.operation_id=$5::text::uuid AND revision.revision_id=$6::text::uuid
                AND operation.operation_kind='removal'",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
                &target.proposal_id,
                &target.operation_id,
                &target.revision_id,
            ],
        )
        .await
        .map_err(super::create_agent_run::agent_run_database_error)?;
    Ok(row.is_some())
}

pub(crate) async fn load(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
    target: &ProposalCandidateTarget,
) -> Result<Option<CandidateTarget>, CreateAgentRunError> {
    let row = client.query_opt(
        "SELECT operation.manuscript_block_id::text, revision.base_authoritative_revision_id::text,
                operation.candidate_text, authoritative.current_revision_id::text,
                operation.operation_kind
           FROM storyos.proposals AS proposal
           JOIN storyos.proposal_heads AS head USING (owner_user_id,project_id,proposal_id)
           JOIN storyos.proposal_revisions AS revision ON
             (revision.owner_user_id,revision.project_id,revision.proposal_id,revision.revision_id)=
             (head.owner_user_id,head.project_id,head.proposal_id,head.current_revision_id)
           JOIN storyos.proposal_operations AS operation ON
             (operation.owner_user_id,operation.project_id,operation.proposal_id)=
             (proposal.owner_user_id,proposal.project_id,proposal.proposal_id)
           JOIN storyos.authoritative_heads AS authoritative ON
             (authoritative.owner_user_id,authoritative.project_id,authoritative.manuscript_object_id)=
             (proposal.owner_user_id,proposal.project_id,proposal.chapter_id)
          WHERE proposal.owner_user_id=$1::text::uuid AND proposal.project_id=$2::text::uuid
            AND proposal.chapter_id=$3::text::uuid AND proposal.proposal_id=$4::text::uuid
            AND operation.operation_id=$5::text::uuid AND head.current_revision_id=$6::text::uuid
            AND proposal.kind = 'block_edit' AND revision.closure='open'
            AND revision.generation = 'ready'
            AND operation.resolution='pending' AND operation.reservation_state='unresolved'
            AND operation.candidate_blocks IS NULL AND revision.candidate_blocks IS NULL
            AND NOT EXISTS (SELECT 1 FROM storyos.chapter_removal_decisions AS removal
              WHERE removal.owner_user_id=proposal.owner_user_id AND removal.project_id=proposal.project_id
                AND removal.chapter_id=proposal.chapter_id)
            AND EXISTS (SELECT 1 FROM storyos.manuscript_revision_members AS member
              WHERE (member.owner_user_id,member.project_id,member.manuscript_object_id,member.revision_id)=
                (authoritative.owner_user_id,authoritative.project_id,authoritative.manuscript_object_id,authoritative.current_revision_id)
                AND member.manuscript_block_id=operation.manuscript_block_id)
          FOR UPDATE OF head, operation",
        &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref(), &chapter_id,
          &target.proposal_id, &target.operation_id, &target.revision_id],
    ).await.map_err(super::create_agent_run::agent_run_database_error)?;
    let has_candidate = |row: &tokio_postgres::Row| {
        ProposalOperationKind::from_code(row.get(4))
            .is_some_and(ProposalOperationKind::has_candidate)
    };
    let Some(row) = row.filter(has_candidate) else {
        return Ok(None);
    };
    let loaded = CandidateTarget {
        block_id: row.get(0),
        base_revision_id: row.get(1),
        text: row.get(2),
    };
    if !matches!(
        open_block_proposal(&OpenBlockProposal {
            scope_matches: true,
            target_block_present: true,
            expected_base_revision_id: loaded.base_revision_id.clone(),
            current_base_revision_id: Some(row.get(3)),
            conflicting_reservation: false,
        }),
        storyos_core::OpenBlockProposalResult::Applied
    ) {
        return Ok(None);
    }
    Ok(Some(loaded))
}

/// The pending candidate that a validated result revises. It is the candidate target of the Run,
/// or the referenced candidate of the one candidate change of the result (ADR 0062, ADR 0071).
pub(crate) async fn admitted(
    client: &crate::statement_cache::Client,
    claim: &storyos_application::ClaimedAgentRun,
    produced: Option<&[storyos_core::ProseChangeCandidate]>,
) -> Result<
    Option<(
        storyos_core::CurrentPassageAssemblyRecord,
        ProposalCandidateTarget,
    )>,
    storyos_application::CompleteAgentRunError,
> {
    let Some(record) = active_record(client, claim).await? else {
        return Ok(None);
    };
    if let Some(target) = record.operation_requirement.candidate_target.clone() {
        return Ok(Some((record, target)));
    }
    let Some(produced) = produced else {
        return Ok(None);
    };
    let mut targets = produced.iter().filter_map(|change| {
        record
            .operation_requirement
            .selection_references
            .iter()
            .flatten()
            .filter(|admitted| admitted.candidate().is_some())
            .find(|admitted| {
                admitted.reference.chapter_id() == change.chapter_id
                    && admitted.manuscript_block_ids == [change.manuscript_block_id.as_str()]
            })
            .and_then(|admitted| admitted.reference.candidate_target())
    });
    let target = match (targets.next(), targets.next()) {
        (Some(target), None) => Some(target),
        _ => None,
    };
    Ok(target.map(|target| (record, target)))
}

/// Adds the referenced pending candidates to `declared` as declared targets, with their candidate
/// text.
pub(crate) async fn declare(
    client: &crate::statement_cache::Client,
    claim: &storyos_application::ClaimedAgentRun,
    declared: &mut Vec<storyos_application::DeclaredTarget>,
) -> Result<(), storyos_application::CompleteAgentRunError> {
    let Some(record) = active_record(client, claim).await? else {
        return Ok(());
    };
    // A record of before a43f7b49 names its candidate in `candidate_target`. Its one admitted
    // target is the Block of that candidate, and its Working text is the candidate (ADR 0116).
    if let Some(target) = &record.operation_requirement.candidate_target
        && let Some(candidate) = record.selected.iter().find(|item| {
            item.source_class == ContextSourceClass::WorkingTarget
                && item.source_version == target.revision_id
        })
    {
        for declared in declared.iter_mut() {
            declared.kind = DeclaredTargetKind::PendingCandidate;
            declared.block_text = candidate.content.clone();
        }
    }
    let references = record
        .operation_requirement
        .selection_references
        .as_deref()
        .unwrap_or_default();
    for (chapter_id, target, text) in crate::selection_references::candidate_targets(references) {
        let Some(row) = client
            .query_opt(
                "SELECT operation.manuscript_block_id::text,
                        revision.base_authoritative_revision_id::text
                   FROM storyos.proposal_revisions AS revision
                   JOIN storyos.proposal_operations AS operation
                     USING (owner_user_id, project_id, proposal_id)
                  WHERE revision.owner_user_id=$1::text::uuid AND revision.project_id=$2::text::uuid
                    AND revision.proposal_id=$3::text::uuid AND revision.revision_id=$4::text::uuid
                    AND operation.operation_id=$5::text::uuid",
                &[
                    &claim.project_scope.owner_user_id.as_ref(),
                    &claim.project_scope.project_id.as_ref(),
                    &target.proposal_id,
                    &target.revision_id,
                    &target.operation_id,
                ],
            )
            .await
            .map_err(super::agent_run_work::complete_unavailable)?
        else {
            continue;
        };
        declared.push(storyos_application::DeclaredTarget {
            chapter_id: chapter_id.to_owned(),
            block_id: row.get(/*idx*/ 0),
            base_revision_id: row.get(/*idx*/ 1),
            collection: false,
            kind: DeclaredTargetKind::PendingCandidate,
            block_text: text.to_owned(),
        });
    }
    Ok(())
}

/// The primary Context Assembly record of the active decision of the Run.
pub(crate) async fn active_record(
    client: &crate::statement_cache::Client,
    claim: &storyos_application::ClaimedAgentRun,
) -> Result<
    Option<storyos_core::CurrentPassageAssemblyRecord>,
    storyos_application::CompleteAgentRunError,
> {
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
        .map_err(super::agent_run_work::complete_unavailable)?;
    let payload: serde_json::Value =
        serde_json::from_str(&row.get::<_, String>(0)).map_err(|error| {
            storyos_application::CompleteAgentRunError::Unavailable(Box::new(error))
        })?;
    Ok(storyos_core::decode_assembly_record(&payload))
}
