-- The command updateMemoryEntry changes the title and the text of one Memory Entry (ADR 0132). Its
-- applied Receipt has one Activity memory_entry_changed and no manuscript authority, as the Receipt of
-- deleteMemoryEntry. This migration adds the kind to each closed list. It reads each present
-- definition and changes only the text of the new kind, so it keeps each change of an earlier
-- migration. A change that does not find its text stops the migration.

SET LOCAL ROLE storyos_owner;

DO $migration$
DECLARE
  definition text;
  changed text;
  found integer;
  next_branch constant text := $branch$  ELSIF scoped_command_kind = 'createAgentRun' THEN$branch$;
  update_branch constant text := $branch$  ELSIF scoped_command_kind = 'updateMemoryEntry' THEN
    SELECT payload.event_kind
      INTO payload_event_kind
      FROM storyos.project_activity_event_payloads AS payload
     WHERE payload.owner_user_id = scoped_owner_user_id
       AND payload.project_id = scoped_project_id
       AND payload.receipt_id = scoped_receipt_id;
    IF scoped_result_kind = 'authoritative_applied' THEN
      IF (activity_count, action_count, commit_count, revision_envelope_count,
          payload_count)
           <> (0, 0, 0, 0, 1)
         OR payload_event_kind IS DISTINCT FROM 'memory_entry_changed' THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'updateMemoryEntry applied requires one Memory Activity and zero manuscript authority';
      END IF;
    ELSIF (activity_count, action_count, commit_count, revision_envelope_count,
           payload_count)
            <> (0, 0, 0, 0, 0) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'updateMemoryEntry with zero Memory effect cannot have an authority or Activity relation';
    END IF;

$branch$;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.command_kind'::regtype AND conname = 'command_kind_check';
  found := cardinality(string_to_array(definition, $$'updateChapter'::text$$)) - 1;
  IF found <> 1 THEN
    RAISE EXCEPTION 'migration 0013 found % of 1 occurrences', found;
  END IF;
  changed := replace(definition, $$'updateChapter'::text$$,
      $$'updateChapter'::text, 'updateMemoryEntry'::text$$);
  ALTER DOMAIN storyos.command_kind DROP CONSTRAINT command_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.command_kind ADD CONSTRAINT command_kind_check ' || changed;

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.event_kind'::regtype AND conname = 'event_kind_check';
  found := cardinality(string_to_array(definition, $$'memory_entry_deleted'::text$$)) - 1;
  IF found <> 1 THEN
    RAISE EXCEPTION 'migration 0013 found % of 1 occurrences', found;
  END IF;
  changed := replace(definition, $$'memory_entry_deleted'::text$$,
      $$'memory_entry_changed'::text, 'memory_entry_deleted'::text$$);
  ALTER DOMAIN storyos.event_kind DROP CONSTRAINT event_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.event_kind ADD CONSTRAINT event_kind_check ' || changed;

  -- The admission has the shape of the admission of deleteMemoryEntry.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.author_command_admissions'::regclass
     AND conname = 'author_command_admissions_command_shape';
  found := cardinality(string_to_array(definition, $$'deleteMemoryEntry'::text$$)) - 1;
  IF found <> 1 THEN
    RAISE EXCEPTION 'migration 0013 found % of 1 occurrences', found;
  END IF;
  changed := replace(definition, $$'deleteMemoryEntry'::text$$,
      $$'deleteMemoryEntry'::text, 'updateMemoryEntry'::text$$);
  ALTER TABLE storyos.author_command_admissions
      DROP CONSTRAINT author_command_admissions_command_shape;
  EXECUTE 'ALTER TABLE storyos.author_command_admissions '
      'ADD CONSTRAINT author_command_admissions_command_shape ' || changed;

  -- The Receipt has no heads, as the Receipt of deleteMemoryEntry.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_common_shape';
  found := cardinality(string_to_array(definition, $$'deleteMemoryEntry'::text$$)) - 1;
  IF found <> 2 THEN
    RAISE EXCEPTION 'migration 0013 found % of 2 occurrences', found;
  END IF;
  changed := replace(definition, $$'deleteMemoryEntry'::text$$,
      $$'deleteMemoryEntry'::text, 'updateMemoryEntry'::text$$);
  ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_common_shape;
  EXECUTE 'ALTER TABLE storyos.domain_receipts ADD CONSTRAINT domain_receipts_common_shape '
      || changed;

  -- The results of the Receipt.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape;
  EXECUTE 'ALTER TABLE storyos.domain_receipts ADD CONSTRAINT domain_receipts_result_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'updateMemoryEntry'::text
        AND cardinality(authoritative_revision_ids) = 0
        AND cardinality(authoritative_commit_ids) = 0
        AND ((result_kind = 'authoritative_applied'::text AND result_payload = '{}'::jsonb)
          OR (result_kind = 'no_effect'::text
            AND result_payload = '{"reason": "unchanged"}'::jsonb)
          OR (result_kind = 'conflicted'::text
            AND result_payload IN ('{"reason": "entry_changed"}'::jsonb,
                                   '{"reason": "entry_deleted"}'::jsonb)))
      ) IS TRUE))$$;

  -- The Activity of an applied change.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.project_activity_event_payloads'::regclass
     AND conname = 'project_activity_event_payloads_shape';
  ALTER TABLE storyos.project_activity_event_payloads
      DROP CONSTRAINT project_activity_event_payloads_shape;
  EXECUTE 'ALTER TABLE storyos.project_activity_event_payloads '
      'ADD CONSTRAINT project_activity_event_payloads_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        event_kind = 'memory_entry_changed'::text
        AND receipt_result_kind = 'authoritative_applied'::text
        AND payload ->> 'kind' = 'memory_entry_changed'
        AND jsonb_typeof(payload -> 'memory_entry_id') = 'string'
        AND jsonb_typeof(payload -> 'version') = 'string'
        AND jsonb_typeof(payload -> 'memory_revision') = 'string'
        AND payload - ARRAY['kind', 'memory_entry_id', 'version', 'memory_revision'] = '{}'::jsonb
      ) IS TRUE))$$;

  -- The relation of the Receipt: one Memory Activity and no manuscript authority.
  definition := pg_get_functiondef('storyos.require_author_edit_receipt_relation()'::regprocedure);
  IF cardinality(string_to_array(definition, next_branch)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0013 did not find one branch of createAgentRun';
  END IF;
  EXECUTE replace(definition, next_branch, update_branch || next_branch);
END
$migration$;
