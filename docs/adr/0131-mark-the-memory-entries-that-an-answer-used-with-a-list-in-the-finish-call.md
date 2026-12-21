# Mark the Memory Entries That an Answer Used With a List in the Finish Call

The author wants to see which Memory Entries an answer used, with the sentence of each, and a live probe on 2026-12-17 (tag `evidence/used-memory-probe-2026-12-17`) gave 13 of 13 expected entries with one exact sentence and 3 of 3 empty lists with the Host sentence of its round 2. The `finish` call of a Run of the author gets the required list `used_memory` of `{entry, sentence}` rows: the number of an entry in the Memory Index and one sentence of its text. A Subrun keeps the `finish` call with only the answer, because only the Run of the author answers the author. The list is the statement of the model, so it can miss an entry that the answer used, and the Host does not add one; the Host only keeps what the facts of the Run support.

The call keeps the rows of the model in its stored arguments, and each read of the Run checks them against the frozen facts of that Run: a row stays when the Run read its entry with `read_memory_entry`, or when the entry was current at the pinned Memory revision of the Run. The type and the title are of the version that the Run read last, or of the version at the pin, and only the present state of an entry is of the time of the read. When the text of the version that the Run read last has the sentence of a row, the result has that sentence of the Host and its place; else the result has the entry alone. One entry gives one result: the first row with a found sentence, or the entry alone. A row that the check drops or makes smaller does not refuse the `finish` call. The check is a part of the one query of the counted `finish` call, so a Run read and a Conversation read have no more queries.

The check does not ask whether a cut Memory Index listed an entry, and it does not read search results. The Host cannot know what the model used, so it drops only a row that cannot be true: an entry that the Run could not know. An entry of a cut Index, or one that only a search result of the Run gave, was current at the pin and stays with no sentence, and so does an entry that only a Subrun of the Run read.

A sentence is the text up to and with 。, ！, or ？ (marks in a row are one end), with the closing marks after them (”, ’, 」, 』, 》, ）, `"`, and `'`); a line break also ends a sentence. A sentence of the model names a sentence of the Host that is equal to it, or equal to it without the closing marks at its end, with no white space at the two ends, because the instruction tells the model to copy up to the end mark. The Host is the one owner of this rule: the result has the sentence and its number, and the Web Client finds the sentence in the present text of an entry by its text.

The new request form is the Agent Plan mapping `v21` on the Model Registration `fa36`, which replaces `v20` and `fa35` in the same change, as ADR 0110 and ADR 0111 did: an exception to ADR 0097, so the installation first checks that no Run that can continue (queued, paused, or working) exists. A stored `finish` call of the earlier form stays readable, and its Run has no used entry.

## Considered options

- The Host finds the used entries in the answer text. Rejected: an answer can use an entry without its words, and a word of an entry can be in an answer by chance.
- The check at the settle of the call, with a stored result. Rejected: it needs a migration, and the facts of a Run do not change after the Run, so a check at the read gives the same answer.
- A check of the lines of the cut Memory Index and of the search results. Rejected: it reads the text of a result, which depends on its form, and it does not make the list more true, because the model can name an entry that it saw and did not use.
- The `finish` call of a Subrun also has the list. Rejected: the answer of a Subrun goes to its parent, and the author sees no line for it.
- The Web Client splits the text into sentences. Rejected: two rules of a sentence can disagree, so the Host is the one owner.

## Consequences

- The Host fake gives the list of a line `SCRIPT:used_memory [...]`, and an empty list with no such line. The fake keeps its mapping name, as at ADR 0111.
- After the Run settles, the step line of a read of an entry that the answer used is in the memory line, and its group does not show it (ADR 0143).
