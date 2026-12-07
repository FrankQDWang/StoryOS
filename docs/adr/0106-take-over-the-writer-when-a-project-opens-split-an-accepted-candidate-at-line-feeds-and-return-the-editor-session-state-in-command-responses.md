# Take Over the Writer When a Project Opens, Split an Accepted Candidate at Line Feeds, and Return the Editor Session State in Command Responses

The author decided this on 2026-11-27 in conversation. The coordinator used the personal instance as an author does and listed the problems. The author said "先修 1–3 组" (fix groups 1 to 3 first: the editor that does not accept input, the paragraphs of an accepted suggestion, and the steps in series). Then the author selected the recommended option of each of three questions. [Edit at Once and Wait Less: Takeover at Open, Paragraphs of an Accepted Suggestion, Fewer Steps](https://github.com/FrankQDWang/StoryOS/issues/1932) is the parent of the work.

## Context

Measured on the personal instance at `main` `54525595` from the browser of the author, where one request needs about 0.3 s to 0.5 s:

- **A new tab is read-only.** Each new tab of a Project opens a new Editor Session. The Server gives it `writer: read_only` with the reason `secondary_session`, also when the earlier tab is closed. The editor accepts no input and shows no reason. The author must find the button `接管写作`. The takeover then needs 3.0 s and opens the Current Chapter, not the Chapter on the screen.
- **An accepted suggestion of more than one paragraph is one block.** The model tool `propose_edit` gives the complete new text of one block. To continue a Chapter, the model puts the old text and the new paragraphs into one candidate with a line feed between the paragraphs. The Acceptance writes the candidate as the text of that one block (`accept_proposal_facts.rs`, `RevisionMembers::CopyFrom`). A later Proposal of one sentence shows the whole block again, a selection reference names the whole block, and search positions are hard to read.
- **Steps in series after a command.** After an Author Edit, an Acceptance, and a takeover, the client reads the Editor Session or opens the Project again before the editor is ready on the new base. A save needs 2.3 s to 3.5 s, an Acceptance 3.0 s, and a takeover 3.0 s.

[ADR 0017](0017-adopt-tiptap-for-production-block-replacement.md) permits a line feed in a block: Shift-Enter adds one. [ADR 0064](0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md) says that the candidate text replaces the text of its target block.

## Decision

### 2. Split an accepted candidate at line feeds

- When the Server applies an Acceptance, each line feed of the candidate text starts a new block. The first part keeps the identity and the type of the target block. Each next part is a new paragraph block with a new Block identity, in order, after it. A line feed of the block text outside the candidate stays a line feed.
- An empty part, from two line feeds together or from a line feed at the start or at the end of the candidate, makes no block.
- The split is a part of the Acceptance: one command, one Revision, one Receipt. Author Undo of the Acceptance restores the earlier Revision and its members, and the Block identity restoration rule applies.
- The candidate on the screen before the decision does not change: it is one candidate of one target block.
- A draft reference to a later part becomes a Chapter text reference when the editor shows the accepted Revision. When the editor shows another Revision first (not the Revision before the acceptance), or the client cannot read the new Proposal state, the reference leaves with no sentence, as for deleted text (ADR 0062). The composer does not send a reference that waits for the new blocks.
- The text of an existing Chapter does not change. A block that already has a line feed keeps it.
- This replaces the sentence of ADR 0064 "The candidate text replaces all text of that Block" for a candidate with a line feed: the candidate text replaces the text of the target block, and the line feeds of the candidate split it. The other rules of ADR 0064 do not change.

### 3. Return the Editor Session state in command responses

- The responses of the commands Apply Author Edit and Accept Proposal carry the state of the Editor Session after the command: the same fields that a read of the Editor Session gives the tab for the next input (the base Snapshot identity, the base Revision, and the Author Undo frontier). The client uses them and does not read the Editor Session again after the command.
- The response form of each of these commands gets a new version. The client reads the state from the response only when the response has it. When a response has no state, the client reads the Editor Session, as before this section.
- An exact retry returns the acknowledgement and the body of the first response with no Editor Session state. The state is a read after the command, and it is not a part of the acknowledgement. The base Snapshot of an Editor Session is one row that each base move changes, so the Server cannot make the state of the first run again. This is an exception to the replay rule of [ADR 0075](0075-prove-each-behavior-at-one-behavior-owner.md) for this one field.
- Each check stays: the Command Challenge before each command, its rate classes, the idempotency rules, the Revision compare of an Author Edit, and the head compares of Acceptance. A read that protects another tab or another User stays.

## Consequences

- A soft line break in a candidate of the model becomes a new paragraph at the Acceptance.
- A save and an Acceptance each need one step in series less. The wire forms of two commands change. The OpenAPI contract and the generated client change with them.

## Considered options

- **A new model tool form with several paragraphs or an insert change.** Not selected: it needs a new Operation kind, and changes of reservation, validation, acceptance, Author Undo, and display.
- **A split by the client after the Acceptance.** Not selected: it is a second Author Action, so the first Author Undo removes only the split, and a failure between the two leaves one block.
- **Remove the Command Challenge before a command.** Not selected: it is a security check.
