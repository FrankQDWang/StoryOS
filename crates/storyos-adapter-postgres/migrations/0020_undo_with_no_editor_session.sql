-- The command undoLatestAuthorAction can come with no Editor Session when the Project has no Current
-- Chapter (ADR 0155). Its Admission then has the shape of the Admission of a command of the
-- manuscript tree, and its Receipt has no heads. A Project with a Chapter refuses such a request with
-- the reason editor_session_required. This migration reads each present definition and adds one
-- alternative to it, so it keeps each change of an earlier migration and each stored row. An applied
-- Receipt with no heads has a commit, as each Compensation of a command of the tree. No column of a
-- Receipt tells that its request had no Editor Session. Its Admission tells it.

SET LOCAL ROLE storyos_owner;

DO $migration$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.author_command_admissions'::regclass
     AND conname = 'author_command_admissions_command_shape';
  ALTER TABLE storyos.author_command_admissions
      DROP CONSTRAINT author_command_admissions_command_shape;
  EXECUTE 'ALTER TABLE storyos.author_command_admissions '
      'ADD CONSTRAINT author_command_admissions_command_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'undoLatestAuthorAction'::text
        AND action_class = 'explicit_project_command'::text
        AND editor_session_id IS NULL
        AND chapter_object_id IS NULL
        AND expected_authoritative_revision_id IS NULL
        AND expected_proposal_head_revision_ids = '{}'::uuid[]
        AND target_refs = '{}'::text[]
        AND observed_ownership_partition IS NULL
        AND undo_group_id IS NULL
        AND completed_intent_record_id IS NULL
        AND local_intent_sequence IS NULL
        AND challenge_consumed_at IS NOT NULL
        AND challenge_expires_at IS NOT NULL
      ) IS TRUE))$$;

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_common_shape';
  ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_common_shape;
  EXECUTE 'ALTER TABLE storyos.domain_receipts ADD CONSTRAINT domain_receipts_common_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'undoLatestAuthorAction'::text
        AND expected_heads = '{}'::uuid[]
        AND prior_heads = '{}'::uuid[]
        AND resulting_heads = '{}'::uuid[]
        AND authoritative_revision_ids = '{}'::uuid[]
        AND proposal_revision_ids = '{}'::uuid[]
        AND array_position(authoritative_commit_ids, NULL::uuid) IS NULL
        AND cardinality(authoritative_commit_ids)
            = CASE WHEN result_kind = 'authoritative_applied'::text THEN 1 ELSE 0 END
        AND draft_artifact_refs = '{}'::text[]
        AND artifact_lifecycle_event_refs = '{}'::text[]
        AND condition_refs = '{}'::text[]
      ) IS TRUE))$$;

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape;
  EXECUTE 'ALTER TABLE storyos.domain_receipts ADD CONSTRAINT domain_receipts_result_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        command_kind = 'undoLatestAuthorAction'::text
        AND result_kind = 'refused'::text
        AND result_payload = '{"reason": "editor_session_required"}'::jsonb
        AND expected_heads = '{}'::uuid[]
        AND prior_heads = '{}'::uuid[]
        AND resulting_heads = '{}'::uuid[]
        AND authoritative_revision_ids = '{}'::uuid[]
        AND authoritative_commit_ids = '{}'::uuid[]
      ) IS TRUE))$$;
END
$migration$;
