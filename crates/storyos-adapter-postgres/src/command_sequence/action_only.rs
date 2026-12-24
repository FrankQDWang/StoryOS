//! The `ActionOnly` settlement profile: one Author Action and no Project Activity record,
//! Authoritative Commit, or Snapshot (ADR 0076). The action is a Forward action, but the save of a
//! candidate can write a Compensation (ADR 0154).

use crate::statement_cache::Client;
use storyos_application::{
    ActionApplied, ProjectCommandEnvelope, ProjectCommandError, ProjectScope,
};

use super::{ActionDisposition, AppliedVariant, SettlementProfile, SingleRecordSet, unavailable};
use crate::command_replay::{CommandReplay, ReplayFault};

/// The Author Action Sequence position that one Author Action uses.
pub(crate) struct ActionSequence(pub(crate) u64);

pub(crate) struct ActionOnly;

impl ActionOnly {
    /// Writes the Author Action of the applied outcome with `disposition`.
    pub(crate) async fn write<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        variant: AppliedVariant,
        ActionSequence(sequence): ActionSequence,
        disposition: ActionDisposition,
        effect: E,
    ) -> Result<ActionApplied<E>, ProjectCommandError> {
        let (disposition, source_sequence) = disposition.columns();
        client
            .execute(
                "INSERT INTO storyos.author_action_entries
                   (owner_user_id, project_id, author_action_sequence, disposition,
                    compensated_source_sequence, receipt_id, receipt_result_kind)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4,
                         $5::text::numeric, $6::text::uuid, $7::text)",
                &[
                    &envelope.project_scope.owner_user_id.as_ref(),
                    &envelope.project_scope.project_id.as_ref(),
                    &sequence.to_string(),
                    &disposition,
                    &source_sequence,
                    &envelope.ids.receipt_id,
                    &variant.result_kind(),
                ],
            )
            .await
            .map_err(unavailable)?;
        Ok(ActionApplied {
            effect,
            author_action_sequence: sequence,
        })
    }

    /// Replays an outcome whose Author Action has one of `dispositions`.
    pub(crate) fn replay_as<E: Send>(
        dispositions: &[&str],
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<ActionApplied<E>, ReplayFault> {
        let sequence = replay
            .author_action_disposition
            .as_deref()
            .filter(|disposition| dispositions.contains(disposition))
            .and(replay.author_action_sequence.as_deref())
            .ok_or_else(|| {
                ReplayFault::Unavailable("the applied Receipt has no Author Action".into())
            })?;
        let author_action_sequence = sequence
            .parse()
            .map_err(|error| ReplayFault::Unavailable(Box::new(error)))?;
        Ok(ActionApplied {
            effect: decode()?,
            author_action_sequence,
        })
    }
}

impl SingleRecordSet for ActionOnly {
    async fn allocate(
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<ActionSequence, ProjectCommandError> {
        let sequence = client
            .query_one(
                "INSERT INTO storyos.scope_counters AS counters
                   (owner_user_id, project_id, author_action_sequence)
                 VALUES ($1::text::uuid, $2::text::uuid, 1)
                 ON CONFLICT (owner_user_id, project_id)
                 DO UPDATE SET author_action_sequence = counters.author_action_sequence + 1
                 RETURNING counters.author_action_sequence::text",
                &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
            )
            .await
            .map_err(unavailable)?
            .get::<_, String>(/*idx*/ 0);
        Ok(ActionSequence(sequence.parse().map_err(unavailable)?))
    }
}

impl SettlementProfile for ActionOnly {
    type Sequences = ActionSequence;
    type Write<E: Send> = E;
    type Applied<E: Send> = ActionApplied<E>;
    /// The Receipt result kind of the Author Action comes from the applied variant.
    type Input = AppliedVariant;

    fn commit_ids(_sequences: &ActionSequence) -> Vec<String> {
        Vec::new()
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        variant: AppliedVariant,
        sequence: ActionSequence,
        effect: E,
    ) -> Result<ActionApplied<E>, ProjectCommandError> {
        let forward = ActionDisposition::Forward;
        Self::write(client, envelope, variant, sequence, forward, effect).await
    }

    fn replay<E: Send>(
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<ActionApplied<E>, ReplayFault> {
        Self::replay_as(&["forward"], decode, replay)
    }
}
