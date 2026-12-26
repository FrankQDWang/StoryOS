use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    ProjectCommandEnvelope, ProjectCommandError, ProposalOperationsRejected,
    RejectProposalOperationsInput, RejectProposalOperationsSettlement, RejectionNote,
};
use storyos_core::{
    ProposalBundlePolicy, ProposalOperationSelection, ProposalSelectionIntent, ReceiptResult,
    RejectProposalOperations as CoreReject, classify_proposal_selection,
    reject_proposal_operations,
};
use tokio_postgres::types::ToSql;
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault, StateAxis};
use crate::command_sequence::{
    ActionOnly, ActionSequence, AppliedVariant, Classification, CommandResponse, CommandSpec,
    CommandWrite, LockedProject, ProjectCommand, ReplayEffect, ZeroAuthority, ZeroAuthorityRows,
    ZeroOutcome, one_row, settle_project_command, unavailable,
};
use crate::proposal_decision::{decision_classification, decode_decision};
use crate::undo_compensation::ForwardCommand;

mod compensation;
pub(crate) use compensation::{ObservedRejection, RejectionCompensation};

impl PostgresProjectReader {
    /// Settles one author rejection of selected pending Proposal Operations.
    pub async fn reject_proposal_operations(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &RejectProposalOperationsInput,
    ) -> Result<RejectProposalOperationsSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The Proposal State Axes of the current Proposal Revision that a rejection preserves.
pub(crate) struct RejectedRevision {
    generation: String,
    validation: String,
    closure: String,
}

/// The Proposal with its current Revision, and its Operations.
pub(crate) struct RejectionReads {
    proposal: Option<tokio_postgres::Row>,
    operations: Vec<tokio_postgres::Row>,
}

/// The outcome that one rejection record keeps.
enum RejectionRecord<'a> {
    /// An applied rejection and the Proposal State Axes that its acknowledgement preserves.
    Applied(&'a RejectedRevision),
    Zero(ReceiptResult),
}

/// Inserts the rejection record that every outcome writes with its Receipt.
async fn insert_rejection_record(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &RejectProposalOperationsInput,
    record: RejectionRecord<'_>,
) -> Result<(), ProjectCommandError> {
    let scope = &envelope.project_scope;
    let selected_operation_id = input
        .selected_pending_operation_ids
        .first()
        .ok_or(ProjectCommandError::BindingConflict)?;
    let (result, rejection_reason, preserved) = match record {
        RejectionRecord::Applied(rejected) => (
            RejectProposalOperationsInput::SPEC.applied[0].result_kind(),
            Some("author_declined"),
            Some(rejected),
        ),
        RejectionRecord::Zero(result) => (result.code(), None, None),
    };
    let rejection_note = match &input.rejection_note {
        RejectionNote::Omitted => None,
        RejectionNote::Present { text } => Some(text.as_str()),
    };
    let inserted = client
        .execute(
            "INSERT INTO storyos.proposal_rejection_receipts
               (owner_user_id, project_id, rejection_receipt_id, proposal_id,
                proposal_revision_id, selected_operation_id, result, rejection_reason,
                rejection_note, preserved_generation, preserved_validation, preserved_closure)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::uuid, $7, $8, $9, $10, $11, $12)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &envelope.ids.receipt_id,
                &input.proposal_id,
                &input.proposal_revision_id,
                selected_operation_id,
                &result,
                &rejection_reason,
                &rejection_note,
                &preserved.map(|rejected| rejected.generation.as_str()),
                &preserved.map(|rejected| rejected.validation.as_str()),
                &preserved.map(|rejected| rejected.closure.as_str()),
            ],
        )
        .await;
    one_row(inserted, "the rejection record has no row")
}

/// Resolves the selected Operations as rejected.
async fn resolve_operations(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &RejectProposalOperationsInput,
) -> Result<(), ProjectCommandError> {
    let scope = &envelope.project_scope;
    let updated = client
        .execute(
            "UPDATE storyos.proposal_operations
                SET resolution = 'rejected', reservation_state = 'resolved'
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid
                AND operation_id = ANY($4::text[]::uuid[])
                AND resolution = 'pending'",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &input.proposal_id,
                &input.selected_pending_operation_ids,
            ],
        )
        .await
        .map_err(unavailable)?;
    if usize::try_from(updated).ok() != Some(input.selected_pending_operation_ids.len()) {
        return Err(ProjectCommandError::BindingConflict);
    }
    Ok(())
}

/// Inserts one resolution event for each selected Operation, in the order of the selection.
async fn insert_resolutions(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &RejectProposalOperationsInput,
    event_ids: &[String],
    author_action_sequence: &str,
) -> Result<(), ProjectCommandError> {
    let scope = &envelope.project_scope;
    let inserted = client
        .execute(
            "INSERT INTO storyos.proposal_operation_resolutions
               (owner_user_id, project_id, resolution_event_id, proposal_id,
                proposal_revision_id, operation_id, prior_resolution,
                resulting_resolution, rejection_receipt_id, author_action_sequence)
             SELECT $1::text::uuid, $2::text::uuid, resolved.event_id::uuid, $3::text::uuid,
                    $4::text::uuid, resolved.operation_id::uuid, 'pending', 'rejected',
                    $5::text::uuid, $6::text::numeric
               FROM unnest($7::text[], $8::text[]) AS resolved(event_id, operation_id)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &input.proposal_id,
                &input.proposal_revision_id,
                &envelope.ids.receipt_id,
                &author_action_sequence,
                &event_ids,
                &input.selected_pending_operation_ids,
            ],
        )
        .await
        .map_err(unavailable)?;
    if inserted != event_ids.len() as u64 {
        return Err(unavailable("a resolution event has no row"));
    }
    Ok(())
}

impl ProjectCommand for RejectProposalOperationsInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::RejectProposalOperations,
        applied: &[AppliedVariant::Forward(
            ForwardCommand::RejectProposalOperations,
        )],
        // The ActionOnly profile writes no Activity record.
        activity_kind: "",
        replay_effect: ReplayEffect::Query(
            "SELECT jsonb_build_object(
                      'resolution_event_id', resolution.resolution_event_id::text,
                      'preserved_generation', rejection.preserved_generation,
                      'preserved_validation', rejection.preserved_validation,
                      'preserved_closure', rejection.preserved_closure)::text
               FROM storyos.proposal_rejection_receipts AS rejection
               JOIN storyos.proposal_operation_resolutions AS resolution
                 ON (resolution.owner_user_id, resolution.project_id,
                     resolution.rejection_receipt_id, resolution.operation_id) =
                    (rejection.owner_user_id, rejection.project_id,
                     rejection.rejection_receipt_id, rejection.selected_operation_id)
              WHERE rejection.owner_user_id = $1::text::uuid
                AND rejection.project_id = $2::text::uuid
                AND rejection.rejection_receipt_id = $3::text::uuid",
        ),
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: r#"{"rejection_reason":"author_declined"}"#,
    };
    type Error = ProjectCommandError;
    type Profile = ActionOnly;
    type Applied = ();
    type Plan = RejectedRevision;
    type Settlement = RejectProposalOperationsSettlement;
    type Reads = RejectionReads;
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<RejectionReads, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let proposal: [&(dyn ToSql + Sync); 3] = [
            &scope.owner_user_id.as_ref(),
            &scope.project_id.as_ref(),
            &self.proposal_id,
        ];
        let (proposal, operations) = tokio::join!(
            biased;
            client.query_opt(
                "SELECT head.current_revision_id::text, revision.generation, revision.validation,
                        revision.closure, proposal.chapter_id::text,
                        chapter_head.current_revision_id::text, proposal.bundle_policy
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
                &proposal,
            ),
            client.query(
                "SELECT operation_id::text, resolution,
                        COALESCE(predecessor_operation_ids::text[], '{}')
                   FROM storyos.proposal_operations
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND proposal_id = $3::text::uuid
                  ORDER BY operation_id",
                &proposal,
            ),
        );
        Ok(RejectionReads {
            proposal: proposal.map_err(unavailable)?,
            operations: operations.map_err(unavailable)?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        reads: RejectionReads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let row = reads.proposal.ok_or(ProjectCommandError::MissingProject)?;
        let operations = reads
            .operations
            .into_iter()
            .map(|operation| ProposalOperationSelection {
                operation_id: operation.get(/*idx*/ 0),
                resolution: operation.get(/*idx*/ 1),
                predecessor_operation_ids: operation.get(/*idx*/ 2),
            })
            .collect::<Vec<_>>();
        let selection = classify_proposal_selection(
            &self.selected_pending_operation_ids,
            &operations,
            ProposalBundlePolicy::from_stored(&row.get::<_, String>(/*idx*/ 6)),
            ProposalSelectionIntent::Reject,
        );
        let rejected = RejectedRevision {
            generation: row.get(/*idx*/ 1),
            validation: row.get(/*idx*/ 2),
            closure: row.get(/*idx*/ 3),
        };
        let outcome = reject_proposal_operations(&CoreReject {
            scope_matches: true,
            admission_valid: true,
            proposal_revision_current: row.get::<_, String>(/*idx*/ 0) == self.proposal_revision_id,
            closure_open: rejected.closure == "open",
            selected_operations_pending: selection.all_selected_pending,
            selection_duplicate_free: selection.duplicate_free,
            required_dependencies_met: selection.required_dependencies_met,
            bundle_closure_complete: selection.bundle_closure_complete,
            expected_target_matches_head: row.get::<_, Option<String>>(/*idx*/ 5).as_deref()
                == Some(self.expected_authoritative_revision_id.as_str()),
        });
        Ok(decision_classification(
            outcome.map_applied(|()| ((), rejected)),
            &self.editor_session_id,
            row.get(/*idx*/ 4),
            &self.expected_authoritative_revision_id,
        ))
    }

    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        ActionSequence(author_action_sequence): &ActionSequence,
        rejected: RejectedRevision,
        _applied: (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let event_ids: Vec<String> = self
            .selected_pending_operation_ids
            .iter()
            .map(|_| Uuid::now_v7().to_string())
            .collect();
        let resolution_event_id = event_ids
            .first()
            .cloned()
            .ok_or(ProjectCommandError::BindingConflict)?;
        let profile = ProposalOperationsRejected {
            preserved_generation: rejected.generation.clone(),
            preserved_validation: rejected.validation.clone(),
            preserved_closure: rejected.closure.clone(),
            resolution_event_id,
        };
        let sequence = author_action_sequence.to_string();
        Ok(CommandWrite::with_rows(
            profile,
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let (resolved, recorded, events) = tokio::join!(
                        biased;
                        resolve_operations(client, envelope, input),
                        insert_rejection_record(
                            client,
                            envelope,
                            input,
                            RejectionRecord::Applied(&rejected),
                        ),
                        insert_resolutions(client, envelope, input, &event_ids, &sequence),
                    );
                    resolved.and(recorded).and(events)
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<ProposalOperationsRejected, ReplayFault> {
        decode_decision(replay, ("rejection_reason", "author_declined"), |record| {
            Ok(ProposalOperationsRejected {
                preserved_generation: record.preserved(StateAxis::Generation)?,
                preserved_validation: record.preserved(StateAxis::Validation)?,
                preserved_closure: record.preserved(StateAxis::Closure)?,
                resolution_event_id: record.text("resolution_event_id")?,
            })
        })
    }

    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        Some(self)
    }
}

/// A conflicted or refused rejection writes its rejection record.
impl ZeroAuthority<RejectProposalOperationsInput> for RejectProposalOperationsInput {
    fn zero_authority_rows(&self, outcome: &ZeroOutcome<'_, Self>) -> ZeroAuthorityRows {
        match outcome {
            ZeroOutcome::NoEffect(reason) => match **reason {},
            ZeroOutcome::Conflicted(_) | ZeroOutcome::Refused(_) => ZeroAuthorityRows::Effect,
        }
    }

    async fn write_zero_authority_effect(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        outcome: &ZeroOutcome<'_, Self>,
    ) -> Result<(), ProjectCommandError> {
        let result = match outcome {
            ZeroOutcome::NoEffect(reason) => match **reason {},
            ZeroOutcome::Conflicted(_) => ReceiptResult::Conflicted,
            ZeroOutcome::Refused(_) => ReceiptResult::Refused,
        };
        insert_rejection_record(client, envelope, self, RejectionRecord::Zero(result)).await
    }

    fn decode_zero_authority_effect(
        &self,
        _replay: &CommandReplay,
    ) -> Result<Option<()>, ReplayFault> {
        Ok(Some(()))
    }
}
