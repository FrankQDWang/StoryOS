# Let the Model Write a Work Note in Each Tool Call of a Run of the Author

While a Run works, the author sees what the assistant does and not why. So each Tool of a Run of the author, other than `finish`, has one more argument `note`: a short text for the author. The Work Note is not an argument of the Tool, so no Tool effect reads it, and no research server gets it.

A Subrun and a background Run have no note, because no author reads their work while it runs.

## Considered options

- A Host Tool for a sentence to the author. Rejected: it is one more call and often one more RunStep. An argument of the call that does the work costs no RunStep.
- The reasoning summary of the model. Rejected: it is long and not written for the author.
- A free text beside the calls. Rejected: a text with no call ends the Run ([ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md)), so a progress text alone would stop the work.
- A required note at each call. Rejected: it repeats the Tool Use that the panel already shows.

## Consequences

- The request puts `note` first in the schema of each Tool, so that the model writes it first and the panel can show it early. The stored Tool Exposure keeps the canonical order, so no digest changes.
- The Host keeps only the note of the first call of a response, and no word `null`.
