# Review Each Pull Request with One Cross Review That the Coordinator Runs

The executor ran the Codex review of ADR 0070, as many as three Codex rounds on each pull request, and the author found that the rounds need too much time ([#2258](https://github.com/FrankQDWang/StoryOS/issues/2258)). From 2026-12-14, a pull request gets one cross review that the coordinator runs: a Claude subagent on Opus 5.5 at effort high, a headless Codex run with `gpt-6.3-astra` at effort xhigh, and a headless Antigravity run with Gemini 4 Neon at effort high read the ticket and the diff at the same time, with the question "Is it a well and clean implementation?". The coordinator puts the findings together, decides which are real, gives one list to the executor, and examines the fixes, and there is no second review.

## Considered options

- Keep the Codex review rounds of ADR 0070. Replaced: this ADR replaces the decision "Codex review" of ADR 0070, for the reason in the paragraph above.
- A second review of the fixes. Rejected: the coordinator examines each fix against its finding, and a second review brings back the time of the rounds.

## Consequences

- The executor runs no review. It sends the coordinator one line with the head of the pull request and ends its turn.
- When Antigravity has no quota, the two other reviewers are the review.
- The merge gate needs the acceptance comment of the coordinator that names the head. An aggregate pull request needs one cross review of each batch of the integration branch, and a merged fix of each finding that the coordinator decided to fix.
- `make review`, its scripts and tests, and the review prompt document are removed. `docs/agents/delivery.md` gives the prompt and the command lines of the reviewers.
