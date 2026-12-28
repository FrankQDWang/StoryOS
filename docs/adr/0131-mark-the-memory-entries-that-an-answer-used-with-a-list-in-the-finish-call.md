# Mark the Memory Entries That an Answer Used With a List in the Finish Call

The author wants to see which Memory Entries an answer used, with the sentence of each. The `finish` call of a Run of the author has the required list `used_memory`, and in a probe on 2026-12-17 the model gave 13 of 13 expected entries. The list is the statement of the model. The Host cannot know what the model used, so it adds no entry, and it drops only a row that cannot be true: an entry that the Run could not know. A row whose sentence is not in the text that the Run read stays with no sentence.

## Considered options

- The Host finds the entries in the answer text. Rejected: an answer can use an entry without its words.
- A check at the end of the call, with a stored result. Rejected: it needs a migration, and the facts of a Run do not change later, so a check at the read gives the same answer.
- A check that the Memory Index or a search result showed the entry to the model. Rejected: the model can name an entry that it saw and did not use, so the list is not more true.
- The Web Client finds the sentences. Rejected: two rules of a sentence can disagree, so the Host is the one owner.
