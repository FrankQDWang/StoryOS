//! The Update Memory Entry command of the memory page (ADR 0132). An applied change writes the
//! next version of the entry with the new title and text and the origin `author_request`, and
//! moves the Memory revision of the Project. Each earlier version stays. No diagnostic records a
//! title, a description, or a text of an entry (ADR 0047).

use crate::statement_cache::Client;
use serde_json::json;
use storyos_application::{
    MemoryEntryChanged, ProjectCommandEnvelope, RefusableCommandError, UpdateMemoryEntryError,
    UpdateMemoryEntryInput, UpdateMemoryEntrySettlement,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    MemoryVersionWrite, TransitionOutcome, UpdateMemoryEntry as CoreUpdateMemoryEntry,
    update_memory_entry,
};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectCommand, ReplayEffect,
    settle_project_command, unavailable,
};
use crate::memory_entries::{
    VersionSource, current_memory, last_entry_version, lock_memory_head, write_memory_version,
};

impl PostgresProjectReader {
    /// Settles one change of a Memory Entry by the author. As a delete, a change that waited on
    /// the lock of the Memory head while a consolidation pass settled settles again in a new
    /// transaction (ADR 0094).
    pub async fn update_memory_entry(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &UpdateMemoryEntryInput,
    ) -> Result<UpdateMemoryEntrySettlement, UpdateMemoryEntryError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for UpdateMemoryEntryInput {
    const SPEC: CommandSpec<UpdateMemoryEntryError> = CommandSpec {
        kind: CommandKind::UpdateMemoryEntry,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "memory_entry_changed",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = UpdateMemoryEntryError;
    type Profile = ActivityOnly;
    type Applied = MemoryEntryChanged;
    /// The Memory revision of the Project before the change, and the version to write.
    type Plan = (u64, MemoryVersionWrite);
    type Settlement = UpdateMemoryEntrySettlement;
    type Reads = ();

    async fn read(&self, _: &Client, _: &ProjectCommandEnvelope) -> Result<(), Self::Error> {
        Ok(())
    }

    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        (): (),
    ) -> Result<Classification<Self>, UpdateMemoryEntryError> {
        let scope = &envelope.project_scope;
        lock_memory_head(client, scope).await.map_err(unavailable)?;
        let last = last_entry_version(client, scope, &self.memory_entry_id)
            .await
            .map_err(unavailable)?;
        let (revision, next_entry_number, entries) =
            current_memory(client, scope).await.map_err(unavailable)?;
        let outcome = match update_memory_entry(&CoreUpdateMemoryEntry {
            last,
            entries,
            next_entry_number,
            expected_version: self.expected_version,
            title: self.title.clone(),
            text: self.text.clone(),
        }) {
            TransitionOutcome::Applied(version) => {
                let changed = MemoryEntryChanged {
                    memory_entry_id: self.memory_entry_id.clone(),
                    version: version.version,
                    memory_revision: revision + 1,
                };
                TransitionOutcome::Applied((changed, (revision, version)))
            }
            TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
            TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
            TransitionOutcome::Refused(refusal) => {
                return Err(RefusableCommandError::RefusedBeforeAdmission(refusal));
            }
        };
        Ok(Classification::project_command(outcome))
    }

    async fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        (revision, version): (u64, MemoryVersionWrite),
        applied: MemoryEntryChanged,
    ) -> Result<CommandWrite<'_, Self>, storyos_application::ProjectCommandError> {
        // The origin `author_request` makes the entry an entry of the author, so background work
        // only flags it (ADR 0094). The cause names the Domain Receipt of the command, and the
        // source references of the replaced version stay.
        let scope = &envelope.project_scope;
        let kept: String = client
            .query_one(
                "SELECT source_references::text FROM storyos.memory_entry_versions
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND memory_entry_id = $3::text::uuid AND version = $4::text::numeric",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &self.memory_entry_id,
                    &(version.version - 1).to_string(),
                ],
            )
            .await
            .map_err(unavailable)?
            .get(/*idx*/ 0);
        let source = VersionSource {
            origin: "author_request",
            cause: json!({ "kind": "author_edit", "receipt_id": envelope.ids.receipt_id }),
            source_references: serde_json::from_str(&kept).map_err(unavailable)?,
        };
        let written = (revision, &version, self.memory_entry_id.as_str());
        write_memory_version(client, scope, written, &source)
            .await
            .map_err(unavailable)?;
        Ok(CommandWrite {
            rows: None,
            profile: ActivityWrite {
                activity: json!({
                    "memory_entry_id": applied.memory_entry_id,
                    "version": applied.version.to_string(),
                    "memory_revision": applied.memory_revision.to_string(),
                }),
                effect: applied,
            },
            after_authority: None,
        })
    }

    fn decode(&self, replay: &CommandReplay) -> Result<MemoryEntryChanged, ReplayFault> {
        Ok(MemoryEntryChanged {
            memory_entry_id: replay.activity_uuid("memory_entry_id")?,
            version: replay.activity_u64("version")?,
            memory_revision: replay.activity_u64("memory_revision")?,
        })
    }
}

#[cfg(test)]
#[path = "update_memory_entry_tests.rs"]
pub(crate) mod tests;
