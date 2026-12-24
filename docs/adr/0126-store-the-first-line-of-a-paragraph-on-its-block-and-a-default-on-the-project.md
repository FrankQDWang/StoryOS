# Store the First Line of a Paragraph on Its Block and a Default on the Project

The author chooses for the book if a paragraph starts indented or flush, and changes one paragraph alone ([#2362](https://github.com/FrankQDWang/StoryOS/issues/2362)). A paragraph Block has an optional `first_line`: `indented` or `flush`. With no value, the paragraph follows `projects.paragraph_first_line`, which is `indented` for each Project of before this decision and for each new Project, as the page showed each paragraph before. The Author Edit primitive `set_first_line` sets the value of one paragraph, and `updateProject` changes the default.

## Considered options

- Store the value on each paragraph and no default. Rejected: a change of the default then changes each paragraph of the book, and a new paragraph has no value to copy.
- Store only the default. Rejected: the author changes one paragraph alone.
- Give each paragraph the value of the default when the author makes it. Rejected: a later change of the default then does not change the paragraphs that follow it.
- Put the value in the kind of the Block, as a kind with data. Rejected: each read and each match of the kind changes, and the stored kind is a plain text.
- Keep the value in the `manuscript_blocks` rows. Rejected: those rows keep only the identity of a Block, and a Revision keeps its kind and text in its payload. The value is part of the Revision, so it is in the payload.
- Clear the value back to "follow the default" with the primitive. Rejected: the author asked for indented or flush, and a paragraph that the author changed alone does not follow the default. This holds for a control of the author. The undo of a first-line edit does clear the value: `set_first_line` with no `first_line` gives the paragraph the value from before ([#2586](https://github.com/FrankQDWang/StoryOS/issues/2586)).

## Consequences

- A Block with no value has no `first_line` key in the stored payload and on the wire, so each payload of before this decision keeps its bytes and its digest. The wire value can be absent, but it cannot be null.
- A lone paragraph with a value is stored in the versioned payload form, because a lone paragraph with no value is stored as its raw text. A lone paragraph whose text is itself a versioned payload is also stored in the versioned form, so that a read cannot take that text as a payload (`stored_chapter_payload`, #2389).
- A small heading has no first line. The primitive refuses a small heading and an unknown Block with `invalid_selection`, and an open candidate on the Block gives `proposal_head_present`, as for `retype_block`. The same value gives `content_unchanged`.
- An edit of the text and a move keep the value. A split keeps it on the first part, and the new Block has none. A join keeps the value of the Block that stays. A change to a small heading removes it, and a change back gives none.
- An Acceptance keeps the value of the Block that it changes, and each new Block of its candidate has none. A Reversal changes only the text of Blocks that stay, so they keep their value. Author Undo copies the earlier payload, so it gives the earlier value back, and the first-line edit is one Undo step.
- `getProject` gives the default. A Command-response Project does not have it, because the stored responses of earlier commands have three fields.
- A change of the default is outside Author Undo, as each `updateProject` is ([ADR 0120](0120-archive-a-project-with-a-flag-and-delete-it-with-all-its-rows-in-one-transaction.md)).
- The model does not read and does not change the first line: the Chapter reads of the model keep only the identity and the text of a Block.
- The readable export writes the value into a new profile ([ADR 0127](0127-write-the-first-line-of-each-paragraph-into-a-new-readable-export-profile.md)).
- In the catch-up of a tab with an earlier base ([ADR 0107](0107-let-each-tab-of-a-project-write-and-remove-the-project-writer-lock.md)), the first line is a field of its own. A change of only the first line is not a change of the Block: the Block keeps the current text and kind and takes the first line of the tab. A changed Block that goes in again with a new ID keeps its first line. When the tab took the value of the base away, with an undo or with a change to a small heading and back, the Block has no value.
- An Arriving Chapter ([ADR 0105](0105-let-the-author-type-in-a-selected-chapter-before-the-chapter-switch-settles-and-hold-that-input-in-the-tab.md)) accepts a first-line edit, and its hand-over carries it. Thus Backspace at the start of a paragraph that shows indented makes it flush there too, and the next Backspace joins. When the hand-over fails, a first-line edit in it is lost: the notice shows the text of the Arriving Chapter, and the text has no first line.
- A Block that an open candidate stopped gets the text and the first line of the base. A change of only its first line is lost, because a notice keeps text and a first line has no text.
