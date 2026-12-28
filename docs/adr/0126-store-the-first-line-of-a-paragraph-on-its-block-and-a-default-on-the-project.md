# Store the First Line of a Paragraph on Its Block and a Default on the Project

The author chooses for the book if a paragraph starts indented or flush, and changes one paragraph alone ([#2362](https://github.com/FrankQDWang/StoryOS/issues/2362)). A paragraph Block has an optional `first_line` in the payload of its Revision, and a paragraph with no value follows the default of the Project. Thus a change of the default changes each paragraph that the author did not change alone.

## Considered options

- A value on each paragraph and no default. Rejected: a change of the default then changes each paragraph of the book.
- Only the default. Rejected: the author changes one paragraph alone.
- The default as the value of each new paragraph. Rejected: a later change of the default then does not change it.
- A control that takes the value of a paragraph away. Rejected: the author asked only for indented or flush. The undo of a first-line edit does take it away.

## Consequences

- A Block with no value has no `first_line` key, so each earlier payload keeps its bytes and its digest.
- A new readable export has the profile v2, which writes the indent as two U+3000 characters. It is a new profile, because a profile names one set of bytes, and each v1 export keeps its bytes.
- The model does not read and does not change the first line.
