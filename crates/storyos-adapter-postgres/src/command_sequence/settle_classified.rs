//! The writes of one classified command: the records of its outcome, its Receipt, and its key.

use std::convert::Infallible;

use storyos_application::{ProjectCommandEnvelope, ProjectCommandError, ProjectCommandSettlement};
use storyos_core::TransitionOutcome;

use super::admission::insert_admission;
use super::records::{ReceiptRecord, insert_activity_payload, insert_receipt, write_counters};
use super::*;
use crate::statement_cache::Client;

/// Writes the Domain Receipt, the counters, the profile or zero-authority records, and the fence of
/// one classified command. The writes of a command that settles `IN_ONE_GROUP` go together with its
/// Admission. The database runs them in their order, and the first error in this order is the
/// error of the command.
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
                write_counters(client, &envelope.project_scope, counters, taken),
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
                write_zero_authority(client, envelope, command, project, &outcome, counters),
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
    counters: CommitCounters,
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
            let mut taken = counters;
            let activity = ActivityOnly::allocate(&mut taken);
            write_counters(client, &envelope.project_scope, counters, taken).await?;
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
