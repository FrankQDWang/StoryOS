# Remove the Refused Edit Draft and the Inline Proposal

No Web input created a Refused Edit Draft any more, and its retry, discard, and Undo only added proofs and commands. An Inline Proposal (`inline_edit`) added anchor proofs to Acceptance and Author Undo, and a Block Proposal does the same work for the author with no anchor. So Release 1 has neither, and its Proposal kinds are `block_edit` and `reversal`. The editor contract revision did not change, because each stored Local Edit Journal record would then be unreadable.
