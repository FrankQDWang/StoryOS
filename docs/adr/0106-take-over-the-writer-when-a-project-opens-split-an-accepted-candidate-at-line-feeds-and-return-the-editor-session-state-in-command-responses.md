# Split an Accepted Candidate at Line Feeds, and Return the Editor Session State in Command Responses

The model tool `propose_edit` gives the complete new text of one block, so an accepted continuation of more than one paragraph became one block with line feeds, and after each Author Edit and Acceptance the client read the Editor Session again before the editor was ready on the new base. At the Acceptance the Server splits the candidate text at its line feeds in the same command, Revision, and Receipt: the first part that is not empty stays in the target block, and each next part that is not empty becomes a new paragraph block after it. The response of an Apply Author Edit or an Accept Proposal that moves the base of the Editor Session carries the state of that Editor Session after the command, so the client does not read it again.

## Considered options

- A split by the client after the Acceptance. Not selected: it is a second Author Action, so the first Author Undo removes only the split.
- A model tool form with several paragraphs or an insert change. Not selected: it needs a new Operation kind and changes of reservation, validation, Acceptance, Author Undo, and display.

## Consequences

- An exact retry returns the body of the first response with no Editor Session state, an exception to the rule that an exact retry returns the body of the first response. The state is a read after the command, and the base Snapshot of an Editor Session is one row that each base move changes, so the Server cannot make the state of the first run again.
