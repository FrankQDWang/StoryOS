# Deliver Stage 7 with One Project Instruction and Agent Memory as Typed Entries

The author wants Agent Memory to hold the writing habits of the author and the facts that a search of the manuscript cannot give, for example a deliberate foreshadowing, and not a copy of the novel. A Project has at most one Project Instruction, a text that the author writes, and Agent Memory is a set of short Memory Entries. The Agent sees a bounded Memory Index, reads an entry with a Host Tool, and writes one when the author asks. Background work captures observations from the Chapters and from each Conversation that permits it. It can only flag an entry that the author asked for, because such an entry must not change with no action of the author.

## Considered options

- An agent with a shell that edits Markdown files. Rejected: StoryOS validates each Tool call as typed data.
- Structured records for characters, world facts, relationships, and a timeline. Deferred: the author found them too complex.
- A capture only from Conversations. Rejected: text that the author writes in the editor would never reach Memory.
- A capture of a Chapter with no tools. Rejected by the author: it can need the text of an earlier Chapter.
- An approval of each background entry. Rejected: ADR 0035 asks for no review of each entry.
- Embeddings for Memory. Rejected: the index and a keyword search are sufficient for some hundreds of entries.
