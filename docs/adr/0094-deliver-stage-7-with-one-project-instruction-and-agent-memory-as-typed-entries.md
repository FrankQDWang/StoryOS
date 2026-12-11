# Deliver Stage 7 with One Project Instruction and Agent Memory as Typed Entries

The author wants Agent Memory to hold the writing habits of the author and the facts that a search of a long manuscript cannot give, for example a deliberate foreshadowing, and not a copy of the novel, and the [study](../research/stage7-memory-and-manuscript-retrieval-2026-11-16.md) of three coding assistants found short readable entries, a small index in each context, and a read on demand. A Project has at most one Project Instruction, a text that the author writes, and Agent Memory is a set of short Memory Entries with a type and an origin, which the Agent of a Conversation with Memory use sees in a bounded Memory Index, reads with a Host Tool, and writes with a Host Tool when the author asks for it. Background work captures typed observations from the Project Conversations that permit contribution and from the Chapters, and a consolidation pass applies them as typed operations that the Host validates, but background work cannot change or delete an entry whose origin is a request of the author and can only flag a conflict on it, because a foreshadowing that the author dictated must not change with no action of the author.

## Considered options

- An agent with a shell that edits Markdown files in a sandbox and publishes a complete set. Rejected: StoryOS has no such agent, and it validates each Tool call of the model as typed data.
- Structured fiction records: the Fiction Assertion, and the Character, world fact, relationship, and timeline records with their Proposal kinds. Deferred: the author found them too complex, so a character, a relationship, and a major event are Memory Entries, and a later view of them reads those entries.
- The Author Preference and the Inferred Preference as separate records. Deferred: the Project Instruction is the one lasting instruction that the author writes, and a habit that the author states in a Conversation is a Memory Entry.
- A control for the Conversation Memory Settings. Deferred: the records and the Host defaults stay, with use and contribution on.
- The removal of superseded Memory payload bytes under a Retention Profile, and the fence of a covered-copy restriction. Deferred: no Retention Profile and no author command for a copy restriction exist.
- A capture only from Conversations. Rejected: text that the author writes in the editor with no Conversation would never reach Memory.
- An approval of each background entry by the author. Rejected: ADR 0035 keeps writing free of a review of each Memory entry.
- A capture of a Chapter with no tools. Rejected by the author: the capture of a later Chapter can need the text of an earlier Chapter.
- A question box with buttons for a conflict. Not added: StoryOS has no such control, and a question in the reply text needs no new mechanism.
- Embeddings for Memory. Rejected: a Project has some hundreds of entries, and the Memory Index and a keyword search are sufficient.
- A direct edit of an entry on the settings page. Deferred: the author corrects an entry in a Conversation.

## Consequences

- After a change or a removal of the Project Instruction, the earlier turns of the same Project Conversation can still hold the earlier text at the destination, and the Host adds no sentence for it.
- The output call of a background Run completes the Run, and in the same transaction the Host refuses each other ToolCall of the Run with `run_completed`, so each ToolCall has a result and only the output call that completed the Run has an effect.
