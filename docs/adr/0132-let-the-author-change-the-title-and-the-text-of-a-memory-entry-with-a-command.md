# Let the Author Change the Title and the Text of a Memory Entry With a Command

ADR 0094 deferred a direct edit of a Memory Entry, because the author could correct an entry in a Conversation. The memory page of the UI standards edits an entry in place, so the author needs a change that does not go through a Run. The command `updateMemoryEntry` (`PUT /api/v1/projects/{project_id}/memory-entries/{memory_entry_id}`) gives the title, the text, and the version that the page showed.

An applied change writes the next version of the entry with the new title and text, the origin `author_request`, the cause `author_edit` with its Domain Receipt, and no conflict flag, and it moves the Memory revision of the Project. It is the change of `write_memory` with the author as the writer, so its rules apply: the limits of a title and a text, one line for a title, a text that is not empty, one entry for each type and title, and the bound of the Memory Index. When the text changes, the description is the start of the new text: each run of white space becomes one space, and the description stops at its limit. When only the title changes, the description stays. The new version keeps the source references of the version that it replaces, so the source of the entry stays on the settings card and background work copies it forward. The same title and text give no effect and write no version, also when the Memory Index is above its limit: the check comes after the rules of the title and the text and before the room of the Index. White space at the two ends of the title does not count, as in `write_memory`, and each character of the text counts.

The command takes the canonical form of the entry identity of the path, as `deleteMemoryEntry`, and a title or a text with U+0000 is refused as `memory_entry_invalid` before Admission, because PostgreSQL cannot keep that character. A version that is not the last one gives `entry_changed`, and a deleted entry gives `entry_deleted`, so the page can tell the author which case it is. A character entry is refused before Admission with `memory_entry_character`: its text comes in two parts, the part of the author and the part of the background work (ADR 0101), and the page does not edit them. An entry of no version or of another Project is unavailable, and each other refusal has a closed problem code of the contract (`UpdateMemoryEntryRefusalCode`): the label of the refusal of `write_memory`, or `memory_entry_character`. No refusal writes a Receipt, as the refusal of `deleteMemoryEntry`.

The command settles through the command sequence with the profile `ActivityOnly` and the Activity `memory_entry_changed`. Its declared Author Undo Disposition (ADR 0076) is `NoAuthorAction`, as the disposition of `deleteMemoryEntry`: Memory is outside Author Undo, so the command writes no Forward Author Action. A change of an entry is not a change of the manuscript, each earlier version of the entry stays, and the page has 取消 before the save. A Run that works at the time of the change reads the new version with `read_memory_entry`, and its pinned Memory Index keeps the old line, by the rule of each changed entry. Background work only flags the entry, because its origin is `author_request`.

Migration 0013 adds the command kind and the Activity kind to the closed lists. It reads each present definition from the catalog and adds only the new kind, so it keeps each change of an earlier migration, and it stops when it does not find its text.

## Considered options

- A Forward Author Action with a Barrier. Rejected: no Author Undo reads Memory, and a Barrier would stop the Undo of the manuscript for a change outside it.
- A change of the description by the author. Rejected: the page has no field for it, and a stale description of a changed text misleads the Memory Index.
- An edit of a character entry. Rejected: the page shows the two parts as one text, and a change of it cannot tell which part the author changed.
- A copy of each changed constraint in the migration. Rejected: a copy drops a change of a later migration of the same constraint, as migration 0003 shows.

## Consequences

- The Project Export Archive keeps the new version with its origin and its cause, as each other version.
- A deleted entry stays deleted: the page cannot bring it back with this command.
- The list read gives the origin `author_edit` when the last version that changed the title or the text came from this command (from its cause), so the page shows 你改过的 also after a reload and after a later flag. The stored origin stays `author_request`.
