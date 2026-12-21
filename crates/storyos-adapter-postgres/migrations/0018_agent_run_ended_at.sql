-- The end time of an AgentRun (issue 2497). Each write that gives a Run a terminal status stores the
-- time of that settlement, and a write that gives it a status that is not terminal removes it, so
-- a Run that a Steering Input opens again has no end time until it ends again. The terminal
-- statuses are those of `AgentRunStatus::terminal` in storyos-core. A row of before this migration
-- has no value, and the Run read gives no end time for it.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.agent_runs ADD COLUMN ended_at timestamp with time zone;

CREATE FUNCTION storyos.record_agent_run_end() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.status NOT IN ('completed', 'refused', 'cancelled') THEN
    NEW.ended_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status NOT IN ('completed', 'refused', 'cancelled') THEN
    NEW.ended_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER agent_runs_record_end BEFORE INSERT OR UPDATE OF status ON storyos.agent_runs
  FOR EACH ROW EXECUTE FUNCTION storyos.record_agent_run_end();
