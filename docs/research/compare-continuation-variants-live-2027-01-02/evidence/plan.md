## Plan of the live run (it waits for `PLAN OK`)

**Purpose:** compare `base`, `scene`, `lookup`, `review`, and `combined` with the same model, reasoning setting, text, place, Revisions, and Memory. The commits are in the body of this pull request. There is one run.

**Size:** the complete size by the decision of the Author: 12 situations × 5 variants × 3 attempts = 180 Runs.

| Situation | Kind | Manuscript |
| --- | --- | --- |
| `key_in_inside_pocket`, `ledger_changes_hands`, `lighthouse_again`, `apprenticeship_already_begun` | ordinary | short |
| `self_contained_scene` | no lookup is necessary | short |
| `rewrite_before_the_reveal` | revision | short |
| `trial_passage` | trial prose | short |
| `recap_open_ends` | recap | short |
| `long_old_promise` | ordinary | 300 Chapters, original text and made Chapters |
| `long_closed_scene` | no lookup is necessary | 300 Chapters, original text and made Chapters |
| `private_continuation` | ordinary | private, 602 Chapters |
| `private_recap` | recap | private, 602 Chapters |

**Expected use.** AFP is the unit of the quota of the Agent Plan: (input + output tokens) × 2.5 / 10,000.

| Part | Runs | Requests | Input tokens | AFP |
| --- | --- | --- | --- | --- |
| One set of a short situation | 5 | about 16 | 160,000 | about 44 |
| One set of a long situation | 5 | about 15 to 20 | 410,000 | about 106 |
| One part: one attempt of each situation, 8 short sets and 4 long ones | 60 | 190 to 230 | 3.0 to 4.7 million | 800 to 1,200 |
| The complete run: three parts | 180 | 570 to 680 | 9.0 to 14.1 million | 2,400 to 3,600 |
| The check of the book | 3 | 3 to 6 | 50,000 | about 13 |

The numbers of a short Run come from the 98 Runs of 2027-01-02. The numbers of a long Run are an estimate with no measurement. So the measurement of step 2 comes first.

**Order**

1. The check of the book: 3 Runs in an empty Project, with web research off and only the title in the request. It shows if the model already knows the book. The answers stay in the private folder.
2. The measurement: `long_old_promise`, attempt 1, with `base` and `combined`: 2 Runs, about 6 requests, 170,000 tokens. Then I examine the texts in the payloads, the use, and the time of a request. These two files stay, and they are a part of the 180 Runs.
3. Three parts. After each part I send the coordinator one line with the Runs, the tokens, and the AFP up to then.
   - Part 1: the sets of attempt 1, 800 to 1,200 AFP (`--attempts 1`).
   - Part 2: the sets of attempt 2, 800 to 1,200 AFP (`--attempts 2`).
   - Part 3: the sets of attempt 3, 800 to 1,200 AFP (`--attempts 3`).

   Part 1 has a pause after the set of `private_continuation`. I examine in its five records that no request had a research Tool. Only then the set of `private_recap` starts.

   The parts run one after the other. The order of the variants turns from set to set. A stop for the quota is possible in each part.
4. `costs`, which names each attempt that has no record or does not compare. Then `sheet`, one time, after the 180 Runs, so the key has each draft. The SHA-256 of the key goes into a comment here before a judgment or a rating.

**Limits of the command.** They count all records of the run, also those of earlier commands and of refused attempts:

| Part | `--max-requests` | `--max-tokens` |
| --- | --- | --- |
| 1 | 260 | 4,800,000 |
| 2 | 480 | 9,600,000 |
| 3 | 700 | 14,400,000 (3,600 AFP) |

No set starts at or above a limit, so the run can go above it by one set at most (about 106 AFP). When the measurement gives a corrected total above 14.1 million input tokens, the run waits for the answer of the coordinator.

**Stops**

- The provider refuses a request with an HTTP status or for its quota, and the Run does not complete: the command stops. The attempt has no draft, its record stays, and the same command makes the attempt again after the refresh. I wait for the refresh in the background, and I ask no question. This is no second run, and the Author accepts this stop. I report the stop, with the time of the refresh when the answer of the provider gives it. The record counts as a refused attempt of its variant.
- The provider answers `InvalidSubscription`: the command stops after that one request, and I tell the coordinator.
- One attempt is refused two times with the same reason, and the reason is no limit: I stop, and I send the record to the coordinator.
- A Run does not end, or the use is not as expected: the command stops, and I send you the output.
- A Run that fails or that makes no draft is an attempt as each other one. It is not repeated.
- The mappings or the texts in the payloads are not those of the variants: I stop, and I send you the difference.

**Judgment.** A new subagent judges the checks. It gets `drafts.json`, the cases, and the manuscripts, also the private ones on this computer. It gets no record, no command, and no key, and it did not build the variants. When it is not sure, a check fails, and the report names the number of such judgments. The executor examines only that each draft has its judgments. The Author rates only attempt 1.

**Limits that the report names:** 12 situations show only a large difference. A long situation has no passage index, so it has only the search by words. The report measures the three texts and not the difference from `main`.

**What goes out:** the tag has the payloads, the records, and the logs of the ten public situations, and the diff of each variant from the tip. The two private situations give only aggregate numbers, and web research is off in them: `web_search` and `web_fetch` are absent. `submit_research` stays in the list, and it sends no request to the web.
