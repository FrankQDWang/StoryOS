//! The Proposal that an Undo Acceptance reopens, derives, or places for a Reversal (ADR 0076).

use storyos_application::ProjectCommandError;
use storyos_core::{ManuscriptBlock, UndoAcceptanceLink};
use uuid::Uuid;

use super::AcceptanceFacts;
use crate::command_sequence::{one_row, unavailable};
use crate::statement_cache::Client;
use crate::undo_compensation::UndoRequest;

/// The Proposal Revision that an Undo Acceptance opens. Its identities are known before its rows.
pub(super) struct Placement<'a> {
    pub(super) proposal_id: String,
    pub(super) revision_id: String,
    manuscript_block_id: &'a str,
    candidate_text: &'a str,
    opens: Opens<'a>,
}

enum Opens<'a> {
    /// The accepted Proposal, on its head.
    Head(&'a str),
    /// A new Proposal with the selected Operations, on the Block of the first one.
    New {
        first_operation_id: &'a str,
        /// The prior Blocks that a Reversal gives back. `None` keeps each candidate.
        reversed: Option<Vec<&'a ManuscriptBlock>>,
    },
}

impl<'a> Placement<'a> {
    pub(super) fn linked(
        facts: &'a AcceptanceFacts,
        link: UndoAcceptanceLink,
    ) -> Result<Self, ProjectCommandError> {
        match link {
            UndoAcceptanceLink::Reopen => Ok(Self {
                proposal_id: facts.proposal_id.clone(),
                revision_id: Uuid::now_v7().to_string(),
                manuscript_block_id: &facts.manuscript_block_id,
                candidate_text: &facts.candidate_text,
                opens: Opens::Head(
                    facts
                        .reopening_head_revision_id
                        .as_deref()
                        .ok_or(ProjectCommandError::BindingConflict)?,
                ),
            }),
            UndoAcceptanceLink::Derived => Self::new_proposal(facts, None),
        }
    }

    pub(super) fn reversal(
        facts: &'a AcceptanceFacts,
        prior_blocks: &'a [ManuscriptBlock],
    ) -> Result<Self, ProjectCommandError> {
        let reversed = prior_blocks
            .iter()
            .filter(|block| facts.block_ids.contains(&block.manuscript_block_id))
            .collect();
        Self::new_proposal(facts, Some(reversed))
    }

    fn new_proposal(
        facts: &'a AcceptanceFacts,
        reversed: Option<Vec<&'a ManuscriptBlock>>,
    ) -> Result<Self, ProjectCommandError> {
        let first = facts
            .first_operation
            .as_ref()
            .ok_or(ProjectCommandError::BindingConflict)?;
        let candidate_text = match &reversed {
            None => &first.candidate_text,
            Some(blocks) => blocks
                .iter()
                .find(|block| block.manuscript_block_id == first.manuscript_block_id)
                .map(|block| &block.text)
                .ok_or(ProjectCommandError::BindingConflict)?,
        };
        Ok(Self {
            proposal_id: Uuid::now_v7().to_string(),
            revision_id: Uuid::now_v7().to_string(),
            manuscript_block_id: &first.manuscript_block_id,
            candidate_text,
            opens: Opens::New {
                first_operation_id: &first.operation_id,
                reversed,
            },
        })
    }

    /// Writes the Proposal on the Chapter Revision `base_revision_id`.
    pub(super) async fn write(
        &self,
        client: &Client,
        command: &UndoRequest,
        facts: &AcceptanceFacts,
        base_revision_id: &str,
    ) -> Result<(), ProjectCommandError> {
        let (opened, receipt) = tokio::join!(
            biased;
            async {
                match &self.opens {
                    Opens::Head(head) => {
                        self.reopen(client, command, facts, base_revision_id, head).await
                    }
                    Opens::New { reversed, .. } => {
                        self.open_new(
                            client,
                            command,
                            facts,
                            base_revision_id,
                            reversed.as_deref(),
                        )
                        .await
                    }
                }
            },
            async { client.execute(
                "INSERT INTO storyos.validation_receipts
                   (owner_user_id, project_id, validation_receipt_id, proposal_id,
                    proposal_revision_id, result, base_authoritative_revision_id,
                    manuscript_block_id, candidate_text, reservation_state)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid, 'valid', $6::text::uuid, $7::text::uuid, $8, 'unresolved')",
                &[
                    &command.project_scope.owner_user_id.as_ref(),
                    &command.project_scope.project_id.as_ref(),
                    &Uuid::now_v7().to_string(),
                    &self.proposal_id,
                    &self.revision_id,
                    &base_revision_id,
                    &self.manuscript_block_id,
                    &self.candidate_text,
                ],
            ).await },
        );
        opened?;
        one_row(receipt, "the Validation Receipt has no row")
    }

    /// Appends a copy of the head Revision to it, and opens the selected Operations again.
    async fn reopen(
        &self,
        client: &Client,
        command: &UndoRequest,
        facts: &AcceptanceFacts,
        base_revision_id: &str,
        head: &str,
    ) -> Result<(), ProjectCommandError> {
        let owner = command.project_scope.owner_user_id.as_ref();
        let project = command.project_scope.project_id.as_ref();
        let (revision, moved, operations) = tokio::join!(
            biased;
            self.insert_revision(client, command, facts, base_revision_id),
            async { client.execute(
                "UPDATE storyos.proposal_heads
                    SET current_revision_id = $4::text::uuid
                  WHERE owner_user_id = $1::text::uuid
                    AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid
                    AND current_revision_id = $5::text::uuid",
                &[&owner, &project, &self.proposal_id, &self.revision_id, &head],
            ).await },
            async { client.execute(
                "UPDATE storyos.proposal_operations
                    SET resolution = 'pending', reservation_state = 'unresolved'
                  WHERE owner_user_id = $1::text::uuid
                    AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid
                    AND operation_id = ANY($4::text[]::uuid[])
                    AND resolution = 'applied'",
                &[&owner, &project, &self.proposal_id, &facts.selected_operation_ids],
            ).await },
        );
        revision?;
        bound_rows(moved, 1)?;
        bound_rows(operations, facts.selected_operation_ids.len())
    }

    /// Writes a new Proposal with the selected Operations.
    async fn open_new(
        &self,
        client: &Client,
        command: &UndoRequest,
        facts: &AcceptanceFacts,
        base_revision_id: &str,
        reversed: Option<&[&ManuscriptBlock]>,
    ) -> Result<(), ProjectCommandError> {
        let owner = command.project_scope.owner_user_id.as_ref();
        let project = command.project_scope.project_id.as_ref();
        let kind = reversed.map(|_| "reversal");
        let (reversed_block_ids, reversed_texts): (Vec<&str>, Vec<&str>) = reversed
            .unwrap_or_default()
            .iter()
            .map(|block| (block.manuscript_block_id.as_str(), block.text.as_str()))
            .unzip();
        let (proposal, revision, head, operations) = tokio::join!(
            biased;
            async { client.execute(
                "INSERT INTO storyos.proposals
                   (owner_user_id, project_id, proposal_id, kind, chapter_id, manuscript_block_id,
                    source_run_id, source_decision_id, bundle_policy)
                 SELECT owner_user_id, project_id, $4::text::uuid, COALESCE($5, kind),
                        chapter_id, $6::text::uuid, source_run_id, source_decision_id,
                        bundle_policy
                   FROM storyos.proposals
                  WHERE owner_user_id = $1::text::uuid
                    AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid",
                &[
                    &owner,
                    &project,
                    &facts.proposal_id,
                    &self.proposal_id,
                    &kind,
                    &self.manuscript_block_id,
                ],
            ).await },
            self.insert_revision(client, command, facts, base_revision_id),
            async { client.execute(
                "INSERT INTO storyos.proposal_heads
                   (owner_user_id, project_id, proposal_id, current_revision_id)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid)",
                &[&owner, &project, &self.proposal_id, &self.revision_id],
            ).await },
            async { client.execute(
                "INSERT INTO storyos.proposal_operations
                   (owner_user_id, project_id, proposal_id, operation_id, manuscript_block_id,
                    resolution, reservation_state, candidate_text, predecessor_operation_ids,
                    candidate_blocks, operation_kind)
                 SELECT owner_user_id, project_id, $4::text::uuid, operation_id, manuscript_block_id,
                        'pending', 'unresolved', COALESCE(reversed.text, candidate_text),
                        -- A predecessor outside the copy stays applied in the source Proposal.
                        ARRAY(SELECT predecessor FROM unnest(predecessor_operation_ids) AS predecessor
                               WHERE predecessor = ANY($5::text[]::uuid[])),
                        CASE WHEN reversed.block_id IS NULL THEN candidate_blocks END, operation_kind
                   FROM storyos.proposal_operations
              LEFT JOIN unnest($6::text[], $7::text[]) AS reversed(block_id, text)
                     ON reversed.block_id::uuid = manuscript_block_id
                  WHERE owner_user_id = $1::text::uuid
                    AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid
                    AND operation_id = ANY($5::text[]::uuid[])",
                &[
                    &owner,
                    &project,
                    &facts.proposal_id,
                    &self.proposal_id,
                    &facts.selected_operation_ids,
                    &reversed_block_ids,
                    &reversed_texts,
                ],
            ).await },
        );
        bound_rows(proposal, 1)?;
        revision?;
        one_row(head, "the head of the new Proposal has no row")?;
        bound_rows(operations, facts.selected_operation_ids.len())
    }

    /// Inserts the open Revision. It has the candidate of the accepted Revision, or of the first
    /// Operation, or `reversed_text`.
    async fn insert_revision(
        &self,
        client: &Client,
        command: &UndoRequest,
        facts: &AcceptanceFacts,
        base_revision_id: &str,
    ) -> Result<(), ProjectCommandError> {
        // An earlier part can have gone back after the Acceptance, so the head gives the text.
        let (parent_revision_id, first_operation_id, reversed_text) = match &self.opens {
            Opens::Head(head) => (Some(*head), None, None),
            Opens::New {
                first_operation_id,
                reversed,
            } => (
                None,
                Some(*first_operation_id),
                reversed.as_ref().map(|_| self.candidate_text),
            ),
        };
        let inserted = client
            .execute(
                "INSERT INTO storyos.proposal_revisions
                   (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                    closure, candidate_text, base_authoritative_revision_id, parent_revision_id,
                    candidate_blocks)
                 SELECT $1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, 'ready',
                        'valid', 'open', COALESCE($5, operation.candidate_text, source.candidate_text),
                        $6::text::uuid, $7::text::uuid,
                        CASE WHEN $5 IS NOT NULL THEN NULL
                             WHEN operation.operation_id IS NOT NULL THEN operation.candidate_blocks
                             ELSE source.candidate_blocks END
                   FROM storyos.proposal_revisions AS source
                   LEFT JOIN storyos.proposal_operations AS operation
                     ON (operation.owner_user_id, operation.project_id, operation.proposal_id,
                         operation.operation_id) =
                        (source.owner_user_id, source.project_id, source.proposal_id,
                         $10::text::uuid)
                  WHERE source.owner_user_id = $1::text::uuid
                    AND source.project_id = $2::text::uuid
                    AND source.proposal_id = $8::text::uuid
                    AND source.revision_id = $9::text::uuid",
                &[
                    &command.project_scope.owner_user_id.as_ref(),
                    &command.project_scope.project_id.as_ref(),
                    &self.proposal_id,
                    &self.revision_id,
                    &reversed_text,
                    &base_revision_id,
                    &parent_revision_id,
                    &facts.proposal_id,
                    &parent_revision_id.unwrap_or(&facts.proposal_revision_id),
                    &first_operation_id,
                ],
            )
            .await;
        bound_rows(inserted, 1)
    }
}

/// The result of a write of the rows that the evidence named. Another count is a binding conflict.
fn bound_rows(
    written: Result<u64, tokio_postgres::Error>,
    expected: usize,
) -> Result<(), ProjectCommandError> {
    match written.map_err(unavailable)? == expected as u64 {
        true => Ok(()),
        false => Err(ProjectCommandError::BindingConflict),
    }
}
