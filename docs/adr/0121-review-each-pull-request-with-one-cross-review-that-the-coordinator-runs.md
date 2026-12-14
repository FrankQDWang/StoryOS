# Review Each Pull Request with One Cross Review That the Coordinator Runs

The executor ran the Codex review of ADR 0070, as many as three Codex rounds on each pull request, and the author found that the rounds need too much time ([#2258](https://github.com/FrankQDWang/StoryOS/issues/2258)). From 2026-12-14, a pull request gets one cross review of three read-only reviewers that the coordinator runs, and there is no second review. The coordinator puts the findings together, decides which are real, gives them to the executor, and examines the fixes.

## Considered options

- Keep the Codex review rounds of ADR 0070. Replaced: this ADR replaces three parts of ADR 0070, for the reason in the paragraph above. They are the option that rejected the removal of the Codex review, the option about round 2 and round 3, and the consequence that named `make review` as the reviewer of a batch round.
- A second review of the fixes. Rejected: the coordinator examines each fix against its finding, and a second review brings back the time of the rounds.

## Consequences

- The three reviewers are a Claude subagent on Opus 5.5 at effort high, a headless Codex run with `gpt-6.3-astra` at effort xhigh, and a headless Antigravity run with Gemini 4 Neon at effort high. Each reviewer gets the ticket, the diff, and the question "Is it a well and clean implementation?".
- The executor runs no review. It sends the coordinator one line with the head of the pull request and ends its turn.
- When Antigravity has no quota, the two other reviewers are the review.
- The merge gate needs the acceptance comment of the coordinator that names the head. An aggregate pull request needs one cross review of each batch of the integration branch, and a merged fix of each finding that the coordinator decided to fix.
- `make review`, its scripts and tests, and the review prompt document are removed. `docs/agents/delivery.md` gives the prompt and the command lines of the reviewers.
