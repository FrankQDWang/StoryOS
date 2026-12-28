# Verify Locally With One Check Command and Keep GitHub Checks Cheap

The free GitHub runner is slow, so the product checks run on the machine of the author. One command in three tiers prints one Check Evidence Line, and the GitHub check `verify` runs only `make check-fast`.

`make check` ran each test, took 902 s, and failed 39 of 89 times. The author decided on 2026-12-26 that it runs only the tests of the changed area, that `make check-full` runs each test one time before an install, and that a failure runs only the failed files again. The author accepts that a fault can then show only before the install, and not in the pull request.

## Considered options

- Input fingerprints and a result cache. Rejected: that layer had approximately 20,000 lines.
- Each test file that the module graph selects. Rejected: the page root imports almost each module, so this is the whole browser set.
- A list that maps product files to test files. Rejected: a person must keep it correct, and nothing shows that it is wrong.
- A second run of the whole tier after a failure. Rejected: 12 of the 39 failed runs were on commits that later passed with no change.

## Consequences

- `docs/agents/delivery.md` is the one document of the delivery rules, and it has at most 3,500 words.
- Clippy stays in `make check-fast` only while the GitHub check needs under 10 minutes.
