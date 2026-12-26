# Run the Tests of the Changed Area for a Pull Request

Each pull request ran each test of `make check`: 902 s on 2026-12-26, with the CPU of the machine full, and 39 of 89 such runs from 2026-12-22 failed. The author decided on 2026-12-26 that a pull request runs only the tests of its changed area, that the whole check runs one time before an install on the personal instance, and that a failure runs only the failed files again. This ADR replaces the contents of `make check` and `make check-full` in ADR 0070. The rest of ADR 0070 stays.

## Rules

1. `make check` runs the `make check-fast` steps and the tests of the change since the merge base. Cargo gives the crates that depend on a changed crate, and the module graph of Vitest gives the Web test files that import a changed file. A style sheet, a document, a fixture, or a script has no import, so the files that have its name give its tests. No list in the repository maps a product file to a test file.
2. A changed file that more than 10 Web test files reach is central. It selects no test file by itself. A change that selects no Web test file runs each file that its central files reach. The Check Evidence Line counts the central files, and the executor names the test files that prove their change.
3. A change that this rule cannot place runs the whole check, `make check-full`.
4. When test files fail, each one runs one more time, alone, after the other tests. A file that fails again fails the check. The Check Evidence Line names each file of a second run.
5. The cross review asks for no fix of an order of events that needs two or more coincidences. Such an order is a recorded Limit. A fix that adds a mechanism says what it deletes.

## Why a central file selects nothing

The page imports almost each module, and approximately 100 test files open the whole page. So the module graph selects almost all browser tests for each change of the page (seconds are the sum of the test times):

| Pull request | All browser-source files | Files that the module graph selects | Files of rule 2 |
|---|---|---|---|
| 2663 | 189 files, 1,406 s | 181 files, 1,392 s | 11 files, 152 s |
| 2662 | 186 files, 1,392 s | 181 files, 1,388 s | 14 files, 193 s |
| 2660 | 184 files, 1,333 s | 180 files, 1,329 s | 34 files, 519 s |
| 2625 | 179 files, 1,183 s | 146 files, 1,113 s | 10 files, 70 s |

The median product file is reached by 131 of 189 browser-source files. WALL

## Considered options

- Run each file that the module graph selects. Rejected: it is the time of the whole browser set.
- A list that maps product files to test files. Rejected: a person must keep it correct, and nothing shows that it is wrong.
- A result cache by input fingerprint. Rejected, as in ADR 0070.
- A second run of the whole tier after a failure. Rejected: 12 of the 39 failed runs were on commits that later passed with no change.

## Consequences

- A fault in a central file that only an unchanged test finds, and a fault of the wire contract that only an HTTP test finds after a change of only Rust files, show at the whole check before the install.
- `make check-full` now has each test. The earlier tier between the two, with no journeys and no drills, is removed.
- A Rust test that fails runs again by its name, because a Rust test file is not a unit of `cargo test`. A lane that is not a test file, for example a drill or a build, has no second run.
