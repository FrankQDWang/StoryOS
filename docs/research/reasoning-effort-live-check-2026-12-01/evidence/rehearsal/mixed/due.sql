-- 2026-12-01T15:02:53.651Z: 1 row
UPDATE storyos.memory_work_schedules SET due_at = now() WHERE project_id = '01a2321f-6b24-7d03-98d5-521ce4339159'::uuid AND work_kind = 'chapter_capture' AND source_id = '01a2321f-6b76-75f2-8339-d818fde9250e'::uuid;
