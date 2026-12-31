# Keep the Replacement Suggestion of the Assistant as Its Stored Call

A new name of a character changes hundreds of places, and a Proposal for each paragraph makes the author decide hundreds of times. The author decided that the assistant gives one card for the whole manuscript, and that one press replaces ([#2744](https://github.com/FrankQDWang/StoryOS/issues/2744)).

The suggestion is the settled `propose_replacement` call. Its record on the Model Attempt has the pairs, the result for each place of a name with doubt, and the digest of the text that each result is for. The Domain Receipts that name the call are the decisions of the author. So the state of the card has no second copy.

The press is the command `replaceAllMatches` ([ADR 0169](0169-let-the-author-replace-each-match-of-the-manuscript-at-once.md)), and it finds the matches in the text of its time. A result for a paragraph holds only for the exact text that it was given for. In each other text the author decides.

## Considered options

- A Proposal with one Operation for the whole manuscript. Rejected: a Proposal has a Chapter, a Block, and a reservation. Each reader of Proposals, for example the search and the statistics, then has to leave this one out.
- A list of the places of a name without doubt. Rejected: it is long, and it misses a paragraph that the author writes before the press.

## Consequences

- No paragraph is reserved: the author writes on while the card waits.
- One Run makes one Proposal or one replacement suggestion.
