# Remove the Refused Edit Draft and the Inline Proposal

After the First Owner Part decision, the Web editor sends no `mixed` Author Edit, so no Web input creates a Refused Edit Draft, and its retry, discard, expansion, and Undo paths only add proofs, commands, and Undo kinds. An Inline Proposal (`inline_edit`) added anchor proofs to Acceptance, Replan, Author Edit, and Author Undo, and a Block Proposal does the same work for the author with no anchor. Release 1 has no Refused Edit Draft and no Inline Proposal, and its Proposal kinds are `block_edit` and `reversal`.

## Considered options

- Change the editor contract revision. Rejected: each stored Local Edit Journal record then becomes unreadable.
