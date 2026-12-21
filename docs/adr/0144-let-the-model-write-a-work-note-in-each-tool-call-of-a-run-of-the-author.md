# Let the Model Write a Work Note in Each Tool Call of a Run of the Author

While a Run of the author works, the author sees only the Tool Uses and the live line. The author does not see why the assistant does the next part of the work (R17 of #2495). Thus each Tool that a Run of the author exposes, other than `finish`, declares one more argument `note`: one short sentence for the author, in the language of the author, that says what the next part of the work does. The model writes it at the first call of the work and at the first call of each new part, and null at the other calls. The Work Note is a text of the model for the author and not an argument of the Tool: the validation of a call of a Tool that declared it takes it out of the arguments, so no Tool effect reads it and no research server gets it. The store keeps it in the column `work_note` of the ToolCall (migration 0019), and the stored arguments and their digest do not have it. A call with no note or with a null note is valid, and a Tool that did not declare the note refuses it as an unknown argument. The Run Timeline gives a Work Note before the item of its call.

The Run Preview gives the started note of each call of the Model Attempt that runs now, in the order of the calls, until the call is stored (issue 2524). Then the Run Timeline gives that note.

## Considered options

- One Host Tool, for example `say`, for a sentence to the author. Rejected: each such call is one more call and often one more RunStep, and the model can skip it. An argument of the call that does the work costs no RunStep.
- Show the reasoning summary of the model. Rejected: the summary is long and not written for the author, and the Run Preview gives no reasoning summary (ADR 0109).
- A required note at each call. Rejected: a note at each call repeats the Tool Use that the panel already shows.

## Consequences

- The declaration of the argument has the strict form of an optional argument: the type string or null, and the first name of the list `required`. The request body puts `note` as the first member of the `properties` of each Tool, so that the model writes the note before the other arguments and the Run Preview can show it early. The one JSON writer of Core gives the order: the canonical order, with a rule of the adapter that moves `note` first. The stored and digested Tool Exposure keep the canonical order, so the order changes no digest of a Registration.
- A Subrun and a background Run declare no note: they have no author who reads the work while it runs.
- The Step Snapshot of a Model Attempt names each Tool that declared the note, and the validation reads it there. A `note` that is not a string or null does not fit, and a note with U+0000 is a text that the store cannot keep. A note of only white space gives no Work Note. A call that its validation refuses keeps no Work Note. A call that is refused after its validation keeps its Work Note, as a failed call does.
- The Run read gives each Work Note of a call with a note that has a character that is not white space, also of a call with no Tool Use. The panel shows the Work Notes between the groups of the work. The Work Note is an item of the Run Timeline of the contract.
- The mapping `v23` on the head Registration `fa38` replaces `v22` and `fa37` in the same change, as ADR 0142 did. The installation goes from `fa36` to `fa38` in one upgrade, so the check of ADR 0142 before the upgrade covers both: a read shows that no Run that can continue (queued, paused, or working) exists on the instance.
