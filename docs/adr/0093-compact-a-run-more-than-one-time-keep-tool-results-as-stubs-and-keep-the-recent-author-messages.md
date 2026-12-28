# Compact a Run More Than One Time, Keep Tool Results as Stubs, and Keep the Recent Author Messages

A Run compacted at most one time, and its later request sent each Tool result again in full, so a long research Run ended with `conversation_too_long`. After a compaction the model had only a summary of what the author said, which can change an instruction. Now a Run can compact at each RunStep, a long research result that the model already read becomes a short stub, and the request sends the earlier messages of the author in their exact words up to a limit. The Host Tool `read_tool_result` reads a stored result again, because a second research call is a second disclosure (ADR 0085).

## Considered options

- Give a read result a source identity of its own. Rejected: the model would see two sources for one result.
- A separate chain of summaries. Rejected: the Provider conversation already holds the earlier summary.
- A stub for each result. Rejected: a stub of a short result is not smaller.

## Consequences

- A mapping revision and a Registration can change in place until they merge into `main`, because no database holds a record that pinned them. After that, each change needs a new revision and a new Registration.
- A later restriction state for sources must add its refusal to `read_tool_result`.
