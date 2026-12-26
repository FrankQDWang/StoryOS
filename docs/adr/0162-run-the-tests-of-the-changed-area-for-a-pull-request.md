# Run the Tests of the Changed Area for a Pull Request

Each pull request ran each test of `make check`: 902 s on 2026-12-26, with the CPU of the machine full, and 39 of 89 such runs from 2026-12-22 failed. The author decided on 2026-12-26 that a pull request runs only the tests of its changed area, that the whole check runs one time before an install on the personal instance, and that a failure runs only the failed files again. This ADR replaces the contents of `make check` and `make check-full` in ADR 0070. The rest of ADR 0070 stays.

## Rules

1. `make check` runs the `make check-fast` steps and the tests of the change since the merge base. Cargo gives the crates that depend on a changed crate, and the module graph of Vitest gives the Web test files that import a changed file. A changed self-test of the check tools runs itself. A document runs the tests of the files that read it. A generated file has the place of its source, a crate in the same change, because `storyos-contracts -- check` and a test of the store fail when the two differ. The text of a file gives no other relation: a script that a comment names is not a script that a test runs. No list in the repository maps a product file to a test file.
2. A flow test is a Web test that opens the whole page, an HTTP test of the packaged Server, or an exact-dist journey. The page root `stage1-view.tsx` in the module graph of a test marks the first kind. A flow test runs only when its file changed or when the executor names it in `TESTS`. Each other Web test is focused: it also runs when it reaches a changed file.
3. A changed Web file that no test of the run reaches does not stop the check and does not add tests. The Check Evidence Line counts these files, and the output names them. The line comes after the review, so the acceptance comment of the coordinator reads it: for each such file, the comment names the flow tests that the executor named, or the reason for none. Without that, the pull request does not merge.
4. A change that these rules cannot place runs each test, as `make check-full`: a script, the `Makefile`, a workflow, a fixture, a lockfile, or a configuration of Vite or Vitest.
5. When test files fail, each one runs one more time, alone, after the other tests. A file that fails again fails the check. The Check Evidence Line names each file of a second run.
6. The cross review asks for no fix of an order of events that needs two or more coincidences. Such an order is a recorded Limit. A fix that adds a mechanism says what it deletes.

## Why the tests are split by kind

The page root imports almost each module. On 2026-12-26, 103 browser-source files with 1,225 s of tests opened the whole page, and the 86 focused files had 181 s. So the module graph alone selects almost all browser tests for each change of the page. Seconds are the sum of the test times in the reports of `target/check/`, and `scripts/web-test-graph.mjs` prints the graph:

| Pull request | All browser-source files | The module graph alone | Focused | Changed test files |
|---|---|---|---|---|
| 2663 | 189 files, 1,406 s | 181 files, 1,392 s | 77 files, 164 s | 8 files, 112 s |
| 2662 | 186 files, 1,392 s | 181 files, 1,388 s | 79 files, 174 s | 13 files, 192 s |
| 2660 | 184 files, 1,333 s | 180 files, 1,329 s | 65 files, 86 s | 33 files, 519 s |
| 2625 | 179 files, 1,183 s | 146 files, 1,113 s | 47 files, 73 s | 10 files, 70 s |

Measured wall times without the `make check-fast` steps, in two browser lanes: 951 s for the 181 files of the module graph of 2663, and 150 s for its 85 files of these rules. Pull request 2617, which changes only the store, took 346 s.

## Considered options

- Run each file that the module graph selects. Rejected: it is the time of the whole browser set.
- Let a product file that many test files reach select no test. Rejected: almost each product file is such a file, so a change would not run its own focused tests, and the count is a tuned number.
- A list that maps product files to test files. Rejected: a person must keep it correct, and nothing shows that it is wrong.
- Give a file to each test that has its name in its text. Rejected: a comment that names `scripts/dev-postgres.sh` gave this script a self-test that does not run it, and the check passed.
- A result cache by input fingerprint. Rejected, as in ADR 0070.
- A second run of the whole tier after a failure. Rejected: 12 of the 39 failed runs were on commits that later passed with no change.

## Consequences

- A Rust change runs the 977 tests that need no database for all crates, because they take approximately 8 s. With `-p`, Cargo compiled the dependencies again for 113 s, because each set of crates selects other features. Only a change of the store or of a crate below it runs the tests with PostgreSQL. No release package is built, unless an HTTP test or a journey runs.
- A fault that only an unchanged flow test finds shows at the whole check before the install, also a fault of the wire contract after a change of only Rust files. The author accepts this price.
- Of the 80 merges into `main` before 2026-12-27, 7 run each test by these rules, with the crates and the module graph of that day. When each generated file runs each test, the number is 19.
- After a failed whole check, `make check` of the fix and the failed tests are sufficient. The whole check runs again only when the fix has a file with no place, for example a script. Thus the installed commit can be later than the commit of the whole check. The author accepts this.
- `make check-full` now has each test. The earlier tier between the two, with no journeys and no drills, is removed.
- A Rust test that fails runs again by its name, because a Rust test file is not a unit of `cargo test`. A lane that is not a test file, for example a drill or a build, has no second run.
