//! The fixed Author Command Admission, Core Transition, and Command Acknowledgement sequence
//! of the project commands (ADR 0041, ADR 0076).

use std::convert::Infallible;

use crate::statement_cache::Client;
use storyos_application::{
    CommandCorrelation, DiagnosticField, ProjectCommandEnvelope, ProjectCommandError,
    ProjectCommandSettlement,
};
use storyos_core::TransitionOutcome;

use crate::PostgresProjectReader;

mod action_only;
mod activity_only;
mod admission;
mod admit;
mod applied_variant;
mod authoritative_revision;
mod chapter_selection;
mod contention;
mod idempotency_key;
mod one_transaction;
mod profile;
mod records;
mod response;
mod revision_write;
mod settlement_shape;
mod skeleton;
mod structural;
mod structural_records;
mod surface;
mod zero_authority;
use crate::command_replay::{CommandReplay, EffectKey, ReplayFault, read_command_replay};
pub(crate) use action_only::{ActionOnly, ActionSequence};
pub(crate) use activity_only::{ActivityOnly, ActivitySequences, ActivityWrite};
use admission::insert_admission;
pub(crate) use admit::{AdmitCommand, AdmitSpec, admit_project_command};
pub(crate) use applied_variant::AppliedVariant;
pub(crate) use authoritative_revision::{
    ActionDisposition, AuthoritativeRevision, RevisionBase, RevisionMembers, RevisionSequences,
    RevisionWrite,
};
pub(crate) use chapter_selection::{ChapterSelection, ChapterSelectionWrite};
pub(crate) use contention::CommandError;
pub(crate) use idempotency_key::{KeyState, SAVE_IN_PROGRESS, claim_key, close_key, key_state};
pub(crate) use one_transaction::settle_in_one_transaction;
pub(crate) use profile::{
    PersistFacts, PersistInput, SelectsRecords, SettlementProfile, SingleRecordSet,
};
pub(crate) use records::{CommitCounters, insert_author_action};
use records::{
    ReceiptRecord, insert_activity_payload, insert_receipt, read_counters, write_counters,
};
pub(crate) use response::CommandResponse;
pub(crate) use revision_write::write_revision;
pub(crate) use settlement_shape::{AppliedRecord, SettlementShape};
pub(crate) use skeleton::replay_problem;
use skeleton::{FirstUse, KeyUse, record_ids, record_result, use_key};
pub(crate) use structural::{
    CurrentChapterChange, SessionBase, Structural, StructureIdentity, StructureWrite,
};
use surface::Effect;
pub(crate) use surface::{
    AppliedReceipt, Classification, Classified, CommandSpec, CommandWrite, Conflict, NoEffect,
    ProfileSequences, ProjectCommand, Refusal, SettledCommand, ZeroEffect,
};
pub(crate) use zero_authority::{
    NoZeroAuthority, ZeroAuthority, ZeroAuthorityRows, ZeroAuthorityWrite, ZeroOutcome, ZeroReceipt,
};

/// The action class and Editor Session binding that the Author Command Admission records.
pub(crate) enum Admission {
    /// A command without an Editor Session.
    Project(ProjectActionClass),
    /// A command of an Editor Session.
    ExplicitEditorCommand(EditorAdmission),
    /// A direct editor action of an Editor Session, for example an Author Edit. The insert requires
    /// the expected Revision and head of the Chapter, and an active Project.
    DirectEditorAction(DirectEditorAdmission),
}

/// The Author Edit columns of a direct editor action Admission.
pub(crate) struct DirectEditorAdmission {
    pub(crate) editor_session_id: String,
    pub(crate) chapter_object_id: String,
    pub(crate) expected_authoritative_revision_id: String,
    pub(crate) expected_proposal_head_revision_ids: Vec<String>,
    pub(crate) target_refs: Vec<String>,
    pub(crate) observed_ownership_partition: String,
    pub(crate) editor_contract_revision: String,
    pub(crate) undo_group_id: String,
    pub(crate) completed_intent_record_id: String,
    pub(crate) local_intent_sequence: u64,
}

/// The action class of an Admission without an Editor Session. Each class writes the same columns.
pub(crate) enum ProjectActionClass {
    ExplicitProjectCommand,
    AgentRunStart,
    AgentRunControl,
}

pub(crate) struct EditorAdmission {
    pub(crate) editor_session_id: String,
    pub(crate) chapter_object_id: Option<String>,
    pub(crate) expected_authoritative_revision_id: Option<String>,
    /// The Manuscript Block references that the command targets, in command order.
    pub(crate) target_refs: Vec<String>,
}

/// The head arrays that the Domain Receipt of every outcome records.
#[derive(Default)]
pub(crate) struct ReceiptHeads {
    pub(crate) expected: Vec<String>,
    pub(crate) prior: Vec<String>,
    pub(crate) resulting: Vec<String>,
}

/// The Proposal Revision and condition references that one Domain Receipt records.
#[derive(Default)]
pub(crate) struct ReceiptRefs {
    pub(crate) proposal_revision_ids: Vec<String>,
    pub(crate) condition_refs: Vec<String>,
}

/// The effect rows of the command that an exact retry reads in the replay transaction.
pub(crate) enum ReplayEffect {
    NoQuery,
    /// One query that takes the owner, Project, and Receipt identities as `$1`, `$2`, and `$3`.
    /// Its optional row holds one JSON object text.
    Query(&'static str),
}

/// The Project row that the sequence locks before a command loads its own facts.
pub(crate) struct LockedProject {
    pub(crate) tree_revision: u64,
    pub(crate) current_chapter_id: Option<String>,
    /// The default first line of a paragraph with no value of its own.
    pub(crate) paragraph_first_line: storyos_core::FirstLine,
}

#[tracing::instrument(skip_all, fields(
    command_kind = C::SPEC.kind.diagnostic(),
    project_id = envelope.project_scope.project_id.diagnostic(),
    command_id = tracing::field::Empty,
    author_command_admission_id = tracing::field::Empty,
    correlation_id = CommandCorrelation::from(envelope).diagnostic(),
    outcome = tracing::field::Empty,
))]
pub(crate) async fn settle_project_command<C: ProjectCommand>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    command: &C,
) -> Result<SettledCommand<C>, C::Error> {
    const {
        assert!(
            AppliedVariant::all_name_kind(C::SPEC.applied, C::SPEC.kind),
            "a Forward applied variant names the Forward command of the command kind"
        );
    }
    let settled = async {
        match use_key(store, envelope, &Settle(command)).await? {
            KeyUse::Committed(settled) => Ok(settled),
            KeyUse::Settled(receipt_id) => {
                replay_receipt(store, envelope, command, &receipt_id).await
            }
            KeyUse::InProgress => Err(ProjectCommandError::BindingConflict.into()),
        }
    }
    .await;
    record_result(&settled);
    settled
}

/// The first use of a command that settles in the transaction of its claim.
struct Settle<'c, C>(&'c C);

impl<C: ProjectCommand> FirstUse for Settle<'_, C> {
    type Output = SettledCommand<C>;
    type Error = C::Error;
    /// A command that settles `IN_ONE_GROUP` also reads the counters. They come last, because each
    /// command locks its own rows before them.
    type Reads = (
        Result<C::Reads, C::Error>,
        Option<Result<CommitCounters, ProjectCommandError>>,
    );
    const REFUSAL_ON_CONTENTION: Option<fn() -> C::Error> = C::SPEC.contention_refusal;

    async fn read(&self, client: &Client, envelope: &ProjectCommandEnvelope) -> Self::Reads {
        tokio::join!(
            biased;
            self.0.read(client, envelope),
            async {
                match C::IN_ONE_GROUP {
                    true => Some(read_counters(client, &envelope.project_scope).await),
                    false => None,
                }
            },
        )
    }

    async fn write(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: LockedProject,
        (reads, counters): Self::Reads,
    ) -> Result<SettledCommand<C>, C::Error> {
        record_ids(
            &envelope.ids.command_id,
            &envelope.ids.author_command_admission_id,
        );
        let command = self.0;
        let classified = command.classify(client, envelope, &project, reads?).await?;
        let counters = match counters {
            Some(counters) => counters?,
            None => {
                let (admitted, counters) = tokio::join!(
                    biased;
                    insert_admission(client, envelope, C::SPEC.kind, &classified.admission),
                    read_counters(client, &envelope.project_scope),
                );
                if !admitted? {
                    return Err(command.diagnose_missing_admission(client, envelope).await);
                }
                counters?
            }
        };
        settle_classified(client, envelope, command, &project, classified, counters).await
    }
}

/// Writes the Domain Receipt, the counters, the profile or zero-authority records, and the fence of
/// one classified command. The writes of a command that settles `IN_ONE_GROUP` go together with its
/// Admission. The database runs them in their order, and the first error in this order is the
/// error of the command.
async fn settle_classified<C: ProjectCommand>(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &C,
    project: &LockedProject,
    classification: Classification<C>,
    counters: CommitCounters,
) -> Result<SettledCommand<C>, C::Error> {
    let Classification {
        outcome: classified,
        admission,
        heads,
        zero_receipt,
    } = classification;
    let (mut zero_fields, zero_refs, observed_effect) = match zero_receipt {
        ZeroReceipt::Reason => (serde_json::Map::new(), ReceiptRefs::default(), None),
        ZeroReceipt::Observed {
            fields,
            refs,
            effect,
        } => (fields, refs, Some(effect)),
    };
    let classified = classified.map_applied(|(applied, plan)| {
        let receipt = command.applied_receipt(&applied, &plan);
        (applied, plan, receipt)
    });
    let receipt = ReceiptRecord {
        result: match &classified {
            TransitionOutcome::Applied((_, _, receipt)) => receipt.variant.result_kind(),
            TransitionOutcome::NoEffect(_)
            | TransitionOutcome::Conflicted(_)
            | TransitionOutcome::Refused(_) => classified.receipt_result_kind(),
        },
        // A reason value that records no code keeps only the observed fields.
        payload: {
            if let Some(code) = classified.reason_code() {
                zero_fields.insert("reason".to_owned(), code.into());
            }
            serde_json::Value::Object(zero_fields).to_string()
        },
        command_kind: C::SPEC.kind.as_str(),
        heads,
        refs: zero_refs,
        revision_ids: Vec::new(),
    };
    // A zero-authority outcome records its reason code, and an applied variant its result kind.
    let recorded = classified.reason_code().unwrap_or(receipt.result);
    tracing::Span::current().record("outcome", recorded.diagnostic());
    let write_receipt = async |receipt: &ReceiptRecord, commit_ids: &[String]| {
        let (admitted, receipt_created_at, settled) = tokio::join!(
            biased;
            async {
                match C::IN_ONE_GROUP {
                    true => insert_admission(client, envelope, C::SPEC.kind, &admission).await,
                    false => Ok(true),
                }
            },
            insert_receipt(client, envelope, receipt, commit_ids),
            C::SPEC.response.settle_with_the_receipt(client, envelope, C::SPEC.kind.as_str()),
        );
        if !admitted? {
            return Err(command.diagnose_missing_admission(client, envelope).await);
        }
        let receipt_created_at = receipt_created_at?;
        settled?;
        Ok(receipt_created_at)
    };
    // The response reads the Project after each write of the command, so it is the last statement.
    let settle_key = || {
        C::SPEC
            .response
            .settle(client, envelope, C::SPEC.kind.as_str())
    };
    let settle_key_in_the_group = async {
        match C::IN_ONE_GROUP {
            true => settle_key().await.map(Some),
            false => Ok(None),
        }
    };
    let mut taken = counters;
    let applied_or_zero = match classified {
        TransitionOutcome::Applied(applied) => Ok(applied),
        TransitionOutcome::NoEffect(reason) => Err(TransitionOutcome::NoEffect(reason)),
        TransitionOutcome::Conflicted(reason) => Err(TransitionOutcome::Conflicted(reason)),
        TransitionOutcome::Refused(reason) => Err(TransitionOutcome::Refused(reason)),
    };
    let (receipt_created_at, outcome, zero_authority_effect, response) = match applied_or_zero {
        Ok((
            applied,
            plan,
            AppliedReceipt {
                variant,
                payload,
                refs,
            },
        )) => {
            let sequences = plan.allocate_records(&mut taken);
            let revision_ids = C::Profile::revision_ids(&sequences);
            let mut receipt = ReceiptRecord {
                payload,
                refs,
                ..receipt
            };
            if !revision_ids.is_empty() {
                receipt.heads.resulting.clone_from(&revision_ids);
            }
            receipt.revision_ids = revision_ids;
            let commit_ids = C::Profile::commit_ids(&sequences);
            let applied_rows = async {
                let CommandWrite {
                    rows,
                    profile,
                    after_authority,
                } = command
                    .apply(client, envelope, project, &sequences, plan, applied)
                    .await?;
                let input = PersistInput::from_facts(&PersistFacts {
                    project,
                    activity_kind: C::SPEC.activity_kind,
                    variant,
                });
                let (written, applied) = tokio::join!(
                    biased;
                    async {
                        match rows {
                            Some(rows) => rows(command, client, envelope).await,
                            None => Ok(()),
                        }
                    },
                    C::Profile::persist(client, envelope, input, sequences, profile),
                );
                written?;
                let applied = applied?;
                if let Some(after_authority) = after_authority {
                    after_authority(command, client, envelope, &applied).await?;
                }
                Ok::<_, C::Error>(applied)
            };
            let (receipt_created_at, counted, applied, response) = tokio::join!(
                biased;
                write_receipt(&receipt, &commit_ids),
                write_counters(client, &envelope.project_scope, taken),
                applied_rows,
                settle_key_in_the_group,
            );
            let receipt_created_at = receipt_created_at?;
            counted?;
            let outcome = TransitionOutcome::Applied(applied?);
            (receipt_created_at, outcome, None, response?)
        }
        Err(outcome) => {
            let (receipt_created_at, effect, response) = tokio::join!(
                biased;
                write_receipt(&receipt, &[]),
                write_zero_authority(client, envelope, command, project, &outcome, taken),
                settle_key_in_the_group,
            );
            let receipt_created_at = receipt_created_at?;
            let effect = effect?.or(observed_effect);
            let outcome = outcome.map_applied(|never| match never {});
            (receipt_created_at, outcome, effect, response?)
        }
    };
    let response = match response {
        Some(response) => response,
        None => settle_key().await?,
    };
    Ok(ProjectCommandSettlement {
        ids: envelope.ids.clone(),
        receipt_created_at,
        outcome,
        response,
        zero_authority_effect,
    })
}

/// Writes the rows of a zero-authority outcome, and gives the effect of the written rows.
async fn write_zero_authority<C: ProjectCommand>(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &C,
    project: &LockedProject,
    outcome: &TransitionOutcome<Infallible, NoEffect<C>, Conflict<C>, Refusal<C>>,
    mut counters: CommitCounters,
) -> Result<Option<ZeroEffect<C>>, ProjectCommandError> {
    let zero_outcome = match outcome {
        TransitionOutcome::Applied(never) => match *never {},
        TransitionOutcome::NoEffect(reason) => ZeroOutcome::NoEffect(reason),
        TransitionOutcome::Conflicted(reason) => ZeroOutcome::Conflicted(reason),
        TransitionOutcome::Refused(reason) => ZeroOutcome::Refused(reason),
    };
    let Some(zero) = command.zero_authority() else {
        return Ok(None);
    };
    match zero.zero_authority_rows(&zero_outcome) {
        ZeroAuthorityRows::None => Ok(None),
        ZeroAuthorityRows::Effect => zero
            .write_zero_authority_effect(client, envelope, &zero_outcome)
            .await
            .map(Some),
        ZeroAuthorityRows::EffectWithActivity => {
            let activity = ActivityOnly::allocate(&mut counters);
            write_counters(client, &envelope.project_scope, counters).await?;
            let write = zero
                .write_zero_authority_activity(client, envelope, project, &activity)
                .await?;
            insert_activity_payload(
                client,
                envelope,
                outcome.receipt_result_kind(),
                C::SPEC.activity_kind,
                activity.project_activity_position,
                &activity.project_activity_event_id,
                write.activity,
            )
            .await?;
            Ok(Some(write.effect))
        }
    }
}

/// Replays the Domain Receipt `receipt_id` of one settled command.
async fn replay_receipt<C: ProjectCommand>(
    store: &PostgresProjectReader,
    envelope: &ProjectCommandEnvelope,
    command: &C,
    receipt_id: &str,
) -> Result<SettledCommand<C>, C::Error> {
    read_command_replay(
        store,
        &envelope.challenge_binding,
        receipt_id,
        &envelope.canonical_command_bytes,
        &C::SPEC.replay_effect,
        EffectKey::Receipt,
    )
    .await
    .and_then(|replay| replay_command(command, &replay))
    .map_err(|fault| replay_problem(fault).into())
}

fn replay_command<C: ProjectCommand>(
    command: &C,
    replay: &CommandReplay,
) -> Result<SettledCommand<C>, ReplayFault> {
    command.check_replay_binding(replay)?;
    decode_replay::<C>(
        replay,
        || command.decode(replay),
        || {
            let zero = command.zero_authority();
            zero.map_or(Ok(None), |zero| zero.decode_zero_authority_effect(replay))
        },
    )
}

/// Decodes a replay with the applied effect and the zero-authority effect of its command.
pub(crate) fn decode_replay<C: ProjectCommand>(
    replay: &CommandReplay,
    decode: impl FnOnce() -> Result<Effect<C>, ReplayFault>,
    decode_zero: impl FnOnce() -> Result<Option<ZeroEffect<C>>, ReplayFault>,
) -> Result<SettledCommand<C>, ReplayFault> {
    let outcome = replay.outcome::<NoEffect<C>, Conflict<C>, Refusal<C>>(C::SPEC.applied)?;
    let zero_authority_effect = match &outcome {
        TransitionOutcome::Applied(()) => None,
        TransitionOutcome::NoEffect(_)
        | TransitionOutcome::Conflicted(_)
        | TransitionOutcome::Refused(_) => {
            if replay.author_action_sequence.is_some() {
                return Err(ReplayFault::Unavailable(
                    "a zero-authority Receipt has an Author Action".into(),
                ));
            }
            decode_zero()?
        }
    };
    let outcome = match outcome {
        TransitionOutcome::Applied(()) => {
            TransitionOutcome::Applied(C::Profile::replay(decode, replay)?)
        }
        TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
        TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
        TransitionOutcome::Refused(reason) => TransitionOutcome::Refused(reason),
    };
    Ok(ProjectCommandSettlement {
        zero_authority_effect,
        ids: replay.ids.clone(),
        receipt_created_at: replay.receipt_created_at.clone(),
        response: C::SPEC.response.replay(replay)?,
        outcome,
    })
}

pub(crate) fn unavailable(
    error: impl Into<Box<dyn std::error::Error + Send + Sync>>,
) -> ProjectCommandError {
    ProjectCommandError::Unavailable(error.into())
}

#[cfg(test)]
#[path = "command_sequence_tests.rs"]
pub(crate) mod tests;
