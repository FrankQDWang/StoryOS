# Remove the Refused Edit Draft and the Inline Proposal

After the First Owner Part decision, no Web input creates a Refused Edit Draft, and its retry, discard, expansion, and Undo paths only add proofs, commands, and Undo kinds. An Inline Proposal (`inline_edit`) added anchor proofs to Acceptance, Replan, Author Edit, and Author Undo, and a Block Proposal does the same work for the author with no anchor. Release 1 has no Refused Edit Draft and no Inline Proposal, and its Proposal kinds are `block_edit` and `reversal`.

## Considered options

- Change the editor contract revision. Rejected: each stored Local Edit Journal record then becomes unreadable.

## Consequences

- The primary Stage 3 evidence of `S3-EVD-003` is `open-block-proposal-http.integration.test.ts`, and `acceptance-refusal-http.integration.test.ts` supports it for the conflict and the restart.
- The primary Stage 4 evidence of `S4-REQ-005` is the production host journey (`production-host.integration.test.ts`).
