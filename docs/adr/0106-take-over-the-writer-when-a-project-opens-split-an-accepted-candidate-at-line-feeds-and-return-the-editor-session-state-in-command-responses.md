# Split an Accepted Candidate at Line Feeds, and Return the Editor Session State in Command Responses

The model gives the complete new text of one Block, so an accepted text of more than one paragraph became one Block with line feeds. At the Acceptance the Server now splits the candidate at its line feeds in the same Revision and Receipt. The first part stays in the target Block, and each next part becomes a new paragraph after it.

The client also read the Editor Session again after each command that moved its base. The response of such a command now carries the state of the Editor Session, so that read is not necessary.

## Considered options

- A split by the client after the Acceptance. Rejected: it is a second Author Action, so the first Author Undo removes only the split.
- A form of the model tool with several paragraphs. Rejected: it needs a new Operation kind.

## Consequences

- An exact retry gives the first response with no Editor Session state, because the Server cannot make the state of the first run again.
