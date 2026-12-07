# Require Snapshot Resync at Replay-Generation Boundaries

StoryOS bounds each Project Activity cursor to one replay generation: a cursor before the replay floor gets `activity_cursor_too_old`, and the client gets a new canonical Snapshot before it continues. A permanent cursor translation across generations was rejected, because its mapping state grows with each compaction and still needs a resync result when a mapping is missing, and a silent reset to the current stream was rejected, because it can hide skipped or reordered activity.
