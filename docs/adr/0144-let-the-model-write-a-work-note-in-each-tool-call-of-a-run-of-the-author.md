# Let the Model Write a Work Note in Each Tool Call of a Run of the Author

While a Run of the author works, the author sees only the Tool Uses and the live line. The author does not see why the assistant does the next part of the work (R17 of #2495). Thus each Tool that a Run of the author exposes, other than `finish`, declares one more argument `note`: one short sentence for the author, in the language of the author, that says what the next part of the work does. The model writes it at the first call of the work and at the first call of each new part, and null at the other calls. The Work Note is a text of the model for the author and not an argument of the Tool: the intake of each Tool removes it, so no Tool effect reads it and no research server gets it. A call with no note or with a null note is valid. The Run Timeline gives a Work Note before the item of its call, and the Run Preview gives the started note of the newest call of the Model Attempt that runs now.

## Considered options

- One Host Tool, for example `say`, for a sentence to the author. Rejected: each such call is one more call and often one more RunStep, and the model can skip it. An argument of the call that does the work costs no RunStep.
- Show the reasoning summary of the model. Rejected: the summary is long and not written for the author, and the Run Preview gives no reasoning summary (ADR 0109).
- A required note at each call. Rejected: a note at each call repeats the Tool Use that the panel already shows.

## Consequences

- The declaration of the argument has the strict form of an optional argument: the type string or null, and the first name of the list `required`. The request body puts `note` as the first member of the `properties` of each Tool, so that the model writes the note before the other arguments and the Run Preview can show it early. The other members of the body keep the canonical order. The stored and digested Tool Exposure keep the canonical order, so the order changes no digest of a Registration.
- A Subrun and a background Run declare no note: they have no author who reads the work while it runs.
- A `note` that is not a string or null does not fit the intake of the call, and a note with U+0000 is a text that the store cannot keep.
- The Run read gives each Work Note of a call with a note that has a character that is not white space, also of a call with no Tool Use. The panel shows the Work Notes between the groups of the work. The second pull request of #2505 adds the Work Note to the contract of the Run Timeline with the panel; until then the Server gives no Work Note in the list.
- The mapping `v23` on the head Registration `fa38` replaces `v22` and `fa37` in the same change, as ADR 0142 did. The installation goes from `fa36` to `fa38` in one upgrade, so the check of ADR 0142 before the upgrade covers both: a read shows that no Run that can continue (queued, paused, or working) exists on the instance.
