//! The tables of a Project Export Archive.

/// Whether each Project Export Archive must carry a table.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArchiveCarry {
    /// The build refuses an archive without this table.
    Required,
    /// The archive carries this table, and the build does not refuse an archive without it.
    Permitted,
}

/// One table of a Project Export Archive.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProjectExportTable {
    pub name: &'static str,
    pub carry: ArchiveCarry,
}

const ARCHIVE_PATH_PREFIX: &str = "canonical/";
const ARCHIVE_PATH_SUFFIX: &str = ".json";

/// The archive path of the table `name`.
pub fn project_export_table_path(name: &str) -> String {
    format!("{ARCHIVE_PATH_PREFIX}{name}{ARCHIVE_PATH_SUFFIX}")
}

/// The part of `path` between the prefix and the suffix of a table path, or `None` when `path`
/// does not have both.
pub fn project_export_table_of_path(path: &str) -> Option<&str> {
    path.strip_prefix(ARCHIVE_PATH_PREFIX)?
        .strip_suffix(ARCHIVE_PATH_SUFFIX)
}

const fn required(name: &'static str) -> ProjectExportTable {
    ProjectExportTable {
        name,
        carry: ArchiveCarry::Required,
    }
}

const fn permitted(name: &'static str) -> ProjectExportTable {
    ProjectExportTable {
        name,
        carry: ArchiveCarry::Permitted,
    }
}

/// The tables of a Project Export Archive, in the order of the Pinned Export Source.
pub const PROJECT_EXPORT_TABLES: [ProjectExportTable; 81] = [
    required("acceptance_receipts"),
    required("undo_acceptance_receipts"),
    permitted("active_context_compactions"),
    required("agent_run_events"),
    required("agent_runs"),
    required("author_action_entries"),
    required("author_command_admission_outcome_unknown_observations"),
    required("author_command_admission_reconfirmations"),
    required("author_command_admission_settlements"),
    required("author_command_admissions"),
    required("authoritative_commits"),
    required("authoritative_heads"),
    required("authoritative_payloads"),
    required("authoritative_revision_envelopes"),
    required("authoritative_revisions"),
    required("authority_history_floors"),
    required("chapter_removal_decisions"),
    required("command_idempotency"),
    permitted("context_assembly_manifests"),
    permitted("context_reference_recoveries"),
    required("conversation_memory_settings"),
    required("domain_receipts"),
    required("editor_session_base_snapshots"),
    required("editor_sessions"),
    required("external_contract_compatibility_decisions"),
    required("human_readable_manuscript_export_operations"),
    required("human_readable_manuscript_exports"),
    required("manuscript_blocks"),
    required("manuscript_objects"),
    required("manuscript_revision_members"),
    permitted("model_attempts"),
    required("tool_calls"),
    required("source_snapshots"),
    required("source_gaps"),
    required("research_artifacts"),
    required("skill_package_snapshots"),
    required("skill_package_snapshot_files"),
    required("agent_run_skill_catalog_entries"),
    required("project_memory_heads"),
    required("memory_entry_versions"),
    required("memory_entry_reads"),
    required("memory_captures"),
    required("memory_observations"),
    required("memory_consolidation_passes"),
    required("intent_passes"),
    required("subrun_requests"),
    required("memory_work_schedules"),
    permitted("operation_requirements"),
    permitted("processing_destination_identities"),
    permitted("processing_destination_identity_evidence_revisions"),
    required("project_activity_event_payloads"),
    required("project_activity_events"),
    required("project_agents"),
    required("project_conversations"),
    required("project_destination_grants"),
    required("project_export_operations"),
    required("project_external_use_binding_revisions"),
    required("project_instruction_revisions"),
    required("project_policy_revisions"),
    permitted("project_snapshots"),
    required("projects"),
    required("proposal_generations"),
    required("proposal_generation_heads"),
    required("proposal_heads"),
    required("proposal_operations"),
    required("proposal_operation_reopenings"),
    required("proposal_replans"),
    required("proposal_withdrawals"),
    required("proposal_withdrawal_reopenings"),
    required("proposal_operation_resolutions"),
    required("proposal_rejection_receipts"),
    required("proposal_revisions"),
    required("proposal_stream_events"),
    required("proposal_validation_conditions"),
    required("proposals"),
    required("replay_floors"),
    required("replay_generations"),
    required("scope_counters"),
    required("validation_receipts"),
    required("acceptance_refusals"),
    required("volume_removal_decisions"),
];
