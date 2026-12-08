# Let the Agent Grow a Block Proposal over Adjacent Chapter Blocks

A `propose_edit` call could revise one referenced pending candidate or change Chapter blocks, but not both, so an author who selected a passage from a candidate into the next Chapter blocks got no result or had to examine two Proposals. One call can revise the referenced candidate of a pending `block_edit` Proposal and also change Joinable Blocks, and StoryOS then adds those blocks to that Proposal, which gets the bundle policy `atomic`. The author examines one continuous passage as one change, and the Proposal stays one adjacent run of blocks.

## Considered options

- One Decision that changes the Chapter blocks and the candidate as two Proposals. Rejected by the author: the author examines one continuous passage as two changes.
- Growth over each block that the selection covers, also when it is not adjacent. Rejected by the author: a Proposal then has parts that are not adjacent.

## Consequences

- After a growth, the Run can hold more than 8 references, because a Chapter reference that covers joined blocks gives one candidate reference for each joined block. While the Run holds more than 8 references, StoryOS refuses with `steering_reference_limit` each steering input with references that it would otherwise retain.
