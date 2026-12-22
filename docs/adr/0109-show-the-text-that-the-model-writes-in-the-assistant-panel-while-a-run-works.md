# Show the Text That the Model Writes in the Assistant Panel While a Run Works

An Assistant Run on the personal instance took 60 to 80 seconds, and the panel showed only `正在处理…` until the Run settled, although the Worker already commits the provisional items of each Model Attempt while the model writes. While a Run works, the Run read gives a Run Preview with the provisional answer text and change texts of the Model Attempt that runs now, and the panel shows a change text that is not a Proposal while the manuscript does not change until the Run settles. The author chose this option to see the work early, and the Run Preview is only a display: it is not a result, a Proposal, or evidence, no command uses it, and it shows no other Run internal (ADR 0040).

On 2026-12-22 the author replaced the first form of the change texts, a box with a dashed border below the answer (issue 2547). The change texts are now in the work of the Run, as each other step (ADR 0143): the live line `正在写修改建议…`, closed at first, which a click opens to the texts, with no frame. The line goes in the Run read that gives the Proposal and the step `写了修改建议`, or that gives the refusal of the call.

## Considered options

- Keep the box with the dashed border, which shows the text at once. Not selected: it is a second form for a step that works, and the text of a long change fills the panel.
- A change that grows in the manuscript as grey text. Not selected: it needs a lock of the block and rules for input near that block.
