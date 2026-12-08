# Remove Streamed Proposal Generation

Only the fixed test message "Stream this passage:" of the reply form fake started a streamed Proposal generation, the Web Client called neither command that continued or completed a paused generation, and the Host Tool `propose_edit` opens a Proposal with no stream. The author decided on 2026-11-13 to remove the streamed open, the pause of a generation by an Author Edit, and the commands `continueProposalGeneration` and `completeReadyPartialProposal`, so a Proposal opens complete with the generation `ready`. The generation axis stays, because the revision of a candidate and the Proposal Growth (ADR 0071) still write one generation batch, and its removal is a separate decision.

## Considered options

- Keep the commands and the streamed path for a later stream design. Rejected by the author: no product path starts it, and a later design that shows an edit while the model writes it starts from the argument stream of `propose_edit`.
