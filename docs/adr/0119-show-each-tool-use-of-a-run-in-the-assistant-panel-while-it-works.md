# Show Each Tool Use of a Run in the Assistant Panel While It Works

A Run took 60 to 80 seconds, and the panel showed what the assistant read only after its end, so the author asked to see each step when it occurs. The Run read gives the Tool Uses of each step from the stored ToolCalls, and the panel shows them while the Run works.

## Considered options

- Lines from the provisional function calls of the Run Preview. Rejected: the call is not validated yet, so a line can name a call that never runs.
- A new read of the steps at an interval. Rejected: each event of the Run Watch already has the complete Run read (ADR 0112).
