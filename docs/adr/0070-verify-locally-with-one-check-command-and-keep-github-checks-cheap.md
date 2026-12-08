# Verify Locally With One Check Command and Keep GitHub Checks Cheap

The GitHub plan of StoryOS is free and its runner is slow, and the author will not rent a server or host a runner, so the product checks run on the author's machine. One command in three tiers, `make check-fast`, `make check`, and `make check-full`, runs the checks and prints one Check Evidence Line, and the required GitHub check `verify` runs only `make check-fast`. At the merge gate, a Check Evidence Line of `make check` or `make check-full` that names the pull request head is the only record of the local run, because it binds the result to a tree without a layer of input fingerprints, result caches, and run records.

## Considered options

- Run the product tests on GitHub. Rejected: the free runner is slow, and a PostgreSQL job for the full suite exceeds its budget.
- Keep the Python layer of input fingerprints, result caches, and candidate admission, and an observation stack of the check cost. Rejected: they had approximately 20,000 lines, and the observation stack recorded no run after 2026-10-06. The layer defended against an agent that reuses a stale result, and the Check Evidence Line gives the same binding to a tree.
- Remove the Codex review with its tooling. Rejected: the author finds the review useful, and only its tooling was heavy.
- One review of the full diff of the aggregate pull request. Rejected: no round of the three on the 56,567 added lines of the Stage 7 aggregate passed on the two axes, so the coordinator reviews the integration branch in batches that one round can read.
- Let round 2 and round 3 sweep the full diff again. Rejected: each round found new items on lines that did not change, and only the limit of three rounds ended the review.

## Consequences

- The GitHub check runs no tooling self-test and no tracker API call. Clippy stays in it only while the run stays under 10 minutes with the Actions cache.
- The recipe of a check tier does not call Make a second time and does not remove environment variables.
- `docs/agents/delivery.md` is the one document of the delivery rules, and it has at most 3,500 words.
- A batch round is a pull request from the tip of the integration branch into the branch `<integration branch>-reviewed`, with a `Closes #<issue>` line for each ticket of the batch. That branch is at first the base of the integration branch, and after each round the coordinator moves it to the reviewed tip.
- The reviewer of a batch round is `make review` when Claude Code implemented each ticket of the batch, and the separate read-only Claude Code session when Codex implemented one of them. A fix pull request of a batch finding has its own review, and its fix issue is not a ticket of a later batch.
