-- The request guard of the live run of #2762, from the guard of #2752. It refuses the 21st
-- model request of one Run, a model request above the cap (psql variable model_cap), a Run of the author above
-- author_cap, a Subrun above subrun_cap, each AgentRun of another kind, an Exa exchange above exa_cap, and each
-- embedding request. It keeps
-- each due time of background Memory work empty, so that no capture or pass starts. It changes no other product row.
CREATE SCHEMA live_guard;
CREATE TABLE live_guard.cap (kind text PRIMARY KEY, cap integer NOT NULL, used integer NOT NULL DEFAULT 0);
INSERT INTO live_guard.cap (kind, cap) VALUES ('model', :model_cap), ('author', :author_cap), ('subrun', :subrun_cap),
  ('exa', :exa_cap), ('embedding', 0);
CREATE TABLE live_guard.log (at timestamptz NOT NULL DEFAULT clock_timestamp(), kind text NOT NULL, ref uuid, role text,
  position numeric, run uuid);
CREATE FUNCTION live_guard.count_model() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
DECLARE c live_guard.cap;
BEGIN
  IF (SELECT count(*) FROM storyos.model_attempts WHERE run_id = NEW.run_id) >= 20 THEN
    RAISE EXCEPTION 'live_guard: model request cap of one Run reached';
  END IF;
  UPDATE live_guard.cap SET used = used + 1 WHERE kind = 'model' RETURNING * INTO c;
  IF c.used > c.cap THEN
    RAISE EXCEPTION 'live_guard: model request cap % reached', c.cap;
  END IF;
  INSERT INTO live_guard.log (kind, ref, role, position, run) VALUES ('model', NEW.model_attempt_id, NEW.attempt_role,
    NEW.decision_position, NEW.run_id);
  RETURN NEW;
END $$;
CREATE FUNCTION live_guard.count_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
DECLARE c live_guard.cap;
BEGIN
  UPDATE live_guard.cap SET used = used + 1 WHERE kind = NEW.run_kind RETURNING * INTO c;
  IF c.kind IS NULL OR c.used > c.cap THEN
    RAISE EXCEPTION 'live_guard: AgentRun cap of the kind % reached', NEW.run_kind;
  END IF;
  INSERT INTO live_guard.log (kind, ref, role) VALUES ('run', NEW.run_id, NEW.run_kind);
  RETURN NEW;
END $$;
CREATE FUNCTION live_guard.count_exa() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
DECLARE c live_guard.cap;
BEGIN
  IF NEW.destination_attempt_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.destination_attempt_id IS NULL) THEN
    UPDATE live_guard.cap SET used = used + 1 WHERE kind = 'exa' RETURNING * INTO c;
    IF c.used > c.cap THEN
      RAISE EXCEPTION 'live_guard: Exa exchange cap % reached', c.cap;
    END IF;
    INSERT INTO live_guard.log (kind, ref, role, position, run) VALUES ('exa', NEW.tool_call_id, NEW.function_name,
      NEW.decision_position, NEW.run_id);
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION live_guard.count_embedding() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'live_guard: embedding request cap 0 reached';
END $$;
-- Background Memory work: no due time, so the Worker claims no capture and no pass.
CREATE FUNCTION live_guard.no_memory_work() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
BEGIN
  NEW.due_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER live_guard_model BEFORE INSERT ON storyos.model_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_model();
-- The end of each model request, for the time of one request.
CREATE FUNCTION live_guard.end_model() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
BEGIN
  INSERT INTO live_guard.log (kind, ref, role, position, run) VALUES ('model_end', NEW.model_attempt_id, NEW.attempt_role,
    NEW.decision_position, NEW.run_id);
  RETURN NEW;
END $$;
CREATE TRIGGER live_guard_model_end AFTER UPDATE OF dispatch_state ON storyos.model_attempts FOR EACH ROW
  WHEN (OLD.dispatch_state <> 'settled' AND NEW.dispatch_state = 'settled') EXECUTE FUNCTION live_guard.end_model();
CREATE TRIGGER live_guard_run BEFORE INSERT ON storyos.agent_runs FOR EACH ROW EXECUTE FUNCTION live_guard.count_run();
CREATE TRIGGER live_guard_exa_insert BEFORE INSERT ON storyos.tool_calls FOR EACH ROW EXECUTE FUNCTION live_guard.count_exa();
CREATE TRIGGER live_guard_exa_update BEFORE UPDATE OF destination_attempt_id ON storyos.tool_calls FOR EACH ROW EXECUTE FUNCTION live_guard.count_exa();
CREATE TRIGGER live_guard_embedding BEFORE INSERT ON storyos.embedding_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_embedding();
CREATE TRIGGER live_guard_memory_work BEFORE INSERT OR UPDATE ON storyos.memory_work_schedules FOR EACH ROW EXECUTE FUNCTION live_guard.no_memory_work();
