-- The command restoreManuscriptObject takes the removal of a Chapter, with that of its Volume, or of a Volume away
-- (issue 2647). Its applied Receipt has one structure Commit and one Activity manuscript_object_restored, as the
-- Receipt of deleteChapter. The Activity names the Receipts of the removals, so that its Author Undo gives them back.
-- This migration adds the kind to each closed list. It reads each present definition, so it keeps each change of an
-- earlier migration, and it changes no row. A change that does not find its text stops the migration.

SET LOCAL ROLE storyos_owner;

DO $migration$
DECLARE
  definition text;
  next_branch constant text := $branch$  ELSIF scoped_command_kind = 'createAgentRun' THEN$branch$;
  restore_branch constant text := $branch$  ELSIF scoped_command_kind = 'restoreManuscriptObject' THEN
    SELECT payload.event_kind
      INTO payload_event_kind
      FROM storyos.project_activity_event_payloads AS payload
     WHERE payload.owner_user_id = scoped_owner_user_id
       AND payload.project_id = scoped_project_id
       AND payload.receipt_id = scoped_receipt_id;
    IF scoped_result_kind = 'authoritative_applied' THEN
      IF (activity_count, action_count, commit_count, revision_envelope_count,
          payload_count)
            <> (0, 1, 1, 0, 1)
         OR payload_event_kind IS DISTINCT FROM 'manuscript_object_restored' THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'restoreManuscriptObject applied requires one restore Activity and one structure Commit';
      END IF;
    ELSIF (activity_count, action_count, commit_count, revision_envelope_count,
           payload_count)
            <> (0, 0, 0, 0, 0) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'restoreManuscriptObject with zero tree effect cannot have an authority or Activity relation';
    END IF;

$branch$;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.command_kind'::regtype AND conname = 'command_kind_check';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0027 did not find the command kind deleteVolume one time';
  END IF;
  ALTER DOMAIN storyos.command_kind DROP CONSTRAINT command_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.command_kind ADD CONSTRAINT command_kind_check '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'restoreManuscriptObject'::text$$);

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.event_kind'::regtype AND conname = 'event_kind_check';
  IF cardinality(string_to_array(definition, $$'volume_deleted'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0027 did not find the event kind volume_deleted one time';
  END IF;
  ALTER DOMAIN storyos.event_kind DROP CONSTRAINT event_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.event_kind ADD CONSTRAINT event_kind_check '
      || replace(definition, $$'volume_deleted'::text$$,
                 $$'volume_deleted'::text, 'manuscript_object_restored'::text$$);

  -- The admission has the shape of the admission of deleteVolume.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.author_command_admissions'::regclass
     AND conname = 'author_command_admissions_command_shape';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0027 did not find the admission of deleteVolume one time';
  END IF;
  EXECUTE 'ALTER TABLE storyos.author_command_admissions '
      'DROP CONSTRAINT author_command_admissions_command_shape, '
      'ADD CONSTRAINT author_command_admissions_command_shape '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'restoreManuscriptObject'::text$$);

  -- The Receipt has no heads, as the Receipt of deleteVolume.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_common_shape';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 2 THEN
    RAISE EXCEPTION 'migration 0027 did not find the Receipt of deleteVolume two times';
  END IF;
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_common_shape, '
      'ADD CONSTRAINT domain_receipts_common_shape '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'restoreManuscriptObject'::text$$);

  -- The results of the Receipt.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape, '
      'ADD CONSTRAINT domain_receipts_result_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'restoreManuscriptObject'::text
        AND cardinality(authoritative_revision_ids) = 0
        AND ((result_kind = 'authoritative_applied'::text AND result_payload = '{}'::jsonb
            AND cardinality(authoritative_commit_ids) = 1)
          OR (cardinality(authoritative_commit_ids) = 0
            AND ((result_kind = 'no_effect'::text
                AND result_payload = '{"reason": "not_removed"}'::jsonb)
              OR (result_kind = 'conflicted'::text
                AND result_payload = '{"reason": "stale_tree_revision"}'::jsonb)
              OR (result_kind = 'refused'::text
                AND result_payload = '{"reason": "invalid_object_join"}'::jsonb))))
      ) IS TRUE))$$;

  -- The Activity of an applied restore.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.project_activity_event_payloads'::regclass
     AND conname = 'project_activity_event_payloads_shape';
  EXECUTE 'ALTER TABLE storyos.project_activity_event_payloads '
      'DROP CONSTRAINT project_activity_event_payloads_shape, '
      'ADD CONSTRAINT project_activity_event_payloads_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        jsonb_typeof(payload) = 'object'::text
        AND event_kind = 'manuscript_object_restored'::text
        AND receipt_result_kind = 'authoritative_applied'::text
        AND (payload ->> 'kind'::text) = 'manuscript_object_restored'::text
        AND jsonb_typeof(payload -> 'volume_id'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'tree_revision'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'current_chapter_id'::text) = ANY (ARRAY['string'::text, 'null'::text])
        AND jsonb_typeof(payload -> 'chapter_id'::text) = ANY (ARRAY['string'::text, 'null'::text])
        AND jsonb_typeof(payload -> 'chapter_removal_receipt_id'::text)
            = jsonb_typeof(payload -> 'chapter_id'::text)
        AND jsonb_typeof(payload -> 'volume_removal_receipt_id'::text) = ANY (ARRAY['string'::text, 'null'::text])
        AND 'string'::text IN (jsonb_typeof(payload -> 'chapter_id'::text),
                               jsonb_typeof(payload -> 'volume_removal_receipt_id'::text))
        AND payload - '{kind,volume_id,tree_revision,current_chapter_id,chapter_id,chapter_removal_receipt_id,volume_removal_receipt_id}'::text[]
            = '{}'::jsonb
      ) IS TRUE))$$;

  -- The relation of the Receipt: one Commit, one Author Action, and one Activity, as deleteChapter.
  definition := pg_get_functiondef('storyos.require_author_edit_receipt_relation()'::regprocedure);
  IF cardinality(string_to_array(definition, next_branch)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0027 did not find one branch of createAgentRun';
  END IF;
  EXECUTE replace(definition, next_branch, restore_branch || next_branch);
END
$migration$;
