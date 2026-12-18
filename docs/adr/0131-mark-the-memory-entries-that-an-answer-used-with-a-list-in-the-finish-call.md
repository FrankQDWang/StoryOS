# Mark the Memory Entries That an Answer Used With a List in the Finish Call

The author wants to see which Memory Entries an answer used, with the sentence of each, and a live probe on 2026-12-17 (tag `evidence/used-memory-probe-2026-12-17`) gave 13 of 13 expected entries with one exact sentence and 3 of 3 empty lists with the Host sentence of its round 2. The `finish` call of a Run of the author gets the required list `used_memory` of `{entry, sentence}` rows: the number of an entry in the Memory Index and one sentence of its text. A Subrun keeps the `finish` call with only the answer, because only the Run of the author answers the author. The list is the statement of the model, so it can miss an entry that the answer used, and the Host does not add one; the Host only keeps what the facts of the Run support.

The call keeps the rows of the model in its stored arguments, and each read of the Run checks them against the frozen facts of that Run: a row stays when the Run saw its entry in its Memory Index at the pinned Memory revision, in a `read_memory_entry` read, or in a `search_memory` result. The number of the sentence is its place in the text of the version that the Run read last; a row of an entry that the Run did not read, or whose sentence is not in that text, has no number. A row that the check drops or makes smaller does not refuse the `finish` call. The check is a part of the one query of the counted `finish` call, so a Run read and a Conversation read have no more queries. Only the present state of an entry is of the time of the read.

A sentence is the text up to and with 。, ！, or ？, with the closing quotation marks after that mark; a line break also ends a sentence. The Host is the one owner of this rule: the result has the sentence and its number, and the Web Client finds the sentence in the present text of an entry by its text.

The new request form is the Agent Plan mapping `v21` on the Model Registration `fa36`, which replaces `v20` and `fa35` in the same change, as ADR 0110 and ADR 0111 did: an exception to ADR 0097, so the installation first checks that no Run that can continue (queued, paused, or working) exists. A stored `finish` call of the earlier form stays readable, and its Run has no used entry.

## Considered options

- The Host finds the used entries in the answer text. Rejected: an answer can use an entry without its words, and a word of an entry can be in an answer by chance.
- The check at the settle of the call, with a stored result. Rejected: it needs a migration, and the facts of a Run do not change after the Run, so a check at the read gives the same answer.
- The `finish` call of a Subrun also has the list. Rejected: the answer of a Subrun goes to its parent, and the author sees no line for it.
- The Web Client splits the text into sentences. Rejected: two rules of a sentence can disagree, so the Host is the one owner.

## Consequences

- The Host fake gives the list of a line `SCRIPT:used_memory [...]`, and an empty list with no such line. The fake keeps its mapping name, as at ADR 0111.
- After the Run settles, the step line of a read of an entry that the answer used is in the memory line, and the fold does not show it (ADR 0124).
