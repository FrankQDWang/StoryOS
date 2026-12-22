# Show the Text That the Model Writes in the Assistant Panel While a Run Works

An Assistant Run on the personal instance took 60 to 80 seconds, and the panel showed only `正在处理…` until the Run settled, although the Worker already commits the provisional items of each Model Attempt while the model writes. While a Run works and the Model Attempt that runs now has text, the Run read gives a Run Preview with that provisional answer text and change texts, and the panel shows a change text in a box that is not a Proposal while the manuscript does not change until the Run settles. The Run Preview gives the change texts of the newest `propose_edit` call of the attempt that StoryOS did not refuse, until the Run read whose Decision is the `prose_change` of that attempt, and the panel shows only the change texts of the read. A refused call opens no Proposal, and the Proposal shows the same changes, so a text that the panel kept would show a change that the author does not get, or the same change two times (issue 2527). The author chose this option to see the work early, and the Run Preview is only a display: it is not a result, a Proposal, or evidence, no command uses it, and it shows no other Run internal (ADR 0040).

## Considered options

- A change that grows in the manuscript as grey text. Not selected: it needs a lock of the block and rules for input near that block.
