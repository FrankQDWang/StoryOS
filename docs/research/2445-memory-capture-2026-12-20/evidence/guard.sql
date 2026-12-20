-- Disposable guard for #2445, adapted from the guard of #2444.
-- One setup Run of the author and one Chapter capture per new database.
CREATE SCHEMA live_guard;
CREATE TABLE live_guard.cap (kind text PRIMARY KEY, cap integer NOT NULL, used integer NOT NULL DEFAULT 0);
INSERT INTO live_guard.cap (kind, cap) VALUES ('model', 11), ('author', 1), ('memory_capture', 1), ('subrun', 0),
  ('exa', 0), ('embedding', 0);
CREATE TABLE live_guard.log (at timestamptz NOT NULL DEFAULT clock_timestamp(), kind text NOT NULL, ref uuid, role text,
  position numeric, run uuid);
CREATE FUNCTION live_guard.count_model() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
DECLARE c live_guard.cap;
        ceiling integer;
BEGIN
  SELECT CASE run_kind WHEN 'author' THEN 2 WHEN 'memory_capture' THEN 9 END
    INTO ceiling FROM storyos.agent_runs WHERE run_id = NEW.run_id;
  IF ceiling IS NULL OR (SELECT count(*) FROM storyos.model_attempts WHERE run_id = NEW.run_id) >= ceiling THEN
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
BEGIN
  IF NEW.destination_attempt_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.destination_attempt_id IS NULL) THEN
    RAISE EXCEPTION 'live_guard: Exa exchange cap 0 reached';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION live_guard.count_embedding() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'live_guard: embedding request cap 0 reached';
END $$;
-- Only the scheduled Chapter capture can become due.
CREATE FUNCTION live_guard.no_memory_work() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
BEGIN
  IF NEW.work_kind <> 'chapter_capture' THEN NEW.due_at := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER live_guard_model BEFORE INSERT ON storyos.model_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_model();
CREATE TRIGGER live_guard_run BEFORE INSERT ON storyos.agent_runs FOR EACH ROW EXECUTE FUNCTION live_guard.count_run();
CREATE TRIGGER live_guard_exa_insert BEFORE INSERT ON storyos.tool_calls FOR EACH ROW EXECUTE FUNCTION live_guard.count_exa();
CREATE TRIGGER live_guard_exa_update BEFORE UPDATE OF destination_attempt_id ON storyos.tool_calls FOR EACH ROW EXECUTE FUNCTION live_guard.count_exa();
CREATE TRIGGER live_guard_embedding BEFORE INSERT ON storyos.embedding_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_embedding();
CREATE TRIGGER live_guard_memory_work BEFORE INSERT OR UPDATE ON storyos.memory_work_schedules FOR EACH ROW EXECUTE FUNCTION live_guard.no_memory_work();
