# Fold the Steps of a Settled Run Into One Line Above Its Answer

ADR 0119 showed each done Tool Use of a settled Run in a list after its first result, so a Run with many reads put a long list between the question of the author and the answer. In the UI standards that the author approved on 2026-12-17, the panel still shows each Tool Use while the Run works (ADR 0119), but after the Run settles, one line 做了 N 步 above the first result opens the list of its done calls. The answer is then the first text under the question, and the steps are one click away.

## Consequences

- Only the Tool Uses go into the fold. The sentence of a failure, the sentence of a Run with no result, and each result that a stopped Run settled stay below the line, where the author sees them.
- A paused Run that waits for the author works, so its list stays open as it occurs. A Run that the panel shows with no result after a pause is settled, so it has the line and its sentence.
- After a page load, the panel makes the line from the Run read or from the row of the Conversation read (ADR 0115), and each fold is closed.
