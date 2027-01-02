# Keep Only the Current Model Registrations and Request Mapping in the Code

Each change of a request mapping added a Model Registration, and the code kept 23 of them with 9 mappings, although no database held a Run that named an earlier one. Each later change had to keep all these forms. The code now keeps only the Registrations that a deployment binds, the probe fixture of ADR 0049, and one request mapping of the Agent Plan route. A Run that pinned a removed revision refuses before dispatch.

## Considered options

- Remove the probe path too. Rejected: a later provider version needs the probe before its function calling qualifies (ADR 0049).
- Select the probe fixture with a Cargo feature. Rejected: the test build and the product build then have different lists.

## Consequences

- A superseded Registration stays in the code while a stored Run that can continue names it. A later ticket removes it, with the evidence that no such Run exists. ADR 0110, ADR 0111, ADR 0131, ADR 0172, ADR 0173, ADR 0174, ADR 0177, ADR 0178, and the text changes of [#2783](https://github.com/FrankQDWang/StoryOS/issues/2783), [#2784](https://github.com/FrankQDWang/StoryOS/issues/2784), [#2785](https://github.com/FrankQDWang/StoryOS/issues/2785), [#2786](https://github.com/FrankQDWang/StoryOS/issues/2786), [#2788](https://github.com/FrankQDWang/StoryOS/issues/2788), [#2798](https://github.com/FrankQDWang/StoryOS/issues/2798), [#2800](https://github.com/FrankQDWang/StoryOS/issues/2800), and [#2826](https://github.com/FrankQDWang/StoryOS/issues/2826) are recorded exceptions: they removed it in the same change, and the installation checks before the upgrade that no Run is queued, paused, or working.
- After such an upgrade, a Project stays bound to the removed Registration until its next Run of the author, and its background work waits until then.
