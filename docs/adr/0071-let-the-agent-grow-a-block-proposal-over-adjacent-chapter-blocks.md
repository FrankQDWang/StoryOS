# Let the Agent Grow a Block Proposal over Adjacent Chapter Blocks

An author who selects a passage from a candidate into the next Chapter blocks wants one change of that passage. When one `propose_edit` call gives a new version of a referenced candidate and also changes Joinable Blocks, StoryOS adds those blocks to the Proposal of the candidate, which gets the bundle policy `atomic`. The author examines one continuous passage as one change, and the Proposal stays one adjacent run of blocks.

## Considered options

- One Decision that changes the Chapter blocks and the candidate as two Proposals. Rejected by the author: the author examines one continuous passage as two changes.
- Growth over each block that the selection covers, also when it is not adjacent. Rejected by the author: a Proposal then has parts that are not adjacent. Such a block opens in a Proposal of its own ([ADR 0117](0117-let-propose-edit-change-each-block-of-each-chapter-that-the-run-got.md)).

## Consequences

- After a growth, the Run can hold more than 8 references, because a Chapter reference that covers joined blocks gives one candidate reference for each joined block.
