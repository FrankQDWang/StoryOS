# Give the Pending Edit Projection One Owner in the Editor Session Writing Controller

Three defects had one cause: more than one module installed the Pending Edit Projection, and an older read wrote the editor content over newer author input. One Editor Session writing controller, outside React, is the only owner that installs a projection and changes the editor text from it, it starts an Author Undo only after the queued Author Edits flush, and it does not install a read that started before the newest captured input. When the Journal refuses an append until an earlier group settles, or after an edit needs attention, the controller keeps later input in memory and in the editor, because a lock of the input lost keystrokes in a Proposal candidate.

## Consequences

- A reload loses the input that the controller keeps in memory, as a crash does.
- **2026-12-24 (#2567):** when a save stops the editor, the input from before the stop goes into the Journal after the stopped group, so a reload does not lose it. Only input for an earlier base, or input that the Journal cannot take, stays in memory.
- **2026-12-25 (ADR 0158):** input for an earlier base also enters the Journal, before the tab opens again. Only input that the Journal cannot take stays in memory.
- **2026-12-25 (ADR 0159):** a full Journal is one more case of input that waits in memory. The stop at the input bound now ends by itself when all input is in the Journal.
