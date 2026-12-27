use crate::statement_cache::Client;
use storyos_application::{
    ProjectCommandEnvelope, ProjectCommandError, ProposalWithdrawn, WithdrawProposalInput,
    WithdrawProposalSettlement, WithdrawalNote,
};
use storyos_contracts::CommandKind;
use storyos_core::{WithdrawProposal as CoreWithdraw, withdraw_proposal};
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault, StateAxis};
use crate::command_sequence::{
    ActionOnly, ActionSequence, AppliedVariant, Classification, CommandResponse, CommandSpec,
    CommandWrite, LockedProject, ProjectCommand, ReplayEffect, one_row, settle_project_command,
    unavailable,
};
use crate::proposal_decision::{decision_classification, decode_decision};
use crate::undo_compensation::ForwardCommand;

mod compensation;
pub(crate) use compensation::{AuthorWithdrawalCompensation, ObservedAuthorWithdrawal};

impl PostgresProjectReader {
    /// Settles one author Withdrawal of an open Proposal.
    pub async fn withdraw_proposal(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &WithdrawProposalInput,
    ) -> Result<WithdrawProposalSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The State Axes of the open Proposal Revision that a Withdrawal keeps.
pub(crate) struct OpenRevision {
    generation: String,
    validation: String,
}

impl ProjectCommand for WithdrawProposalInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::WithdrawProposal,
        applied: &[AppliedVariant::Forward(ForwardCommand::WithdrawProposal)],
        // The ActionOnly profile writes no Activity record.
        activity_kind: "",
        replay_effect: ReplayEffect::Query(
            "SELECT jsonb_build_object(
                      'withdrawal_event_id', withdrawal_event_id::text,
                      'preserved_generation', preserved_generation,
                      'preserved_validation', preserved_validation)::text
               FROM storyos.proposal_withdrawals
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND withdrawal_receipt_id = $3::text::uuid",
        ),
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: r#"{"transition":"withdraw"}"#,
    };
    type Error = ProjectCommandError;
    type Profile = ActionOnly;
    type Plan = OpenRevision;
    /// The identity of the new Proposal Withdrawal record.
    type Applied = String;
    type Settlement = WithdrawProposalSettlement;
    type Reads = tokio_postgres::Row;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, Self::Error> {
        let scope = &envelope.project_scope;
        client
            .query_opt(
                "SELECT head.current_revision_id::text, revision.generation, revision.validation,
                        revision.closure, proposal.chapter_id::text,
                        chapter_head.current_revision_id::text
                   FROM storyos.proposals AS proposal
                   JOIN storyos.proposal_heads AS head
                     ON (head.owner_user_id, head.project_id, head.proposal_id) =
                        (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                   JOIN storyos.proposal_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                         revision.revision_id) =
                        (head.owner_user_id, head.project_id, head.proposal_id,
                         head.current_revision_id)
                   LEFT JOIN storyos.authoritative_heads AS chapter_head
                     ON (chapter_head.owner_user_id, chapter_head.project_id,
                         chapter_head.manuscript_object_id) =
                        (proposal.owner_user_id, proposal.project_id, proposal.chapter_id)
                    AND NOT EXISTS (
                      SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                       WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                             (proposal.owner_user_id, proposal.project_id, proposal.chapter_id)
                    )
                  WHERE proposal.owner_user_id = $1::text::uuid
                    AND proposal.project_id = $2::text::uuid
                    AND proposal.proposal_id = $3::text::uuid",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &self.proposal_id,
                ],
            )
            .await
            .map_err(unavailable)?
            .ok_or(ProjectCommandError::MissingProject)
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        row: tokio_postgres::Row,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let chapter_object_id = row
            .get::<_, Option<String>>(/*idx*/ 4)
            .ok_or(ProjectCommandError::MissingProject)?;
        let closure = row.get::<_, String>(/*idx*/ 3);
        let outcome = withdraw_proposal(&CoreWithdraw {
            scope_matches: true,
            admission_valid: true,
            proposal_revision_current: row.get::<_, String>(/*idx*/ 0) == self.proposal_revision_id,
            closure_open: closure == "open",
            terminal_supersession: closure == "superseded",
            expected_target_matches_head: row.get::<_, Option<String>>(/*idx*/ 5).as_deref()
                == Some(self.expected_authoritative_revision_id.as_str()),
        });
        let open = OpenRevision {
            generation: row.get(/*idx*/ 1),
            validation: row.get(/*idx*/ 2),
        };
        Ok(decision_classification(
            outcome.map_applied(|()| (Uuid::now_v7().to_string(), open)),
            &self.editor_session_id,
            chapter_object_id,
            &self.expected_authoritative_revision_id,
        ))
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        ActionSequence(sequence): &ActionSequence,
        open: OpenRevision,
        withdrawal_event_id: String,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let withdrawn = ProposalWithdrawn {
            preserved_generation: open.generation,
            preserved_validation: open.validation,
            withdrawal_event_id,
        };
        let (sequence, recorded) = (sequence.to_string(), withdrawn.clone());
        let mut write = CommandWrite::new(withdrawn);
        write.after_authority = Some(Box::new(move |command: &Self, client, envelope| {
            Box::pin(async move {
                let scope = &envelope.project_scope;
                let note = match &command.withdrawal_note {
                    WithdrawalNote::Omitted => None,
                    WithdrawalNote::Present { text } => Some(text.as_str()),
                };
                let closed = async {
                    client
                        .execute(
                            "UPDATE storyos.proposal_revisions
                                SET closure = 'withdrawn'
                              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                                AND proposal_id = $3::text::uuid AND revision_id = $4::text::uuid
                                AND closure = 'open'",
                            &[
                                &scope.owner_user_id.as_ref(),
                                &scope.project_id.as_ref(),
                                &command.proposal_id,
                                &command.proposal_revision_id,
                            ],
                        )
                        .await
                };
                let inserted = async {
                    client
                        .execute(
                            "INSERT INTO storyos.proposal_withdrawals
                               (owner_user_id, project_id, withdrawal_event_id, proposal_id,
                                proposal_revision_id, withdrawal_reason, author_note,
                                withdrawal_receipt_id, author_action_sequence, preserved_generation,
                                preserved_validation)
                             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                                     $5::text::uuid, 'author_withdrew', $6, $7::text::uuid,
                                     $8::text::numeric, $9, $10)",
                            &[
                                &scope.owner_user_id.as_ref(),
                                &scope.project_id.as_ref(),
                                &recorded.withdrawal_event_id,
                                &command.proposal_id,
                                &command.proposal_revision_id,
                                &note,
                                &envelope.ids.receipt_id,
                                &sequence,
                                &recorded.preserved_generation,
                                &recorded.preserved_validation,
                            ],
                        )
                        .await
                };
                let (closed, inserted) = tokio::join!(biased; closed, inserted);
                if closed.map_err(unavailable)? != 1 {
                    return Err(ProjectCommandError::BindingConflict);
                }
                one_row(inserted, "the Proposal Withdrawal has no row")
            })
        }));
        Ok(write)
    }

    fn decode(&self, replay: &CommandReplay) -> Result<ProposalWithdrawn, ReplayFault> {
        decode_decision(replay, ("transition", "withdraw"), |record| {
            Ok(ProposalWithdrawn {
                preserved_generation: record.preserved(StateAxis::Generation)?,
                preserved_validation: record.preserved(StateAxis::Validation)?,
                withdrawal_event_id: record.text("withdrawal_event_id")?,
            })
        })
    }
}
