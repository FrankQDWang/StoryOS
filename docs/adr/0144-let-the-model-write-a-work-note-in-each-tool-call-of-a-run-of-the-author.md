# Let the Model Write a Work Note in Each Tool Call of a Run of the Author

While a Run works, the author sees what the assistant does and not why. So each Tool of a Run of the author, other than `finish`, has one more argument `note`: one short sentence for the author at the first call of each new part of the work. The Work Note is a text for the author and not an argument of the Tool, so no Tool effect reads it, and no research server gets it.

A Subrun and a background Run have no note, because no author reads their work while it runs.

## Considered options

- A Host Tool for a sentence to the author. Rejected: it is one more call and often one more RunStep. An argument of the call that does the work costs no RunStep.
- The reasoning summary of the model. Rejected: it is long and not written for the author.
- A required note at each call. Rejected: it repeats the Tool Use that the panel already shows.

## Consequences

- The request puts `note` first in the schema of each Tool, so that the model writes it first and the panel can show it early. The stored Tool Exposure keeps the canonical order, so no digest changes.
