-- The Wake Notification on the channel `storyos_work` (ADR 0112 section 2). Each table from which
-- the Worker claims has one row trigger. Its condition is the claim predicate of the table without
-- the part "the lease expired", so that a write that makes a row claimable at once sends a Wake
-- Notification in its own transaction. A claim and an idle turn of the Worker send none.

SET LOCAL ROLE storyos_owner;

CREATE FUNCTION storyos.notify_storyos_work() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  PERFORM pg_notify('storyos_work', '');
  RETURN NULL;
END;
$$;

CREATE TRIGGER human_readable_manuscript_export_operations_storyos_work
    AFTER INSERT OR UPDATE ON storyos.human_readable_manuscript_export_operations
    FOR EACH ROW WHEN (NEW.settled_result IS NULL AND NEW.wakeup_pending)
    EXECUTE FUNCTION storyos.notify_storyos_work();

CREATE TRIGGER project_export_operations_storyos_work
    AFTER INSERT OR UPDATE ON storyos.project_export_operations
    FOR EACH ROW WHEN (NEW.settled_result IS NULL AND NEW.wakeup_pending)
    EXECUTE FUNCTION storyos.notify_storyos_work();

-- A queued Subrun is not claimed: the Worker of its parent takes it.
CREATE TRIGGER agent_runs_storyos_work
    AFTER INSERT OR UPDATE ON storyos.agent_runs
    FOR EACH ROW WHEN (
        (NEW.status = 'queued'
         AND NEW.run_kind IN ('author', 'memory_capture', 'memory_consolidation', 'intent_pass'))
        OR (NEW.status = 'cancelled' AND NEW.wakeup_pending AND NEW.lease_expires_at IS NULL))
    EXECUTE FUNCTION storyos.notify_storyos_work();

CREATE TRIGGER memory_work_schedules_storyos_work
    AFTER INSERT OR UPDATE ON storyos.memory_work_schedules
    FOR EACH ROW WHEN (NEW.due_at <= clock_timestamp())
    EXECUTE FUNCTION storyos.notify_storyos_work();

CREATE TRIGGER passage_index_work_storyos_work
    AFTER INSERT OR UPDATE ON storyos.passage_index_work
    FOR EACH ROW WHEN (
        NEW.mark_generation > NEW.completed_generation
        AND NEW.not_before <= clock_timestamp()
        AND NEW.lease_expires_at IS NULL)
    EXECUTE FUNCTION storyos.notify_storyos_work();
