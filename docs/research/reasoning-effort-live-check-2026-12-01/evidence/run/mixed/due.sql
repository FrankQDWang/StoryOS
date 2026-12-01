-- 2026-12-01T15:18:36.298Z: 1 row
UPDATE storyos.memory_work_schedules SET due_at = now() WHERE project_id = '01a2322b-ed6d-75b2-a187-4dc3eb24021f'::uuid AND work_kind = 'chapter_capture' AND source_id = '01a2322b-edb7-7a83-937e-3b9d8cf76972'::uuid;
