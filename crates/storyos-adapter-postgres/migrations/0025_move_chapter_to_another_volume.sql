-- An updateChapter can move a Chapter to another Volume (issue 2647). Its Activity record then has the new Volume, the
-- prior one, and the Chapter that was directly after the moved one, or null, so that its Author Undo restores the place.
-- A Volume that cannot get the Chapter is a refusal with the reason `invalid_volume_join`.

SET LOCAL ROLE storyos_owner;

DO $migration$
DECLARE
  reasons constant text := $r$ARRAY['invalid_title'::text, 'invalid_order'::text, 'invalid_chapter_join'::text]$r$;
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.project_activity_event_payloads'::regclass
     AND conname = 'project_activity_event_payloads_shape';
  EXECUTE 'ALTER TABLE storyos.project_activity_event_payloads '
      'DROP CONSTRAINT project_activity_event_payloads_shape, '
      'ADD CONSTRAINT project_activity_event_payloads_shape CHECK ('
      || substr(definition, length('CHECK ') + 1) || $$ OR ((
        jsonb_typeof(payload) = 'object'::text
        AND event_kind = 'chapter_updated'::text
        AND receipt_result_kind = 'authoritative_applied'::text
        AND (payload ->> 'kind'::text) = 'chapter_updated'::text
        AND jsonb_typeof(payload -> 'chapter_id'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'title'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'tree_revision'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'order'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'volume_id'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'prior_title'::text) = 'string'::text
        AND (payload ->> 'prior_order'::text) ~ '^[1-9][0-9]*$'::text
        AND jsonb_typeof(payload -> 'prior_volume_id'::text) = 'string'::text
        AND jsonb_typeof(payload -> 'prior_next_chapter_id'::text) = ANY (ARRAY['string'::text, 'null'::text])
        AND payload - '{kind,chapter_id,title,tree_revision,order,volume_id,prior_title,prior_order,prior_volume_id,prior_next_chapter_id}'::text[]
            = '{}'::jsonb
      ) IS TRUE))$$;

  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  IF array_length(string_to_array(definition, reasons), 1) <> 2 THEN
    RAISE EXCEPTION 'the constraint domain_receipts_result_shape does not have the refusal reasons of updateChapter';
  END IF;
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape, '
      'ADD CONSTRAINT domain_receipts_result_shape '
      || replace(definition, reasons, rtrim(reasons, ']') || $r$, 'invalid_volume_join'::text]$r$);
END
$migration$;
