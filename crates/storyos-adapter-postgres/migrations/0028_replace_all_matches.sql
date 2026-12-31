-- The command replaceAllMatches puts one text in the place of each match in the manuscript (issue 2653). It is one
-- Author Action with one Receipt, and each Chapter that it changes has its own Revision and its own Commit. So a Receipt
-- can have more than one Commit and Revision, at most one for each Chapter. The relation of the Receipt keeps the one
-- Commit of each other command. The Author Undo of a replacement has the same shape.
-- This migration adds the kind to each closed list. It reads each present definition, so it keeps each change of an
-- earlier migration, and it changes no row. A change that does not find its text stops the migration.

SET LOCAL ROLE storyos_owner;

-- With NULLS NOT DISTINCT, a Receipt still has at most one Commit that names no Manuscript Object.
ALTER TABLE storyos.authoritative_commits
    DROP CONSTRAINT authoritative_commits_owner_user_id_project_id_receipt_id_key,
    DROP CONSTRAINT authoritative_commits_owner_user_id_project_id_author_comma_key,
    ADD CONSTRAINT authoritative_commits_one_for_each_object_of_a_receipt
        UNIQUE NULLS NOT DISTINCT (owner_user_id, project_id, receipt_id, manuscript_object_id);

ALTER TABLE storyos.authoritative_revision_envelopes
    DROP CONSTRAINT authoritative_revision_envelo_owner_user_id_project_id_rece_key,
    DROP CONSTRAINT authoritative_revision_envelo_owner_user_id_project_id_crea_key,
    ADD CONSTRAINT authoritative_revision_envelopes_one_for_each_object
        UNIQUE (owner_user_id, project_id, receipt_id, manuscript_object_id);

-- The unique key of a Receipt refused a second Commit at each time. Now the Receipt names its Commits, and its shape
-- permits more than one only for a replacement and its Undo, so a Commit that comes after its Receipt is refused too.
CREATE FUNCTION storyos.require_commit_of_receipt() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM storyos.domain_receipts AS receipt
     WHERE receipt.owner_user_id = NEW.owner_user_id
       AND receipt.project_id = NEW.project_id
       AND receipt.receipt_id = NEW.receipt_id
       AND NEW.authoritative_commit_id = ANY (receipt.authoritative_commit_ids)
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'The Receipt of an Authoritative Commit must name it';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER authoritative_commits_named_by_receipt AFTER INSERT OR UPDATE ON storyos.authoritative_commits
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION storyos.require_commit_of_receipt();

DO $migration$
DECLARE
  definition text;
  next_branch constant text := $branch$  ELSIF scoped_command_kind = 'createAgentRun' THEN$branch$;
  replace_branch constant text := $branch$  ELSIF scoped_command_kind = 'replaceAllMatches' THEN
    SELECT payload.event_kind
      INTO payload_event_kind
      FROM storyos.project_activity_event_payloads AS payload
     WHERE payload.owner_user_id = scoped_owner_user_id
       AND payload.project_id = scoped_project_id
       AND payload.receipt_id = scoped_receipt_id;
    IF scoped_result_kind = 'authoritative_applied' THEN
      IF (activity_count, action_count, payload_count) <> (0, 1, 1)
         OR commit_count = 0
         OR commit_count <> revision_envelope_count
         OR payload_event_kind IS DISTINCT FROM 'manuscript_text_replaced' THEN
        RAISE EXCEPTION USING
          ERRCODE = '23514',
          MESSAGE = 'replaceAllMatches applied requires one replacement Activity and one Commit for each new Revision';
      END IF;
    ELSIF (activity_count, action_count, commit_count, revision_envelope_count,
           payload_count)
            <> (0, 0, 0, 0, 0) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'replaceAllMatches with zero text effect cannot have an authority or Activity relation';
    END IF;

$branch$;
  undo_end constant text := $branch$            payload_count) = (0, 1, 0, 0, 0)
      ) THEN$branch$;
  undo_replacement constant text := $branch$            payload_count) = (0, 1, 0, 0, 0)
        OR ((activity_count, action_count, payload_count) = (0, 1, 1)
            AND commit_count > 0
            AND commit_count = revision_envelope_count
            AND EXISTS (
              SELECT 1 FROM storyos.project_activity_event_payloads AS payload
               WHERE payload.owner_user_id = scoped_owner_user_id
                 AND payload.project_id = scoped_project_id
                 AND payload.receipt_id = scoped_receipt_id
                 AND payload.event_kind = 'manuscript_text_replaced'))
      ) THEN$branch$;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.command_kind'::regtype AND conname = 'command_kind_check';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0028 did not find the command kind deleteVolume one time';
  END IF;
  ALTER DOMAIN storyos.command_kind DROP CONSTRAINT command_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.command_kind ADD CONSTRAINT command_kind_check '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'replaceAllMatches'::text$$);

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.event_kind'::regtype AND conname = 'event_kind_check';
  IF cardinality(string_to_array(definition, $$'volume_deleted'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0028 did not find the event kind volume_deleted one time';
  END IF;
  ALTER DOMAIN storyos.event_kind DROP CONSTRAINT event_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.event_kind ADD CONSTRAINT event_kind_check '
      || replace(definition, $$'volume_deleted'::text$$,
                 $$'volume_deleted'::text, 'manuscript_text_replaced'::text$$);

  -- The admission names the Editor Session and no Chapter, because the command can change each one.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.author_command_admissions'::regclass
     AND conname = 'author_command_admissions_command_shape';
  EXECUTE 'ALTER TABLE storyos.author_command_admissions '
      'DROP CONSTRAINT author_command_admissions_command_shape, '
      'ADD CONSTRAINT author_command_admissions_command_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'replaceAllMatches'::text
        AND action_class = 'explicit_editor_command'::text
        AND editor_session_id IS NOT NULL
        AND chapter_object_id IS NULL
        AND expected_authoritative_revision_id IS NULL
        AND expected_proposal_head_revision_ids = '{}'::uuid[]
        AND target_refs = '{}'::text[]
        AND observed_ownership_partition IS NULL
        AND undo_group_id IS NULL
        AND completed_intent_record_id IS NULL
        AND local_intent_sequence IS NULL
      ) IS TRUE))$$;

  -- The Receipt has the prior and the resulting Head of each changed Chapter. The Undo also has its expected Head.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_common_shape';
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_common_shape, '
      'ADD CONSTRAINT domain_receipts_common_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        (command_kind = 'replaceAllMatches'::text AND expected_heads = '{}'::uuid[]
          OR command_kind = 'undoLatestAuthorAction'::text AND cardinality(expected_heads) = 1
            AND result_kind = 'authoritative_applied'::text)
        AND array_position(expected_heads, NULL::uuid) IS NULL
        AND array_position(prior_heads, NULL::uuid) IS NULL
        AND array_position(authoritative_commit_ids, NULL::uuid) IS NULL
        AND array_position(authoritative_revision_ids, NULL::uuid) IS NULL
        AND (cardinality(authoritative_commit_ids) > 0) = (result_kind = 'authoritative_applied'::text)
        AND cardinality(prior_heads) = cardinality(authoritative_commit_ids)
        AND cardinality(authoritative_revision_ids) = cardinality(authoritative_commit_ids)
        AND resulting_heads = authoritative_revision_ids
        AND proposal_revision_ids = '{}'::uuid[]
        AND draft_artifact_refs = '{}'::text[]
        AND artifact_lifecycle_event_refs = '{}'::text[]
        AND condition_refs = '{}'::text[]
      ) IS TRUE))$$;

  -- The results of the Receipt.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape, '
      'ADD CONSTRAINT domain_receipts_result_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'replaceAllMatches'::text
        AND jsonb_typeof(result_payload -> 'kept_block_ids'::text) = 'array'::text
        AND ((result_kind = 'authoritative_applied'::text
            AND (result_payload ->> 'replaced_count'::text) ~ '^[1-9][0-9]*$'::text
            AND result_payload - '{replaced_count,kept_block_ids}'::text[] = '{}'::jsonb)
          OR (result_kind = 'no_effect'::text
            AND result_payload - 'kept_block_ids'::text = '{"reason": "no_match_replaced"}'::jsonb)
          OR (result_kind = 'refused'::text
            AND jsonb_typeof(result_payload -> 'chapter_id'::text) = 'string'::text
            AND result_payload - '{chapter_id,kept_block_ids}'::text[] = '{"reason": "chapter_too_large"}'::jsonb))
      ) IS TRUE) OR ((
        command_kind = 'undoLatestAuthorAction'::text
        AND result_kind = 'authoritative_applied'::text
        AND result_payload = '{}'::jsonb
        AND cardinality(authoritative_commit_ids) > 1
        AND cardinality(authoritative_revision_ids) = cardinality(authoritative_commit_ids)
      ) IS TRUE))$$;

  -- The Activity of an applied replacement and of its Undo.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.project_activity_event_payloads'::regclass
     AND conname = 'project_activity_event_payloads_shape';
  EXECUTE 'ALTER TABLE storyos.project_activity_event_payloads '
      'DROP CONSTRAINT project_activity_event_payloads_shape, '
      'ADD CONSTRAINT project_activity_event_payloads_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        jsonb_typeof(payload) = 'object'::text
        AND event_kind = 'manuscript_text_replaced'::text
        AND receipt_result_kind = 'authoritative_applied'::text
        AND (payload ->> 'kind'::text) = 'manuscript_text_replaced'::text
        AND jsonb_typeof(payload -> 'chapter_ids'::text) = 'array'::text
        AND (payload -> 'chapter_ids'::text) <> '[]'::jsonb
        AND payload - '{kind,chapter_ids}'::text[] = '{}'::jsonb
      ) IS TRUE))$$;

  definition := pg_get_functiondef('storyos.require_author_edit_receipt_relation()'::regprocedure);
  IF cardinality(string_to_array(definition, next_branch)) - 1 <> 1
     OR cardinality(string_to_array(definition, undo_end)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0028 did not find one branch of createAgentRun and one end of the Undo relations';
  END IF;
  EXECUTE replace(replace(definition, undo_end, undo_replacement),
                  next_branch, replace_branch || next_branch);
END
$migration$;
