//! A new version of the open suggestions of one Proposal: one new Proposal Revision, with the new
//! text of each changed Operation in the place of its candidate (ADR 0117).

use std::collections::BTreeMap;

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, ProjectCommandError, ProjectScope,
};
use storyos_contracts::{ProseChangeLocationInspect, ProseChangeLocationOutcome};
use storyos_core::{
    OpenCandidate, ProposalChange, ProposalOperationKind, ProseChangeCandidate, ReplacedState,
    SuggestionState, hex_sha256,
};
use uuid::Uuid;

use crate::admitted_proposal_target::{check_open, load_current_chapter};
use crate::agent_run_work::complete_unavailable;
use crate::command_sequence::one_row;
use crate::open_candidates::open_candidate_condition;
use crate::statement_cache::Client;

/// One changed Operation: its change, and the suggestion that the model read.
pub(crate) type Revision<'a> = (&'a ProseChangeCandidate, &'a OpenCandidate);

/// One joined Block: its change, and the text of the Block that the model read.
pub(crate) type Joined<'a> = (&'a ProseChangeCandidate, &'a str);

/// The head Revision of a Proposal, as the parent of a new one.
#[derive(Debug)]
pub(crate) struct ProposalHead {
    pub(crate) revision_id: String,
    pub(crate) base_revision_id: String,
    /// The Block of the Proposal and its candidate text, which each Proposal Revision repeats.
    pub(crate) summary: (String, String),
}

struct LockedProposal {
    head: ProposalHead,
    bundle_policy: String,
    /// Each open Operation with its current state.
    open: Vec<(String, SuggestionState)>,
}

/// Revises the Proposal of `changes` and adds the changes `joined` to it (ADR 0071), as
/// `storyos_core::proposal_change_refusals` decides from the locked Proposal. It gives the locations,
/// and the state that each applied change replaced.
pub(crate) async fn apply(
    client: &Client,
    claim: &ClaimedAgentRun,
    changes: &[Revision<'_>],
    joined: &[Joined<'_>],
) -> Result<(Vec<ProseChangeLocationInspect>, Vec<ReplacedState>), CompleteAgentRunError> {
    let locked = lock(client, claim, changes[0].1).await?;
    let mut facts: Vec<ProposalChange<'_>> = (changes.iter())
        .map(|(_, read)| ProposalChange::NewVersion {
            read: &read.candidate_text,
            now: (locked.iter().flat_map(|locked| &locked.open))
                .find(|(operation_id, _)| *operation_id == read.operation_id)
                .map(|(_, state)| state.candidate_text.as_str()),
        })
        .collect();
    if let Some((first, _)) = joined.first() {
        let block_ids: Vec<&str> = (joined.iter())
            .map(|(change, _)| change.manuscript_block_id.as_str())
            .collect();
        let current = load_current_chapter(client, claim, &first.chapter_id, &block_ids).await?;
        facts.extend(joined.iter().map(|(change, read_text)| {
            let block_id = &change.manuscript_block_id;
            ProposalChange::Joined(check_open(current.as_ref(), block_id, read_text))
        }));
    }
    let refusals = storyos_core::proposal_change_refusals(&facts);
    let (revised, grown) = refusals.split_at(changes.len());
    let current: Vec<Revision<'_>> = (changes.iter().zip(revised))
        .filter(|(_, refusal)| refusal.is_none())
        .map(|(change, _)| *change)
        .collect();
    let mut replaced = Vec::new();
    let mut outcomes: BTreeMap<&str, ProseChangeLocationOutcome> = BTreeMap::new();
    if let Some(locked) = locked.as_ref().filter(|_| !current.is_empty()) {
        let proposal_id = &current[0].1.proposal_id;
        let (revision_id, validation_receipt_id) =
            persist(client, claim, proposal_id, locked, &current).await?;
        let joined: Vec<&ProseChangeCandidate> = (joined.iter().zip(grown))
            .filter(|(_, refusal)| refusal.is_none())
            .map(|((change, _), _)| *change)
            .collect();
        let joined_ids =
            crate::grow_block_proposal::join(client, claim, proposal_id, &joined).await?;
        let applied = (current.iter())
            .map(|(change, read)| (*change, read.operation_id.clone()))
            .chain(joined.iter().copied().zip(joined_ids));
        outcomes.extend(applied.map(|(change, operation_id)| {
            replaced.push(ReplacedState {
                operation_id: operation_id.clone(),
                bundle_policy: locked.bundle_policy.clone(),
                before: (locked.open.iter())
                    .find(|(open_id, _)| *open_id == operation_id)
                    .map(|(_, state)| state.clone()),
                after: SuggestionState {
                    candidate_text: change.candidate_text.clone(),
                    operation_kind: ProposalOperationKind::of_proposed_text(&change.candidate_text)
                        .code()
                        .to_owned(),
                },
            });
            let outcome = ProseChangeLocationOutcome::Revised {
                proposal_id: proposal_id.clone(),
                operation_id,
                revision_id: revision_id.clone(),
                prior_revision_id: locked.head.revision_id.clone(),
                validation_receipt_id: validation_receipt_id.clone(),
            };
            (change.manuscript_block_id.as_str(), outcome)
        }));
    }
    let all =
        (changes.iter().map(|(change, _)| *change)).chain(joined.iter().map(|(change, _)| *change));
    let locations = all
        .zip(&refusals)
        .map(|(change, refusal)| {
            let refused = refusal.map(|reason| ProseChangeLocationOutcome::Refused {
                reason: reason.to_owned(),
            });
            ProseChangeLocationInspect {
                chapter_id: change.chapter_id.clone(),
                manuscript_block_id: change.manuscript_block_id.clone(),
                base_authoritative_revision_id: change.base_authoritative_revision_id.clone(),
                candidate_text: change.candidate_text.clone(),
                explanation: change.explanation.clone(),
                outcome: refused
                    .or_else(|| outcomes.remove(change.manuscript_block_id.as_str()))
                    .expect("a refusal or a result for each change"),
                current: None,
            }
        })
        .collect();
    Ok((locations, replaced))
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
                        operation.operation_id::text, operation.candidate_text,
                        operation.operation_kind, proposal.bundle_policy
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
        head: ProposalHead {
            revision_id: first.get(/*idx*/ 0),
            base_revision_id: first.get(/*idx*/ 1),
            summary: (first.get(/*idx*/ 2), first.get(/*idx*/ 3)),
        },
        bundle_policy: first.get(/*idx*/ 7),
        open: (rows.iter())
            .map(|row| {
                let state = SuggestionState {
                    candidate_text: row.get(/*idx*/ 5),
                    operation_kind: row.get(/*idx*/ 6),
                };
                (row.get(/*idx*/ 4), state)
            })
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
    let (summary_block, summary_text) = &locked.head.summary;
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
    let ids = [revision_id.as_str(), validation_id.as_str()];
    insert_revision(
        client,
        &claim.project_scope,
        proposal_id,
        &locked.head,
        ids,
        summary_text,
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
    Ok((revision_id, validation_id))
}

/// Makes the open Revision `revision_id` with its Validation Receipt the head of `proposal_id`, when
/// `head` is its head.
pub(crate) async fn insert_revision(
    client: &Client,
    scope: &ProjectScope,
    proposal_id: &str,
    head: &ProposalHead,
    [revision_id, validation_id]: [&str; 2],
    summary_text: &str,
) -> Result<(), ProjectCommandError> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let base = &head.base_revision_id;
    let written = client
        .execute(
            "WITH revised AS (
               INSERT INTO storyos.proposal_revisions
                 (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                  closure, candidate_text, base_authoritative_revision_id, parent_revision_id)
               VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, 'ready',
                       'valid', 'open', $5, $6::text::uuid, $7::text::uuid)
             ), moved AS (
               UPDATE storyos.proposal_heads SET current_revision_id = $4::text::uuid
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  AND proposal_id = $3::text::uuid AND current_revision_id = $7::text::uuid
               RETURNING proposal_id
             )
             INSERT INTO storyos.validation_receipts
               (owner_user_id, project_id, validation_receipt_id, proposal_id,
                proposal_revision_id, result, base_authoritative_revision_id,
                manuscript_block_id, candidate_text, reservation_state)
             SELECT $1::text::uuid, $2::text::uuid, $8::text::uuid, moved.proposal_id,
                    $4::text::uuid, 'valid', $6::text::uuid, $9::text::uuid, $5, 'unresolved'
               FROM moved",
            &[
                &owner,
                &project,
                &proposal_id,
                &revision_id,
                &summary_text,
                base,
                &head.revision_id,
                &validation_id,
                &head.summary.0,
            ],
        )
        .await;
    one_row(written, "the head of a Proposal did not move")
}
