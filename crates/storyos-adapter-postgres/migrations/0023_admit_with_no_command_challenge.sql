-- A save is one transaction with no Command Challenge (issue 2667, ADR 0163). So an Admission can have no
-- Challenge, and the row of an idempotency key can be closed: its command never applies. This migration
-- changes the constraints for each command kind, because a later change admits each command in this way. It
-- reads the present definition of the shape of an Admission, so it keeps each change of an earlier migration.
-- It also drops the trigger that required the Challenge of a createProject Admission.

SET LOCAL ROLE storyos_owner;

DO $migration$
DECLARE
  definition text;
  changed text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.author_command_admissions'::regclass
     AND conname = 'author_command_admissions_command_shape';
  changed := replace(definition,
      ' AND (challenge_consumed_at IS NOT NULL) AND (challenge_expires_at IS NOT NULL)', '');
  IF changed ~ 'challenge_[a-z_]+ IS NOT NULL' THEN
    RAISE EXCEPTION 'the Admission shape still requires a Command Challenge';
  END IF;
  ALTER TABLE storyos.author_command_admissions
      DROP CONSTRAINT author_command_admissions_command_shape;
  EXECUTE 'ALTER TABLE storyos.author_command_admissions '
      'ADD CONSTRAINT author_command_admissions_command_shape ' || changed;
END
$migration$;

DROP TRIGGER author_command_admissions_create_project_challenge ON storyos.author_command_admissions;
DROP FUNCTION storyos.require_create_project_challenge_admission();

ALTER TABLE storyos.command_idempotency
    DROP CONSTRAINT command_idempotency_outcome_kind_check,
    ADD CONSTRAINT command_idempotency_outcome_kind_check
      CHECK (outcome_kind = ANY (ARRAY['pending'::text, 'in_progress'::text, 'settled'::text, 'closed'::text]));

-- Closes each save key of the earlier form whose save did not apply and must not apply later: an open Admission,
-- an Admission that was set to a new confirmation of the author, and an expired Challenge with no use. The owner
-- role reads no row of a table that forces Row Level Security, so the two tables stop the force for the UPDATE.
ALTER TABLE storyos.command_idempotency NO FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.project_command_challenges NO FORCE ROW LEVEL SECURITY;

UPDATE storyos.command_idempotency AS key
   SET outcome_kind = 'closed', result_reference = NULL
 WHERE key.command_kind = 'applyAuthorEdit'
   AND (key.outcome_kind = 'in_progress'
        OR (key.outcome_kind = 'settled' AND key.result_reference = 'requires_reconfirmation')
        OR (key.outcome_kind = 'pending' AND EXISTS (
              SELECT 1 FROM storyos.project_command_challenges AS challenge
               WHERE (challenge.owner_user_id, challenge.project_id, challenge.command_kind,
                      challenge.idempotency_key) =
                     (key.owner_user_id, key.project_id, key.command_kind, key.idempotency_key)
                 AND challenge.consumed_at IS NULL
                 AND challenge.expires_at <= clock_timestamp())));

ALTER TABLE storyos.project_command_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.command_idempotency FORCE ROW LEVEL SECURITY;
