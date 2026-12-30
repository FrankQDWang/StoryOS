//! A new version of the open suggestions of one Proposal: one new Proposal Revision, with the new
//! text of each changed Operation in the place of its candidate (ADR 0117).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_contracts::{ProseChangeLocationInspect, ProseChangeLocationOutcome};
use storyos_core::{OpenCandidate, ProposalOperationKind, ProseChangeCandidate, hex_sha256};
use uuid::Uuid;

use crate::agent_run_work::complete_unavailable;
use crate::open_candidates::open_candidate_condition;
use crate::statement_cache::Client;

/// One changed Operation: its change, and the suggestion that the model read.
pub(crate) type Revision<'a> = (&'a ProseChangeCandidate, &'a OpenCandidate);

struct LockedProposal {
    revision_id: String,
    base_revision_id: String,
    /// The Block of the Proposal and its candidate text, which each Proposal Revision repeats.
    summary: (String, String),
    /// Each open Operation with its current text.
    open: Vec<(String, String)>,
}

/// Revises the Proposal of `changes` and adds the changes `joined` to it (ADR 0071). A suggestion
/// whose text is not the text that the model read stays: the author changed or decided it. When
/// one Block of a growth cannot change, no Block of it changes.
pub(crate) async fn apply(
    client: &Client,
    claim: &ClaimedAgentRun,
    changes: &[Revision<'_>],
    joined: &[&ProseChangeCandidate],
) -> Result<Vec<ProseChangeLocationInspect>, CompleteAgentRunError> {
    let locked = lock(client, claim, changes[0].1).await?;
    let is_current = |read: &OpenCandidate| {
        locked.as_ref().is_some_and(|locked| {
            (locked.open.iter())
                .any(|(id, text)| *id == read.operation_id && *text == read.candidate_text)
        })
    };
    let mut current: Vec<Revision<'_>> = (changes.iter().copied())
        .filter(|(_, read)| is_current(read))
        .collect();
    if let Some(locked) = locked.as_ref().filter(|_| !joined.is_empty())
        && (current.len() < changes.len()
            || !crate::grow_block_proposal::joined_blocks_are_free(
                client,
                claim,
                &locked.base_revision_id,
                joined,
            )
            .await?)
    {
        current.clear();
    }
    let mut outcomes: Vec<(&ProseChangeCandidate, ProseChangeLocationOutcome)> = Vec::new();
    if let Some(locked) = locked.filter(|_| !current.is_empty()) {
        let proposal_id = &current[0].1.proposal_id;
        let (revision_id, validation_receipt_id) =
            persist(client, claim, proposal_id, &locked, &current).await?;
        let joined_ids =
            crate::grow_block_proposal::join(client, claim, proposal_id, joined).await?;
        let revised = (current.iter())
            .map(|(change, read)| (*change, read.operation_id.clone()))
            .chain(joined.iter().copied().zip(joined_ids));
        outcomes.extend(revised.map(|(change, operation_id)| {
            let outcome = ProseChangeLocationOutcome::Revised {
                proposal_id: proposal_id.clone(),
                operation_id,
                revision_id: revision_id.clone(),
                prior_revision_id: locked.revision_id.clone(),
                validation_receipt_id: validation_receipt_id.clone(),
            };
            (change, outcome)
        }));
    }
    let all = (changes.iter().map(|(change, _)| *change)).chain(joined.iter().copied());
    Ok(all
        .map(|change| ProseChangeLocationInspect {
            chapter_id: change.chapter_id.clone(),
            manuscript_block_id: change.manuscript_block_id.clone(),
            base_authoritative_revision_id: change.base_authoritative_revision_id.clone(),
            candidate_text: change.candidate_text.clone(),
            explanation: change.explanation.clone(),
            outcome: (outcomes.iter())
                .find(|(revised, _)| std::ptr::eq(*revised, change))
                .map_or_else(
                    || ProseChangeLocationOutcome::Refused {
                        reason: "stale_candidate".to_owned(),
                    },
                    |(_, outcome)| outcome.clone(),
                ),
            current: None,
        })
        .collect())
}

/// Locks the head and the open Operations of the Proposal of `read`. `None` when it has no open
/// Operation whose Block is in the head of a live Chapter.
async fn lock(
    client: &Client,
    claim: &ClaimedAgentRun,
    read: &OpenCandidate,
) -> Result<Option<LockedProposal>, CompleteAgentRunError> {
    let rows = client
        .query(
            concat!(
                "SELECT revision.revision_id::text, revision.base_authoritative_revision_id::text,
                        proposal.manuscript_block_id::text, revision.candidate_text,
                        operation.operation_id::text, operation.candidate_text
                   FROM storyos.proposals AS proposal
                   JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
                   JOIN storyos.proposal_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                         revision.revision_id) =
                        (head.owner_user_id, head.project_id, head.proposal_id,
                         head.current_revision_id)
                   JOIN storyos.proposal_operations AS operation
                     ON (operation.owner_user_id, operation.project_id, operation.proposal_id) =
                        (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                  WHERE proposal.owner_user_id = $1::text::uuid
                    AND proposal.project_id = $2::text::uuid
                    AND proposal.proposal_id = $3::text::uuid AND ",
                open_candidate_condition!(),
                "   AND NOT EXISTS (
                      SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                       WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                             (proposal.owner_user_id, proposal.project_id, proposal.chapter_id))
                    AND EXISTS (
                      SELECT 1 FROM storyos.authoritative_heads AS chapter
                        JOIN storyos.manuscript_revision_members AS member
                          ON (member.owner_user_id, member.project_id,
                              member.manuscript_object_id, member.revision_id) =
                             (chapter.owner_user_id, chapter.project_id,
                              chapter.manuscript_object_id, chapter.current_revision_id)
                       WHERE (chapter.owner_user_id, chapter.project_id,
                              chapter.manuscript_object_id) =
                             (proposal.owner_user_id, proposal.project_id, proposal.chapter_id)
                         AND member.manuscript_block_id = operation.manuscript_block_id)
                  FOR UPDATE OF head, operation"
            ),
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &read.proposal_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let Some(first) = rows.first() else {
        return Ok(None);
    };
    Ok(Some(LockedProposal {
        revision_id: first.get(/*idx*/ 0),
        base_revision_id: first.get(/*idx*/ 1),
        summary: (first.get(/*idx*/ 2), first.get(/*idx*/ 3)),
        open: (rows.iter())
            .map(|row| (row.get(/*idx*/ 4), row.get(/*idx*/ 5)))
            .collect(),
    }))
}

/// Writes the Proposal Generation of the Run: the new Revision with its Validation Receipt, and
/// the text of each changed Operation. Gives the Revision and the Receipt.
async fn persist(
    client: &Client,
    claim: &ClaimedAgentRun,
    proposal_id: &str,
    locked: &LockedProposal,
    changes: &[Revision<'_>],
) -> Result<(String, String), CompleteAgentRunError> {
    let owner = claim.project_scope.owner_user_id.as_ref();
    let project = claim.project_scope.project_id.as_ref();
    let [generation_id, revision_id, validation_id] =
        std::array::from_fn(|_| Uuid::now_v7().to_string());
    let (summary_block, summary_text) = &locked.summary;
    let summary_text = (changes.iter())
        .find(|(change, _)| change.manuscript_block_id == *summary_block)
        .map_or(summary_text, |(change, _)| &change.candidate_text);
    let count = i64::try_from(changes.len()).map_err(complete_unavailable)?;
    client
        .execute(
            "INSERT INTO storyos.proposal_generations
               (owner_user_id, project_id, generation_id, proposal_id, last_applied_stream_seq,
                run_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, $5,
                     $6::text::uuid)",
            &[
                &owner,
                &project,
                &generation_id,
                &proposal_id,
                &count,
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    client
        .execute(
            "INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id, parent_revision_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, 'ready',
                     'valid', 'open', $5, $6::text::uuid, $7::text::uuid)",
            &[
                &owner,
                &project,
                &proposal_id,
                &revision_id,
                &summary_text,
                &locked.base_revision_id,
                &locked.revision_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    client
        .execute(
            "UPDATE storyos.proposal_heads SET current_revision_id = $4::text::uuid
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid",
            &[&owner, &project, &proposal_id, &revision_id],
        )
        .await
        .map_err(complete_unavailable)?;
    for (sequence, (change, read)) in (1_i64..).zip(changes) {
        let text = &change.candidate_text;
        client
            .execute(
                "UPDATE storyos.proposal_operations SET candidate_text = $5, operation_kind = $6
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid AND operation_id = $4::text::uuid",
                &[
                    &owner,
                    &project,
                    &proposal_id,
                    &read.operation_id,
                    text,
                    &ProposalOperationKind::of_proposed_text(text).code(),
                ],
            )
            .await
            .map_err(complete_unavailable)?;
        client
            .execute(
                "INSERT INTO storyos.proposal_stream_events
                   (owner_user_id, project_id, generation_id, stream_seq, proposal_id, revision_id,
                    batch_digest, candidate_text)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5::text::uuid,
                         $6::text::uuid, $7, $8)",
                &[
                    &owner,
                    &project,
                    &generation_id,
                    &sequence,
                    &proposal_id,
                    &revision_id,
                    &hex_sha256(text.as_bytes()),
                    text,
                ],
            )
            .await
            .map_err(complete_unavailable)?;
    }
    client
        .execute(
            "INSERT INTO storyos.validation_receipts
               (owner_user_id, project_id, validation_receipt_id, proposal_id,
                proposal_revision_id, result, base_authoritative_revision_id,
                manuscript_block_id, candidate_text, reservation_state)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, 'valid', $6::text::uuid, $7::text::uuid, $8, 'unresolved')",
            &[
                &owner,
                &project,
                &validation_id,
                &proposal_id,
                &revision_id,
                &locked.base_revision_id,
                summary_block,
                summary_text,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok((revision_id, validation_id))
}
