-- The request guard of the measurement of #2070, from the guard of the live check of #2067. It refuses the 9th model
-- request of one Run, a model request above the cap (psql variable model_cap), a Run of the author above author_cap in
-- all, the 4th Run of the author of one Project (one Project is one repetition), each Subrun, each AgentRun of another
-- kind, and each Exa or embedding request. It changes no product row.
CREATE SCHEMA live_guard;
CREATE TABLE live_guard.cap (kind text PRIMARY KEY, cap integer NOT NULL, used integer NOT NULL DEFAULT 0);
INSERT INTO live_guard.cap (kind, cap) VALUES ('model', :model_cap), ('author', :author_cap), ('subrun', :subrun_cap),
  ('exa', 0), ('embedding', 0);
CREATE TABLE live_guard.log (at timestamptz NOT NULL DEFAULT clock_timestamp(), kind text NOT NULL, ref uuid, role text, position numeric);
CREATE FUNCTION live_guard.count_model() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
DECLARE c live_guard.cap;
BEGIN
  IF (SELECT count(*) FROM storyos.model_attempts WHERE run_id = NEW.run_id) >= 8 THEN
    RAISE EXCEPTION 'live_guard: model request cap of one Run reached';
  END IF;
  UPDATE live_guard.cap SET used = used + 1 WHERE kind = 'model' RETURNING * INTO c;
  IF c.used > c.cap THEN
    RAISE EXCEPTION 'live_guard: model request cap % reached', c.cap;
  END IF;
  INSERT INTO live_guard.log (kind, ref, role, position) VALUES ('model', NEW.model_attempt_id, NEW.attempt_role, NEW.decision_position);
  RETURN NEW;
END $$;
CREATE FUNCTION live_guard.count_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
DECLARE c live_guard.cap;
BEGIN
  IF NEW.run_kind = 'author' AND (SELECT count(*) FROM storyos.agent_runs
      WHERE project_id = NEW.project_id AND run_kind = 'author') >= 3 THEN
    RAISE EXCEPTION 'live_guard: Run cap of the author of one Project reached';
  END IF;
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
CREATE TRIGGER live_guard_model BEFORE INSERT ON storyos.model_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_model();
CREATE TRIGGER live_guard_run BEFORE INSERT ON storyos.agent_runs FOR EACH ROW EXECUTE FUNCTION live_guard.count_run();
CREATE TRIGGER live_guard_exa_insert BEFORE INSERT ON storyos.tool_calls FOR EACH ROW EXECUTE FUNCTION live_guard.count_exa();
CREATE TRIGGER live_guard_exa_update BEFORE UPDATE OF destination_attempt_id ON storyos.tool_calls FOR EACH ROW EXECUTE FUNCTION live_guard.count_exa();
CREATE TRIGGER live_guard_embedding BEFORE INSERT ON storyos.embedding_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_embedding();
