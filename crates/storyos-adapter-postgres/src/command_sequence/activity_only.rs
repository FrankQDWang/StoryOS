//! The `ActivityOnly` settlement profile: one Project Activity record and no Authoritative
//! Commit, Author Action, Snapshot, or Manuscript Tree Revision change (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{ActivityApplied, ProjectCommandEnvelope, ProjectCommandError};
use uuid::Uuid;

use super::records::insert_applied_activity;
use super::{CommitCounters, PersistFacts, PersistInput, SettlementProfile, SingleRecordSet};
use crate::command_replay::{CommandReplay, ReplayFault};

/// The applied writes that one `ActivityOnly` command returns.
pub(crate) struct ActivityWrite<E> {
    pub(crate) effect: E,
    /// The command fields of the Activity payload. The profile adds `kind`.
    pub(crate) activity: serde_json::Value,
}

/// The Project Activity position and event identity that one Activity record uses.
pub(crate) struct ActivitySequences {
    pub(crate) project_activity_position: u64,
    pub(crate) project_activity_event_id: String,
}

pub(crate) struct ActivityOnly;

/// The Activity kind of the command.
pub(crate) struct ActivityKind(&'static str);

impl PersistInput for ActivityKind {
    fn from_facts(facts: &PersistFacts<'_>) -> Self {
        Self(facts.activity_kind)
    }
}

impl SingleRecordSet for ActivityOnly {
    fn allocate(counters: &mut CommitCounters) -> ActivitySequences {
        ActivitySequences {
            project_activity_position: counters.next_activity(),
            project_activity_event_id: Uuid::now_v7().to_string(),
        }
    }
}

impl SettlementProfile for ActivityOnly {
    type Sequences = ActivitySequences;
    type Write<E: Send> = ActivityWrite<E>;
    type Applied<E: Send> = ActivityApplied<E>;
    type Input = ActivityKind;

    fn commit_ids(_sequences: &ActivitySequences) -> Vec<String> {
        Vec::new()
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        ActivityKind(activity_kind): ActivityKind,
        sequences: ActivitySequences,
        write: ActivityWrite<E>,
    ) -> Result<ActivityApplied<E>, ProjectCommandError> {
        insert_applied_activity(
            client,
            envelope,
            activity_kind,
            sequences.project_activity_position,
            &sequences.project_activity_event_id,
            write.activity,
            &[],
        )
        .await?;
        Ok(ActivityApplied {
            effect: write.effect,
            project_activity_position: sequences.project_activity_position,
            project_activity_event_id: sequences.project_activity_event_id,
        })
    }

    fn replay<E: Send>(
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<ActivityApplied<E>, ReplayFault> {
        Ok(ActivityApplied {
            effect: decode()?,
            project_activity_position: replay.project_activity_position,
            project_activity_event_id: replay.project_activity_event_id.clone(),
        })
    }
}
