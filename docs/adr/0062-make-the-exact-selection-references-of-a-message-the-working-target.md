# Make the Exact Selection References of a Message the Working Target

A request worked on the Current Chapter, and a click in a pending Proposal candidate made that candidate the Working Target by the caret, which the author did not ask for and which went stale after a resolve. The author adds exact text ranges of Chapter text or of a pending candidate to a message or a steering input, and these Selection References with the Current Chapter are the Working Target of the Run. Since ADR 0117, a reference is context only: it does not choose the Blocks that the model can change, and the section `Target blocks` of the request lists only the Blocks of the Current Chapter. The model must get the exact selected text, so a reference holds an exact range and not only paragraphs, and the Host reads that text from the base Revision or the candidate revision and not from the client.

## Considered options

- A reference mode, "modify" or "reference". Rejected by the author: the author instruction tells the intent, and the model decides if it changes the referenced text or only uses it.
- Paragraph references with no character offsets. Rejected by the author: the model must get the exact selected text and range.
- The client sends the selected text. Rejected: the Host reads exact text only from a versioned source.
- A mechanical check that a change keeps the text outside a reference. Rejected: a change replaces all of a block, and the author examines the Proposal and decides.
- The caret position as model input. Not done: it needs a second contract field, a drift binding, and its own Host instructions.
