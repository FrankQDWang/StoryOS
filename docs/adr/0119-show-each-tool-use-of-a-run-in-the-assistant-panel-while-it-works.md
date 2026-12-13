# Show Each Tool Use of a Run in the Assistant Panel While It Works

A Run of the real model took 60 to 80 seconds, the panel showed only `正在处理…` before the first text, and it showed what the assistant read only after the Run settled, so the author asked to see each step when it occurs. The Run read gives one Tool Use for each `dispatched` or `settled` call of a reading, Skill, or web Tool of the Run, from the same statement of the stored calls that it already sends, and the panel shows the list above the status line while the Run works and the done calls in the place of the list of what the assistant read after it settles. Each Run Watch event already has the complete Run read at each ToolCall change (ADR 0112), so this adds no request and no statement, and the statement now selects only the part of each result that the rules read, so the database egress of a Run goes down.

## Considered options

- Show the two lists that the Run read already had while the Run works. Not selected: the main Run has no record of a Memory read, a Memory search, or a web Tool.
- Lines from the provisional function calls of the Run Preview. Rejected: the call is not validated yet, so a line can name a call that never runs, and the Run Preview stays a display of text only (ADR 0109).
- A new read of the steps at an interval. Rejected: it adds a request for each interval and is against ADR 0112.
