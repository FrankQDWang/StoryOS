-- The Wake Notification on the channel `storyos_run` (ADR 0112 section 2). Each table that the Run
-- read or the Subrun read uses, and that a transaction can change while a Run works, has one row
-- trigger for insert, update, and delete. A statement that changes no row sends none. These tables
-- of the two reads have no trigger, because no write changes an answer while a Run works:
-- - model_registration_revisions, conversation_memory_settings, authoritative_revisions,
--   authoritative_payloads, manuscript_revision_members, and operation_requirements: insert only,
--   and the read takes only rows that a row with a trigger names, which commit before or with it.
-- - storage_activation_proofs: the runtime role cannot write it.

SET LOCAL ROLE storyos_owner;

CREATE FUNCTION storyos.notify_storyos_run() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  PERFORM pg_notify('storyos_run', '');
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  watched text;
BEGIN
  FOREACH watched IN ARRAY ARRAY[
    'agent_runs', 'model_attempts', 'tool_calls', 'subrun_requests',
    'context_assembly_manifests', 'active_context_compactions', 'context_reference_recoveries',
    'research_artifacts', 'memory_entry_versions', 'project_activity_event_payloads',
    'proposals', 'proposal_heads', 'proposal_revisions', 'proposal_operations',
    'proposal_generations', 'proposal_stream_events',
    'manuscript_objects', 'authoritative_heads', 'chapter_removal_decisions']
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON storyos.%I
         FOR EACH ROW EXECUTE FUNCTION storyos.notify_storyos_run()',
      watched || '_storyos_run', watched);
  END LOOP;
END;
$$;
