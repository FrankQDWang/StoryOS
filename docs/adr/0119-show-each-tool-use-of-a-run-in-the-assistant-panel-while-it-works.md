# Show Each Tool Use of a Run in the Assistant Panel While It Works

A Run of the real model took 60 to 80 seconds, and the panel showed what the assistant read only after the Run settled, so the author asked to see each step when it occurs. The Run read gives one Tool Use for each `dispatched` or `settled` call of a reading, Skill, or web Tool, and the panel shows each one while the Run works (ADR 0143 gives the form, and it adds the calls that made a Proposal or recorded a Research Artifact). Each Run Watch event already has the complete Run read (ADR 0112), so the list adds no request and no statement, and the statement of the stored calls now selects only the part of each result that the rules read.

## Considered options

- Show the two lists that the Run read already had while the Run works. Not selected: the main Run has no record of a Memory read, a Memory search, or a web Tool.
- Lines from the provisional function calls of the Run Preview. Rejected: the call is not validated yet, so a line can name a call that never runs, and the Run Preview stays a display of text only (ADR 0109).
- A new read of the steps at an interval. Rejected: it adds a request for each interval and is against ADR 0112.
