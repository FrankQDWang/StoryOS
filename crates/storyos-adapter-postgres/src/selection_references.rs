//! The Working Target of a message with selection references (ADR 0062).

use crate::create_agent_run::agent_run_database_error as database_error;
use crate::listed_chapters::WorkingChapters;
use storyos_application::{CreateAgentRunError, ProjectScope, WorkingTargetAvailability};
use storyos_core::{
    AdmittedSelection, CurrentPassageAssembly, CurrentPassageAssemblyRecord, LimitedBlock,
    PassageContextTarget, SelectionReference,
};

/// Assemble the current Chapter, every Chapter block and candidate that a reference covers, and
/// the exact selected text of each reference.
pub(crate) async fn assemble(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    source: &CurrentPassageAssembly,
    references: &[SelectionReference],
) -> Result<CurrentPassageAssemblyRecord, CreateAgentRunError> {
    let Some(source_revision) = source.chapter_revision_id.clone() else {
        return Ok(storyos_core::assemble_current_passage_context(source));
    };
    let mut targets = vec![PassageContextTarget {
        chapter_id: source.chapter_id.clone(),
        base_authoritative_revision_id: source_revision,
        manuscript_block_ids: source.proposal_target_block_ids.clone().unwrap_or_default(),
    }];
    let Resolution { admitted, removals } =
        resolve(client, scope, working, references, &mut targets).await?;
    let body = crate::passage_collection::whole_body(working);
    let record = crate::passage_collection::assemble(working, source, &targets, body);
    Ok(storyos_core::assemble_selection_references(
        record,
        source,
        &candidate_texts(&admitted),
        admitted,
        &removals,
    ))
}

/// The resolution of each reference at the admission of its Run: its selected text, or none
/// when its base revision is not the head of its Chapter or its candidate is gone.
pub(crate) struct Resolution {
    pub(crate) admitted: Vec<AdmittedSelection>,
    pub(crate) removals: Vec<SelectionReference>,
}

/// Resolves each reference, and adds the open blocks that a Chapter reference covers to
/// `targets`. The assembly of the Working Target and the admission of a version (ADR 0138) use
/// this one resolution.
pub(crate) async fn resolve(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    references: &[SelectionReference],
    targets: &mut Vec<PassageContextTarget>,
) -> Result<Resolution, CreateAgentRunError> {
    let mut admitted = Vec::with_capacity(references.len());
    let mut removals = Vec::new();
    for reference in references {
        let selection = match reference {
            SelectionReference::ChapterText {
                chapter_id,
                base_authoritative_revision_id,
                start,
                end,
            } => {
                let selection = working
                    .chapter(chapter_id)
                    .filter(|chapter| chapter.head_revision_id == *base_authoritative_revision_id)
                    .and_then(|chapter| {
                        let texts: Vec<_> = (chapter.blocks.iter())
                            .map(|block| (block.manuscript_block_id.clone(), block.text.clone()))
                            .collect();
                        storyos_core::select_chapter_text(&texts, start, end)
                    });
                if let Some((_, covered)) = &selection {
                    let open = working.open_blocks(covered);
                    add_blocks(targets, chapter_id, base_authoritative_revision_id, open);
                }
                selection.map(|(text, covered)| (text, covered, None))
            }
            SelectionReference::ProposalCandidateText {
                chapter_id,
                start_offset,
                end_offset,
                ..
            } => {
                let target = reference.candidate_target().expect("candidate reference");
                let named = (working.reserved.candidates.iter()).find(|candidate| {
                    candidate.chapter_id == *chapter_id
                        && candidate.proposal_id == target.proposal_id
                        && candidate.operation_id == target.operation_id
                        && candidate.revision_id == target.revision_id
                });
                // The Revision that a version puts back has no row yet.
                let removal = match named {
                    Some(_) => working.reserved.removals.contains(&target.operation_id),
                    None => is_removal(client, scope, chapter_id, &target).await?,
                };
                if removal {
                    removals.push(reference.clone());
                }
                named.filter(|_| !removal).and_then(|named| {
                    let all = &named.candidate_text;
                    let text =
                        storyos_core::select_candidate_text(all, *start_offset, *end_offset)?;
                    Some((
                        text,
                        vec![named.manuscript_block_id.clone()],
                        Some(all.clone()),
                    ))
                })
            }
        };
        admitted.push(match selection {
            Some((text, covered, candidate_text)) => AdmittedSelection {
                reference: reference.clone(),
                selected_text: Some(text),
                manuscript_block_ids: covered,
                candidate_text,
            },
            None => AdmittedSelection {
                reference: reference.clone(),
                selected_text: None,
                manuscript_block_ids: Vec::new(),
                candidate_text: None,
            },
        });
    }
    Ok(Resolution { admitted, removals })
}

/// The references `admitted` as the request shows them: a candidate of `limited` has only its shown range.
pub(crate) fn shown(
    admitted: &[AdmittedSelection],
    limited: &[LimitedBlock],
) -> Vec<AdmittedSelection> {
    let shown = |reference: &AdmittedSelection| {
        let text = reference.candidate_text.as_deref()?;
        let block = (limited.iter()).find(|block| {
            reference
                .manuscript_block_ids
                .contains(&block.manuscript_block_id)
        });
        Some(
            block
                .map_or(text, |block| block.shown(text).unwrap_or_default())
                .to_owned(),
        )
    };
    (admitted.iter())
        .map(|reference| AdmittedSelection {
            candidate_text: shown(reference),
            ..reference.clone()
        })
        .collect()
}

/// The revision and the text of each candidate that `admitted` names, once each.
pub(crate) fn candidate_texts(admitted: &[AdmittedSelection]) -> Vec<(String, String)> {
    let mut named = Vec::new();
    let mut texts = Vec::new();
    for (target, text) in admitted.iter().filter_map(AdmittedSelection::candidate) {
        if !named.contains(&target) {
            texts.push((target.revision_id.clone(), text.to_owned()));
            named.push(target);
        }
    }
    texts
}

/// Whether `target` of the Chapter `chapter_id` names a removal Operation on a Revision of its
/// Proposal (ADR 0116). A later Revision can change the kind of the Operation, so an earlier
/// Revision gets the kind that the Operation has now.
async fn is_removal(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
    target: &storyos_core::ProposalCandidateTarget,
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
        .map_err(database_error)?;
    Ok(row.is_some())
}

/// The current availability of each reference: its Chapter head or its candidate revision. The
/// reads of all references go together.
pub(crate) async fn availability(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    references: &[AdmittedSelection],
) -> Result<Vec<WorkingTargetAvailability>, CreateAgentRunError> {
    let reads = references.iter().map(|admitted| async move {
        let (expected, head) = match &admitted.reference {
            SelectionReference::ChapterText {
                chapter_id,
                base_authoritative_revision_id,
                ..
            } => (
                base_authoritative_revision_id,
                readable_head(client, scope, chapter_id).await?,
            ),
            SelectionReference::ProposalCandidateText {
                chapter_id,
                proposal_id,
                operation_id,
                revision_id,
                ..
            } => (
                revision_id,
                // A rejected, withdrawn, or closed candidate, or a candidate of a removed Chapter,
                // is unavailable at each revision.
                client
                    .query_opt(
                        "SELECT head.current_revision_id::text
                           FROM storyos.proposal_heads AS head
                           JOIN storyos.proposal_revisions AS revision ON
                             (revision.owner_user_id,revision.project_id,revision.proposal_id,revision.revision_id)=
                             (head.owner_user_id,head.project_id,head.proposal_id,head.current_revision_id)
                           JOIN storyos.proposal_operations AS operation ON
                             (operation.owner_user_id,operation.project_id,operation.proposal_id)=
                             (head.owner_user_id,head.project_id,head.proposal_id)
                          WHERE head.owner_user_id=$1::text::uuid AND head.project_id=$2::text::uuid
                            AND head.proposal_id=$3::text::uuid AND operation.operation_id=$4::text::uuid
                            AND revision.closure='open' AND operation.resolution='pending'
                            AND operation.reservation_state='unresolved'
                            AND NOT EXISTS (SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                              WHERE removal.owner_user_id=head.owner_user_id
                                AND removal.project_id=head.project_id
                                AND removal.chapter_id=$5::text::uuid)",
                        &[
                            &scope.owner_user_id.as_ref(),
                            &scope.project_id.as_ref(),
                            proposal_id,
                            operation_id,
                            chapter_id,
                        ],
                    )
                    .await
                    .map_err(database_error)?
                    .map(|row| row.get(/*idx*/ 0)),
            ),
        };
        Ok(match head {
            _ if admitted.selected_text.is_none() => WorkingTargetAvailability::Unavailable,
            None => WorkingTargetAvailability::Unavailable,
            Some(head) if head == *expected => WorkingTargetAvailability::Current,
            Some(head) => WorkingTargetAvailability::Superseded {
                current_revision_id: head,
            },
        })
    });
    crate::create_agent_run::in_statement_order(crate::statement_cache::together(reads).await)
}

/// The head revision of a Chapter whose stored text has the Blocks of its member rows.
async fn readable_head(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
) -> Result<Option<String>, CreateAgentRunError> {
    let Some((revision_id, stored)) =
        crate::create_agent_run::context::current_chapter_payload(client, scope, chapter_id)
            .await?
    else {
        return Ok(None);
    };
    let ids = crate::manuscript_block::load_revision_member_ids(
        client,
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        chapter_id,
        &revision_id,
    )
    .await
    .map_err(database_error)?;
    let blocks = crate::manuscript_block::blocks_from_stored_payload(&stored, &ids);
    Ok((blocks.len() == ids.len()).then_some(revision_id))
}

/// Add the open covered blocks to the passage target of their Chapter, once each.
fn add_blocks<'a>(
    targets: &mut Vec<PassageContextTarget>,
    chapter_id: &str,
    base_revision_id: &str,
    blocks: impl Iterator<Item = &'a String>,
) {
    let index = match targets
        .iter()
        .position(|target| target.chapter_id == chapter_id)
    {
        Some(index) => index,
        None => {
            targets.push(PassageContextTarget {
                chapter_id: chapter_id.to_owned(),
                base_authoritative_revision_id: base_revision_id.to_owned(),
                manuscript_block_ids: Vec::new(),
            });
            targets.len() - 1
        }
    };
    for block in blocks {
        if !targets[index].manuscript_block_ids.contains(block) {
            targets[index].manuscript_block_ids.push(block.clone());
        }
    }
}
