# Keep the Text of the Author at the Start of an Edited Part of a Character File

[ADR 0132](0132-let-the-author-change-the-title-and-the-text-of-a-memory-entry-with-a-command.md) let no command edit a character entry, because the page showed the two parts of a file as one text. The page now shows them apart, so `updateMemoryEntry` changes one part.

An edited part keeps its class ([ADR 0101](0101-deliver-stage-11-with-a-character-file-in-agent-memory-character-intents-as-context-and-a-character-section-of-the-settings-page.md)). The text of the author is its fixed start, and the Host puts the new facts of a pass after it. Thus a corrected text stays, and the file still follows the manuscript. A read of the part gives the two texts apart, so only the words of the author have the rank of the author.

A new name is the name of the two parts in one command, and no pass changes it.

The Character Intent stays until the next pass: one corrected sentence seldom changes what the character wants.

## Considered options

- An edited part becomes a part of the author. Rejected: a character then has two such parts, and no intent.
- A lock of the edited part. Rejected: one corrected sentence would stop the file of the character.
- A mark on the complete edited part. Rejected: a fact from the manuscript would have the rank of the author.

## Consequences

- The two texts share the 4000 characters of a part.
- A delete mark does not apply to a name that the author gave to another part later.
