# Show the Work of a Run as Groups With a Live Line and the Time of the Work

A Run of 60 seconds or more filled the panel with one line for each Tool Use (ADR 0119), and after the end one line `做了 N 步` hid which work the Run did. So the panel shows the steps of the Run Timeline between two Steering Inputs as one group: the live line while a step of it works, else one folded line with its counts, and after the end the time of the work on the last one, as in sample 13 that the author approved on 2026-12-21 (issue 2495). A turn must not change its look when the next turn starts or at a reload, so the Conversation read gives the Run Timeline, the start time, and the end time of each Run from the same order function as the Run read, with no new query.

A `propose_edit` call that made a Proposal and a `submit_research` call that recorded a Research Artifact are Tool Uses too, with the kinds `change_proposal` and `research_result` (issue 2547): before that, a Run that only wrote a change had no folded line and no time after its end. A refused call gives no step, because it made nothing. The read takes no arguments of the two calls: they are long texts, and the step says no fact of them.

## Considered Options

- Keep one list of each Tool Use while the Run works, and one line `做了 N 步` after the end (ADR 0119, and ADR 0124, which this ADR replaces). Rejected for the reason above.
- Give a Run with no stored end time a time from another source, for example its last event. Rejected: a Run that ended before migration 0018 has no stored end time, and the author decided that such a Run shows no time.
