//! The writes of one classified command: the records of its outcome, its Receipt, and its key.

use std::convert::Infallible;

use storyos_application::{ProjectCommandEnvelope, ProjectCommandError, ProjectCommandSettlement};
use storyos_core::TransitionOutcome;

use super::admission::insert_admission;
use super::records::{ReceiptRecord, insert_activity_payload, insert_receipt, write_counters};
use super::revision_write::session_problem;
use super::surface::RowsWrite;
use super::*;
use crate::editor_session::session_after_command;
use crate::statement_cache::Client;

/// Writes the Admission, the Domain Receipt, the counters, the profile or zero-authority records, and
/// the fence of one classified command in one group. The database runs them in their order, and the
/// first error in this order is the error of the command (ADR 0165, rule 7).
pub(super) async fn settle_classified<C: ProjectCommand>(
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
        zero_rows,
    } = classification;
    let mut zero_activity = None;
    let (mut zero_fields, zero_refs, zero_effect) = match zero_receipt {
        ZeroReceipt::Reason => (serde_json::Map::new(), ReceiptRefs::default(), None),
        ZeroReceipt::Observed {
            fields,
            refs,
            effect,
        } => (fields, refs, Some(effect)),
        ZeroReceipt::Activity { effect, activity } => {
            zero_activity = Some(activity);
            (serde_json::Map::new(), ReceiptRefs::default(), Some(effect))
        }
    };
    let classified = classified.map_applied(|(applied, plan)| {
        let receipt = command.applied_receipt(&applied, &plan, &counters);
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
            insert_admission(client, envelope, C::SPEC.kind, &admission),
            insert_receipt(client, envelope, receipt, commit_ids),
            C::SPEC.response.settle_with_the_receipt(client, envelope, C::SPEC.kind.as_str()),
        );
        if !admitted? {
            return Err(C::missing_admission());
        }
        let receipt_created_at = receipt_created_at?;
        settled?;
        Ok(receipt_created_at)
    };
    // The answer reads the Editor Session and the Project after the writes of the group. The box
    // keeps the future of each command small on the stack.
    let answer = Box::pin(async {
        let (session, response) = tokio::join!(
            biased;
            async {
                match command.answer_session() {
                    Some(session) => session_after_command(client, &envelope.project_scope, session)
                        .await
                        .map_err(session_problem),
                    None => Ok(None),
                }
            },
            C::SPEC.response.settle(client, envelope, C::SPEC.kind.as_str()),
        );
        Ok::<_, ProjectCommandError>((session?, response?))
    });
    let mut taken = counters;
    let applied_or_zero = match classified {
        TransitionOutcome::Applied(applied) => Ok(applied),
        TransitionOutcome::NoEffect(reason) => Err(TransitionOutcome::NoEffect(reason)),
        TransitionOutcome::Conflicted(reason) => Err(TransitionOutcome::Conflicted(reason)),
        TransitionOutcome::Refused(reason) => Err(TransitionOutcome::Refused(reason)),
    };
    let (receipt_created_at, outcome, zero_authority_effect, (session, response)) =
        match applied_or_zero {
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
                let CommandWrite {
                    rows,
                    profile,
                    after_authority,
                } = command.apply(envelope, project, &sequences, plan, applied)?;
                let input = PersistInput::from_facts(&PersistFacts {
                    project,
                    activity_kind: C::SPEC.activity_kind,
                    variant,
                });
                let (receipt_created_at, counted, written, applied, referred, response) = tokio::join!(
                    biased;
                    write_receipt(&receipt, &commit_ids),
                    write_counters(client, &envelope.project_scope, counters, taken),
                    write_rows(client, envelope, command, rows),
                    C::Profile::persist(client, envelope, input, sequences, profile),
                    write_rows(client, envelope, command, after_authority),
                    answer,
                );
                let receipt_created_at = receipt_created_at?;
                counted?;
                written?;
                let applied = applied?;
                // `after_authority` can send a statement after the response, so an error of the response
                // that is its own comes first.
                let response = match response {
                    Err(error) if !contention::after_earlier_failure(&error) => {
                        return Err(error.into());
                    }
                    response => response,
                };
                referred?;
                let outcome = TransitionOutcome::Applied(applied);
                (receipt_created_at, outcome, None, response?)
            }
            Err(outcome) => {
                let (receipt_created_at, rows, activity, response) = tokio::join!(
                    biased;
                    write_receipt(&receipt, &[]),
                    async {
                        match zero_rows {
                            Some(rows) => rows(client, envelope).await,
                            None => Ok(()),
                        }
                    },
                    write_zero_activity::<C>(client, envelope, &receipt, zero_activity, counters),
                    answer,
                );
                let receipt_created_at = receipt_created_at?;
                rows?;
                activity?;
                let outcome = outcome.map_applied(|never: Infallible| match never {});
                (receipt_created_at, outcome, zero_effect, response?)
            }
        };
    Ok(ProjectCommandSettlement {
        ids: envelope.ids.clone(),
        receipt_created_at,
        outcome,
        response,
        zero_authority_effect,
        editor_session: session.map(Box::new),
    })
}

async fn write_rows<C: ProjectCommand>(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    command: &C,
    rows: Option<RowsWrite<'_, C>>,
) -> Result<(), ProjectCommandError> {
    match rows {
        Some(rows) => rows(command, client, envelope).await,
        None => Ok(()),
    }
}

/// Writes the Activity record of a zero-authority outcome that has one.
async fn write_zero_activity<C: ProjectCommand>(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    receipt: &ReceiptRecord,
    activity: Option<serde_json::Value>,
    counters: CommitCounters,
) -> Result<(), ProjectCommandError> {
    let Some(activity) = activity else {
        return Ok(());
    };
    let mut taken = counters;
    let sequences = ActivityOnly::allocate(&mut taken);
    let (counted, inserted) = tokio::join!(
        biased;
        write_counters(client, &envelope.project_scope, counters, taken),
        insert_activity_payload(
            client,
            envelope,
            receipt.result,
            C::SPEC.activity_kind,
            sequences.project_activity_position,
            &sequences.project_activity_event_id,
            activity,
        ),
    );
    counted?;
    inserted
}
