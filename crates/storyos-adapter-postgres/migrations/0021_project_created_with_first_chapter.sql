-- The command createProject can make the first Volume and the first Chapter of the new Project (ADR
-- 0156). Its Activity project_created then has the open kind current_chapter and the ids of the two, so
-- that an exact retry gives the first answer also after the author deletes the Chapter. This migration
-- reads the present definition and adds one alternative to it, so it keeps each change of an earlier
-- migration and each stored row.

SET LOCAL ROLE storyos_owner;

DO $migration$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.project_activity_event_payloads'::regclass
     AND conname = 'project_activity_event_payloads_shape';
  ALTER TABLE storyos.project_activity_event_payloads
      DROP CONSTRAINT project_activity_event_payloads_shape;
  EXECUTE 'ALTER TABLE storyos.project_activity_event_payloads '
      'ADD CONSTRAINT project_activity_event_payloads_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        event_kind = 'project_created'::text
        AND receipt_result_kind = 'authoritative_applied'::text
        AND jsonb_typeof(payload) = 'object'::text
        AND payload ->> 'kind'::text = 'project_created'::text
        AND payload ->> 'open_kind'::text = 'current_chapter'::text
        AND jsonb_typeof(payload -> 'title'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'volume_id'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'chapter_id'::text) = 'string'::text
        AND payload - '{kind,open_kind,title,volume_id,chapter_id}'::text[] = '{}'::jsonb
      ) IS TRUE))$$;
END
$migration$;
