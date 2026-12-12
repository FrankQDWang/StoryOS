# Let a Proposal Operation Remove Its Block

A Proposal could change only the text of a Block, and the Host refused an empty candidate text. Thus the writing assistant could not remove a paragraph. On the real model, 0 of 5 Runs did a request that removes a paragraph ([The Model Fails to Propose a Replacement of Two Paragraphs in One Run](https://github.com/FrankQDWang/StoryOS/issues/1980)). In each Run, the model gave the exact empty `candidate_text` to the Block that had to go.

Now a `propose_edit` change of a Chapter block with the exact empty candidate text opens a removal Operation of that Block. Its Acceptance removes the Block from the Chapter in the same command, Revision, and Receipt, as the right Block of a Block Join leaves. A Chapter has one Block or more, so when no Block of the Chapter stays, its first Block stays with empty text. The model gives this form with no instruction, so a second form for one fact is not necessary. A removal is one more kind of the same Proposal Operation: it reserves its Block, the author decides it alone, and Author Undo restores the Chapter while the Chapter Head is the Revision of the Acceptance.

## Considered options

- A parameter `remove` in `propose_edit`. Not selected: the model gives the empty text by itself, and a second form for one fact is one more rule.
- One decision for the complete Proposal when it has a removal. Not selected: it is a second decision rule, and the author can want the removal without the other changes.
- A Reversal Proposal that adds the removed Block again. Not selected: it needs an insert Operation. Thus after a later Head move Author Undo of an Acceptance with a removal is unavailable, as for a split that added Blocks (ADR 0106), and the removed text stays only in the earlier Authoritative Revision.

## Consequences

- The empty text of a pending candidate stays the refusal `empty_candidate`: a revision of a candidate does not change the kind of its Operation, so the model cannot remove a paragraph while that paragraph has an unresolved suggestion. A removal Operation has no candidate: the Server does not take it as the target of a candidate edit, and a reference to it in a request is a candidate that is no more unresolved, so no Run revises it. A candidate that the author edited until it is empty, and a candidate of only line feeds, stay replacements, and their Acceptance keeps the Block with empty text.
- The text of `propose_edit` and of the Host instructions changes, so the Agent Plan mapping becomes `storyos.volcengine-agent-plan.responses.create.v19` on the new head Model Registration `018f0000-0000-7001-8000-00000000fa34`. The code removes `fa33` and the mapping `v18` in the same change, an exception to ADR 0097 as in ADR 0110 and ADR 0111, because a kept `v18` makes the text of `propose_edit` depend on the mapping. Thus the installation does the check of ADR 0097 before the upgrade: a read shows that no Run that can continue (queued, paused, or working) exists on the instance.
