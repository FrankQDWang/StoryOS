# Verify Locally With One Check Command and Keep GitHub Checks Cheap

The free GitHub runner is slow, and the author will not rent a server or host a runner, so the product checks run on the machine of the author. One command in three tiers prints one Check Evidence Line, and the GitHub check `verify` runs only `make check-fast`.

`make check` ran each test, took 902 s, and failed 39 of 89 times. The author decided on 2026-12-26 that it runs only the tests of the changed area. A flow test, which opens the whole page or needs the packaged Server, runs only when its file changed or the executor names it. `make check-full` runs each test one time before an install, and a failure runs only the failed files again. The author accepts that a fault can then show only before the install, and not in the pull request.

## Considered options

- Input fingerprints and a result cache. Rejected: it had approximately 20,000 lines.
- Each test file that the module graph selects. Rejected: the page root imports almost each module, so this is the whole browser set.
- A list that maps product files to test files. Rejected: a person must keep it correct.

## Consequences

- `docs/agents/delivery.md` is the one document of the delivery rules, and it has at most 3,500 words.
- Clippy stays in `make check-fast` only while the GitHub check needs under 10 minutes.
