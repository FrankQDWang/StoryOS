-- The permanent delete of one Project (ADR 0120). One transaction removes each row of the Project, child rows
-- first, and the rows of its creation. The runtime role can only call the function, and the function deletes only
-- the Project of the Project Scope settings of the transaction.

SET LOCAL ROLE storyos_owner;

-- An Undo Acceptance Receipt stays immutable. Only the delete of its Project can remove it.
CREATE OR REPLACE FUNCTION storyos.keep_undo_acceptance_receipt_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('storyos.deleting_project', true) = OLD.project_id::text THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Undo Acceptance Receipts are immutable' USING ERRCODE = '23514';
END;
$$;

CREATE FUNCTION storyos.delete_project() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'storyos'
    AS $$
DECLARE
  owner uuid := NULLIF(current_setting('storyos.owner_user_id', true), '')::uuid;
  project uuid := NULLIF(current_setting('storyos.project_id', true), '')::uuid;
BEGIN
  IF owner IS NULL OR project IS NULL
     OR owner IS DISTINCT FROM NULLIF(current_setting('storyos.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'A Project delete needs an exact Project Scope' USING ERRCODE = '42501';
  END IF;
  -- The Project row first and then the work rows that the Worker claims, so that each delete locks in one order.
  PERFORM 1 FROM storyos.projects WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM 1 FROM storyos.agent_runs WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM 1 FROM storyos.passage_index_work WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM 1 FROM storyos.memory_work_schedules WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM 1 FROM storyos.human_readable_manuscript_export_operations WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM 1 FROM storyos.project_export_operations WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM 1 FROM storyos.pinned_export_sources WHERE owner_user_id = owner AND project_id = project FOR UPDATE;
  PERFORM set_config('storyos.deleting_project', project::text, true);
  DELETE FROM storyos.acceptance_refusals WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.active_context_compactions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.agent_run_events WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.agent_run_skill_catalog_entries WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.author_command_admission_outcome_unknown_observations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.author_command_admission_reconfirmations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.author_command_admission_settlements WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.authoritative_heads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.authority_history_floors WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.chapter_removal_decisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.context_reference_recoveries WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.editor_session_base_snapshots WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.embedding_attempts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.human_readable_manuscript_export_operations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.human_readable_manuscript_exports WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.intent_passes WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.manuscript_revision_members WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.memory_consolidation_passes WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.memory_entry_reads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.memory_observations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.memory_work_schedules WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.passage_index_work WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.passage_vectors WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.pinned_export_sources WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_activity_event_payloads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_activity_events WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_export_entries WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_export_operations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_memory_heads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_policy_revisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_generation_heads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_heads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_operation_reopenings WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_replans WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_stream_events WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_validation_conditions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_withdrawal_reopenings WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.replay_floors WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.research_artifacts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.scope_counters WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.skill_package_snapshot_files WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.source_gaps WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.source_snapshots WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.subrun_requests WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.undo_acceptance_receipts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.validation_receipts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.volume_removal_decisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.acceptance_receipts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.context_assembly_manifests WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.external_contract_compatibility_decisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.memory_captures WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.memory_entry_versions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_export_manifests WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_snapshots WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_generations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_operation_resolutions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_withdrawals WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.skill_package_snapshots WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.tool_calls WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.author_action_entries WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.model_attempts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.operation_requirements WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_rejection_receipts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_revisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.replay_generations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.authoritative_commits WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposal_operations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.authoritative_revision_envelopes WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.proposals WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.agent_runs WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.authoritative_revisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.manuscript_blocks WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.authoritative_payloads WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.conversation_memory_settings WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_external_use_binding_revisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_instruction_revisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.processing_destination_identity_evidence_revisions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_conversations WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_destination_grants WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.domain_receipts WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.processing_destination_identities WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_agents WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.author_command_admissions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.editor_sessions WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_command_challenges WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.command_idempotency WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_command_challenge_rate_windows WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.project_command_challenge_rate_guards WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.manuscript_objects WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.projects WHERE owner_user_id = owner AND project_id = project;
  DELETE FROM storyos.create_project_challenges WHERE user_id = owner AND prospective_project_id = project;
  DELETE FROM storyos.create_project_idempotency WHERE user_id = owner AND prospective_project_id = project;
  PERFORM set_config('storyos.deleting_project', '', true);
END;
$$;

REVOKE ALL ON FUNCTION storyos.delete_project() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION storyos.delete_project() TO storyos_runtime;
