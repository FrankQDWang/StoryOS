//! The Update Memory Entry command of the memory page (ADR 0132). An applied change writes the
//! next version of the entry with the new title and text and moves the Memory revision of the
//! Project. The version has the origin `author_request`, and a character entry keeps its origin, so
//! each part of a character file keeps its class (ADR 0101). Each earlier version stays. No diagnostic records a
//! title, a description, or a text of an entry (ADR 0047).

use crate::statement_cache::Client;
use serde_json::json;
use storyos_application::{
    MemoryEntryChanged, ProjectCommandEnvelope, RefusableCommandError, UpdateMemoryEntryError,
    UpdateMemoryEntryInput, UpdateMemoryEntrySettlement,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    CurrentMemoryEntry, LastMemoryVersion, MemoryEntryEdit, MemoryEntryType, TransitionOutcome,
    UpdateMemoryEntry as CoreUpdateMemoryEntry, update_memory_entry,
};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectCommand, ReplayEffect,
    settle_project_command, unavailable,
};
use crate::memory_entries::{
    SourceReferences, VersionSource, current_memory, last_entry_version, lock_memory_head,
    write_memory_version,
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
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::UpdateMemoryEntry,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "memory_entry_changed",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        receipt_payload: "{}",
    };
    type Error = UpdateMemoryEntryError;
    type Profile = ActivityOnly;
    type Applied = MemoryEntryChanged;
    /// The Memory revision of the Project before the change, and the edit.
    type Plan = (u64, MemoryEntryEdit);
    type Settlement = UpdateMemoryEntrySettlement;
    /// The Memory revision, the next entry number, the current entries, and the last version of the
    /// entry.
    type Reads = (u64, u64, Vec<CurrentMemoryEntry>, Option<LastMemoryVersion>);

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, Self::Error> {
        let scope = &envelope.project_scope;
        let (locked, memory, last) = tokio::join!(
            biased;
            lock_memory_head(client, scope),
            current_memory(client, scope),
            last_entry_version(client, scope, &self.memory_entry_id),
        );
        locked.map_err(unavailable)?;
        let (revision, next_entry_number, entries) = memory.map_err(unavailable)?;
        Ok((
            revision,
            next_entry_number,
            entries,
            last.map_err(unavailable)?,
        ))
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        (revision, next_entry_number, entries, last): Self::Reads,
    ) -> Result<Classification<Self>, UpdateMemoryEntryError> {
        let outcome = match update_memory_entry(&CoreUpdateMemoryEntry {
            last,
            entries,
            next_entry_number,
            expected_version: self.expected_version,
            title: self.title.clone(),
            text: self.text.clone(),
        }) {
            TransitionOutcome::Applied(edit) => {
                let renamed = u64::from(edit.renamed.is_some());
                let changed = MemoryEntryChanged {
                    memory_entry_id: self.memory_entry_id.clone(),
                    version: edit.version.version,
                    memory_revision: revision + 1 + renamed,
                };
                TransitionOutcome::Applied((changed, (revision, edit)))
            }
            TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
            TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
            TransitionOutcome::Refused(refusal) => {
                return Err(RefusableCommandError::RefusedBeforeAdmission(refusal));
            }
        };
        Ok(Classification::project_command(outcome))
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        (revision, edit): (u64, MemoryEntryEdit),
        applied: MemoryEntryChanged,
    ) -> Result<CommandWrite<'_, Self>, storyos_application::ProjectCommandError> {
        let write = ActivityWrite {
            activity: json!({
                "memory_entry_id": applied.memory_entry_id,
                "version": applied.version.to_string(),
                "memory_revision": applied.memory_revision.to_string(),
            }),
            effect: applied,
        };
        let character = edit.version.entry_type == MemoryEntryType::Character;
        let mut written = CommandWrite::with_rows(write, move |_, client, envelope| {
            Box::pin(async move {
                // Each cause names the Domain Receipt. A new name alone does not make the text a
                // text of the author.
                let kind = match character && !edit.text_changed {
                    true => "author_rename",
                    false => "author_edit",
                };
                let source = |kind: &str| VersionSource {
                    origin: (!character).then_some("author_request"),
                    cause: json!({ "kind": kind, "receipt_id": envelope.ids.receipt_id }),
                    source_references: SourceReferences::KeepPrior,
                };
                let scope = &envelope.project_scope;
                // The two writes go in one group, in the order of their revisions.
                let (written, renamed) = tokio::join!(
                    biased;
                    async {
                        let version = (revision, &edit.version, "");
                        write_memory_version(client, scope, version, &source(kind)).await
                    },
                    async {
                        let Some(part) = &edit.renamed else {
                            return Ok(());
                        };
                        let version = (revision + 1, part, "");
                        write_memory_version(client, scope, version, &source("author_rename_part"))
                            .await
                    },
                );
                written.map_err(unavailable)?;
                renamed.map_err(unavailable)?;
                Ok(())
            })
        });
        // An edit of a character entry can need an intent pass (ADR 0101). The mark waits for its
        // reads, so it is the last row.
        if character {
            written.after_authority = Some(Box::new(|_, client, envelope| {
                Box::pin(async move {
                    crate::intent_pass::mark_due_when_needed(client, &envelope.project_scope)
                        .await
                        .map_err(unavailable)
                })
            }));
        }
        Ok(written)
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

#[cfg(test)]
#[path = "update_character_entry_tests.rs"]
mod character_tests;
