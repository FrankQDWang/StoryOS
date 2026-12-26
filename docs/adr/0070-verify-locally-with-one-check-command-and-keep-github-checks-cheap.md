# Verify Locally With One Check Command and Keep GitHub Checks Cheap

The GitHub plan of StoryOS is free and its runner is slow, and the author will not rent a server or host a runner, so the product checks run on the author's machine. One command in three tiers, `make check-fast`, `make check`, and `make check-full`, runs the checks and prints one Check Evidence Line, and the required GitHub check `verify` runs only `make check-fast`. At the merge gate, a Check Evidence Line of `make check` or `make check-full` that names the pull request head or its tree is the only record of the local run, because it binds the result to a tree without a layer of input fingerprints, result caches, and run records. [ADR 0162](0162-run-the-tests-of-the-changed-area-for-a-pull-request.md) replaces the contents of `make check` and `make check-full`.

## Considered options

- Run the product tests on GitHub. Rejected: the free runner is slow, and a PostgreSQL job for the full suite exceeds its budget.
- Keep the Python layer of input fingerprints, result caches, and candidate admission, and an observation stack of the check cost. Rejected: they had approximately 20,000 lines, and the observation stack recorded no run after 2026-10-06. The layer defended against an agent that reuses a stale result, and the Check Evidence Line gives the same binding to a tree.
- One review of the full diff of the aggregate pull request. Rejected: no Codex review of the 56,567 added lines of the Stage 7 aggregate passed, so the coordinator reviews the integration branch in batches that one review can read.

## Consequences

- The GitHub check runs no tooling self-test and no tracker API call. Clippy stays in it only while the run stays under 10 minutes with the Actions cache.
- The recipe of a check tier does not call Make a second time and does not remove environment variables.
- `docs/agents/delivery.md` is the one document of the delivery rules, and it has at most 3,500 words.
- A batch review is a pull request from the tip of the integration branch into the branch `<integration branch>-reviewed`, with a `Closes #<issue>` line for each ticket of the batch. That branch is at first the base of the integration branch, and after each batch review the coordinator moves it to the reviewed tip.
- A fix pull request of a batch finding has its own review, and its fix issue is not a ticket of a later batch.
