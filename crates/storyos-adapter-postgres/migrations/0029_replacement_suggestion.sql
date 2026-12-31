-- The author decides a replacement that the assistant suggests (issue 2744, ADR 0170). The suggestion is the record of
-- its ToolCall, and each decision is a Domain Receipt that names the call. refuseReplacement is one Author Action.
-- chooseReplacementPlace puts one place on the other side: it is one Activity and no Author Action.
-- replaceAllMatches with a suggestion names the call and gives the count of each pair.
-- The next request of the Conversation has the suggestion and the decision, which the grant scope 9 names (ADR 0051).
-- This migration adds the two kinds and the scope to each closed list. It reads each present definition, so it keeps each change of an
-- earlier migration, and it changes no row. A change that does not find its text stops the migration.

SET LOCAL ROLE storyos_owner;

-- The read of one card reads the Receipts of these three kinds, and not each Receipt of the Project. The call is no part
-- of the index: `->>` is not leakproof, so under the row policy no search of an index can use it.
CREATE INDEX domain_receipts_replacement_idx ON storyos.domain_receipts (owner_user_id, project_id)
 WHERE command_kind IN ('replaceAllMatches', 'refuseReplacement', 'chooseReplacementPlace');

DO $migration$
DECLARE
  definition text;
  scoped record;
  next_branch constant text := $branch$  ELSIF scoped_command_kind = 'createAgentRun' THEN$branch$;
  decision_branches constant text := $branch$  ELSIF scoped_command_kind = 'refuseReplacement' THEN
    IF (activity_count, action_count, commit_count, revision_envelope_count, payload_count)
         <> (0, CASE WHEN scoped_result_kind = 'authoritative_applied' THEN 1 ELSE 0 END, 0, 0, 0) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'refuseReplacement requires one Author Action when it is applied, and no other relation';
    END IF;

  ELSIF scoped_command_kind = 'chooseReplacementPlace' THEN
    IF (activity_count, action_count, commit_count, revision_envelope_count, payload_count)
         <> (0, 0, 0, 0, CASE WHEN scoped_result_kind = 'authoritative_applied' THEN 1 ELSE 0 END) THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'chooseReplacementPlace requires one Activity when it is applied, and no other relation';
    END IF;

$branch$;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.command_kind'::regtype AND conname = 'command_kind_check';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0029 did not find the command kind deleteVolume one time';
  END IF;
  ALTER DOMAIN storyos.command_kind DROP CONSTRAINT command_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.command_kind ADD CONSTRAINT command_kind_check '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'refuseReplacement'::text, 'chooseReplacementPlace'::text$$);

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE contypid = 'storyos.event_kind'::regtype AND conname = 'event_kind_check';
  IF cardinality(string_to_array(definition, $$'volume_deleted'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0029 did not find the event kind volume_deleted one time';
  END IF;
  ALTER DOMAIN storyos.event_kind DROP CONSTRAINT event_kind_check;
  EXECUTE 'ALTER DOMAIN storyos.event_kind ADD CONSTRAINT event_kind_check '
      || replace(definition, $$'volume_deleted'::text$$,
                 $$'volume_deleted'::text, 'replacement_place_chosen'::text$$);

  -- The admission has the shape of the admission of deleteVolume, and the Receipt has no heads.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.author_command_admissions'::regclass
     AND conname = 'author_command_admissions_command_shape';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0029 did not find the admission of deleteVolume one time';
  END IF;
  EXECUTE 'ALTER TABLE storyos.author_command_admissions '
      'DROP CONSTRAINT author_command_admissions_command_shape, '
      'ADD CONSTRAINT author_command_admissions_command_shape '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'refuseReplacement'::text, 'chooseReplacementPlace'::text$$);

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_common_shape';
  IF cardinality(string_to_array(definition, $$'deleteVolume'::text$$)) - 1 <> 2 THEN
    RAISE EXCEPTION 'migration 0029 did not find the Receipt of deleteVolume two times';
  END IF;
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_common_shape, '
      'ADD CONSTRAINT domain_receipts_common_shape '
      || replace(definition, $$'deleteVolume'::text$$,
                 $$'deleteVolume'::text, 'refuseReplacement'::text, 'chooseReplacementPlace'::text$$);

  -- The results of the Receipts.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape, '
      'ADD CONSTRAINT domain_receipts_result_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = ANY (ARRAY['refuseReplacement'::text, 'chooseReplacementPlace'::text])
        AND cardinality(authoritative_revision_ids) = 0
        AND cardinality(authoritative_commit_ids) = 0
        AND ((result_kind = 'refused'::text
            AND result_payload = '{"reason": "suggestion_closed"}'::jsonb)
          OR (command_kind = 'refuseReplacement'::text
            AND result_kind = 'authoritative_applied'::text
            AND jsonb_typeof(result_payload -> 'tool_call_id'::text) = 'string'::text
            AND result_payload - 'tool_call_id'::text = '{}'::jsonb)
          OR (command_kind = 'chooseReplacementPlace'::text
            AND ((result_kind = 'no_effect'::text
                AND result_payload = '{"reason": "side_unchanged"}'::jsonb)
              OR (result_kind = 'conflicted'::text
                AND result_payload = '{"reason": "text_changed"}'::jsonb)
              OR (result_kind = 'authoritative_applied'::text
                AND jsonb_typeof(result_payload -> 'tool_call_id'::text) = 'string'::text
                AND jsonb_typeof(result_payload -> 'block_id'::text) = 'string'::text
                AND jsonb_typeof(result_payload -> 'text_digest'::text) = 'string'::text
                AND jsonb_typeof(result_payload -> 'pair'::text) = 'number'::text
                AND jsonb_typeof(result_payload -> 'start'::text) = 'number'::text
                AND jsonb_typeof(result_payload -> 'number'::text) = 'number'::text
                AND jsonb_typeof(result_payload -> 'change'::text) = 'boolean'::text
                AND (result_payload ->> 'suggested'::text) = ANY (ARRAY['change'::text, 'keep'::text, 'unsure'::text])
                AND result_payload - '{tool_call_id,block_id,text_digest,pair,start,number,change,suggested}'::text[]
                    = '{}'::jsonb))))
      ) IS TRUE) OR ((
        command_kind = 'replaceAllMatches'::text
        AND ((result_kind = 'refused'::text
            AND result_payload = '{"reason": "suggestion_closed", "kept_block_ids": []}'::jsonb)
          OR (result_kind = 'authoritative_applied'::text
            AND jsonb_typeof(result_payload -> 'tool_call_id'::text) = 'string'::text
            AND jsonb_typeof(result_payload -> 'pair_counts'::text) = 'array'::text
            AND jsonb_typeof(result_payload -> 'kept_block_ids'::text) = 'array'::text
            AND (result_payload ->> 'replaced_count'::text) ~ '^[1-9][0-9]*$'::text
            AND result_payload - '{tool_call_id,pair_counts,replaced_count,kept_block_ids}'::text[] = '{}'::jsonb))
      ) IS TRUE))$$;

  -- The Activity of an applied choice.
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.project_activity_event_payloads'::regclass
     AND conname = 'project_activity_event_payloads_shape';
  EXECUTE 'ALTER TABLE storyos.project_activity_event_payloads '
      'DROP CONSTRAINT project_activity_event_payloads_shape, '
      'ADD CONSTRAINT project_activity_event_payloads_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        jsonb_typeof(payload) = 'object'::text
        AND event_kind = 'replacement_place_chosen'::text
        AND receipt_result_kind = 'authoritative_applied'::text
        AND (payload ->> 'kind'::text) = 'replacement_place_chosen'::text
        AND jsonb_typeof(payload -> 'tool_call_id'::text) = 'string'::text
        AND payload - '{kind,tool_call_id}'::text[] = '{}'::jsonb
      ) IS TRUE))$$;

  -- The scope of a grant, and of the request that it covers.
  FOR scoped IN
    SELECT conrelid::regclass AS of_table, conname, pg_get_constraintdef(oid) AS of_scope FROM pg_constraint
     WHERE (conrelid, conname) IN (
       ('storyos.project_destination_grants'::regclass, 'project_destination_grants_grant_scope_check'),
       ('storyos.context_assembly_manifests'::regclass, 'context_assembly_manifests_disclosure_grant_scope_check'))
  LOOP
    IF cardinality(string_to_array(scoped.of_scope, $$'project_writing_assistance_v8'::text$$)) - 1 <> 1 THEN
      RAISE EXCEPTION 'migration 0029 did not find the grant scope 8 of % one time', scoped.of_table;
    END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I ', scoped.of_table, scoped.conname, scoped.conname)
        || replace(scoped.of_scope, $$'project_writing_assistance_v8'::text$$,
                   $$'project_writing_assistance_v8'::text, 'project_writing_assistance_v9'::text$$);
  END LOOP;

  definition := pg_get_functiondef('storyos.require_author_edit_receipt_relation()'::regprocedure);
  IF cardinality(string_to_array(definition, next_branch)) - 1 <> 1 THEN
    RAISE EXCEPTION 'migration 0029 did not find one branch of createAgentRun';
  END IF;
  EXECUTE replace(definition, next_branch, decision_branches || next_branch);
END
$migration$;
