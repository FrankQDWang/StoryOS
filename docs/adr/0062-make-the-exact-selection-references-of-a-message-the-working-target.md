# Make the Exact Selection References of a Message the Working Target

A click in a candidate made it the Working Target by the caret, which the author did not ask for and which became stale after a decision. Now the author adds exact text ranges of a Chapter or of a candidate to a message, and these Selection References with the Current Chapter are the Working Target. The Host reads the text of a reference from its stored Revision and not from the client. A reference is context: it does not limit which Blocks the model can change, and a new version of a candidate needs no reference ([ADR 0117](0117-let-propose-edit-change-each-block-of-each-chapter-that-the-run-got.md)).

## Considered options

- A mode of a reference, "modify" or "reference". Rejected by the author: the instruction of the author tells the intent.
- References to paragraphs with no offsets. Rejected by the author: the model must get the exact selected text.
- A check that a change keeps the text outside a reference. Rejected: the author examines the Proposal and decides.
- The caret position as model input. Rejected: the caret is only for the typing of the author ([ADR 0178](0178-let-the-model-read-the-whole-manuscript-and-choose-where-it-writes.md)).
