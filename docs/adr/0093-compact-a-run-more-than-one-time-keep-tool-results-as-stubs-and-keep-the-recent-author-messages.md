# Compact a Run More Than One Time, Keep Tool Results as Stubs, and Keep the Recent Author Messages

A Run compacted at most one time, the later request of a compaction sent each Tool result of the Run again in its exact form, and after a compaction the model had only a summary of what the author said, so a long research Run ended with `conversation_too_long` and a summary could change an instruction of the author. A Run of the author on a Registration with Host-managed compaction can compact at each RunStep position, the later request can send a long research result that the model already read as a short stub, which the Host Tool `read_tool_result` reads again from the stored result, and that request sends the earlier author messages of the completed Runs of the Conversation in their exact words up to a limit. The model can read a stored result again with `read_tool_result` instead of a second research call, because a second exchange is a second external read with a second disclosure (ADR 0085).

## Considered options

- The read result is the raw stored text, and the next request projects it again with the identity of the read call. Rejected: the model would see a second source tag for the same result, and the result would have no citable sources for `submit_research`.
- A separate chain of summaries. Rejected: the Provider conversation of the later request already holds the earlier summary, so the next summary request continues it.
- A stub for each result, also for a short result or the result of another Host Tool. Rejected: a stub of a short result is not smaller, and `read_tool_result` reads only the result of a research Tool.
- The messages of each earlier Run, also of a refused or cancelled Run. Rejected: the summary covers only the Provider conversation of the completed Runs.

## Consequences

- A mapping revision and a head Registration that `main` does not have change in place on the integration branch of their specification, because no release and no database of `main` holds a record that pinned them. After they merge into `main`, each change of the exact mapping needs a new mapping revision and a new Registration.
- A Tool result has no restriction state, so `read_tool_result` has no refusal for a restricted source, and the grant admission of the next request guards the read result. A later restriction state for sources adds that refusal.
