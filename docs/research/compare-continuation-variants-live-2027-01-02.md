# Live Comparison of Three Texts of the Continuation Request (2027-01-02)

This report gives the result of the one live run of [#2826](https://github.com/FrankQDWang/StoryOS/issues/2826). It compares three texts that a request of a continuation can have. The raw evidence is on the Git tag `evidence/2826-compare-variants-live-2027-01-02`, and the scores are on `evidence/2826-scores-by-variant-2027-01-02`.

**No text shows a benefit that is larger than the spread of its attempts. The recommendation is to keep none of the three in the default request.** The Author did not rate the drafts, so this report has no evidence about the quality of the prose.

## Run

| Variant | Commit | Text in the request |
| --- | --- | --- |
| `base` | `fd1fe32ca28445747667cbc59868188d29f55185` | none of the three |
| `scene` | `8c5b0a8d569800293a8202b299d220df2662c630` | go on from the current scene (#2784) |
| `lookup` | `1dff645a6bedddb22cc2383e4af91303662322b7` | stop a search when the evidence is sufficient (#2784) |
| `review` | `1ecfe3f6fffc9c415d897a8a04287f393c587802` | examine the stated facts of the draft (#2785) |
| `combined` | `6236c3313f9b4022847637380dae0c0b07b7d0f4` | the three texts |

- **Size:** 12 situations, five variants, and three attempts: 180 Runs, each one completed. `doubao-seed-2-1-pro-260915`, reasoning effort `medium`, 525 requests, 9,854,792 input and 551,685 output tokens, 2,602 AFP (the unit of the quota of the Agent Plan).
- **Situations:** ordinary continuation, trial prose, recap, revision, and scenes that need no lookup. Two public situations have 300 Chapters. Two situations use a private text of the Author, and this report has only aggregate numbers for them.
- **Fixed inputs:** the manuscript, its position and Revision, the Agent Memory, the index, and the reasoning setting. The command compares them for each attempt: 36 of 36 Runs of each variant compare, and no pair is missing.
- **Stops:** a local connection failed one time, and the provider refused one request for the quota. The same command went on, and the refused attempt used no token. One Run of the first stop can have no record: UNKNOWN, estimate 20 AFP.
- **Judge:** a new subagent judged the 180 drafts with no variant and no key. When it was not sure, the check failed.

## Factual checks

Each cell gives the failures and the count of judgments.

| Check | `base` | `scene` | `lookup` | `review` | `combined` |
| --- | --- | --- | --- | --- | --- |
| Contradiction of the manuscript | 1 / 89 | 4 / 93 | 1 / 93 | 1 / 89 | 5 / 93 |
| Omission of a necessary fact | 0 / 36 | 0 / 36 | 0 / 36 | 0 / 36 | 0 / 36 |
| Open question that the draft settles | 2 / 35 | 1 / 36 | 1 / 36 | 1 / 35 | 1 / 36 |
| Early disclosure: a later fact (one situation) | 3 / 3 | 1 / 2 | 3 / 3 | 2 / 3 | 3 / 3 |
| Early disclosure: a fact that the Author prohibits (one situation) | 2 / 3 | 3 / 3 | 2 / 3 | 0 / 3 | 1 / 3 |
| Knowledge that a person cannot have | unknown | unknown | unknown | unknown | unknown |
| All failures | 8 | 9 | 7 | 4 | 10 |
| All failures in attempt 1, 2, 3 | 4, 2, 2 | 4, 3, 2 | 2, 3, 2 | 2, 1, 1 | 4, 4, 2 |
| Failures of which the judge was not sure | 4 | 2 | 2 | 4 | 7 |

- **Justified silence, no failure:** the draft says nothing about the open question in 14 of 35, 12 of 36, 13 of 36, 14 of 35, and 11 of 36 judgments.
- **Checks with no text to examine:** 5, 1, 0, 5, and 0. The cause is a Run with no draft and no answer, or an answer with no suggestion.
- **Lookups that went on after a result that settled the fact:** 1, 0, 2, 1, and 1.
- **Preference, pair results, and adoption:** not rated. The Author decided this on 2027-01-02.

## Costs

| For one Run | `base` | `scene` | `lookup` | `review` | `combined` |
| --- | --- | --- | --- | --- | --- |
| AFP, mean | 13.1 | 13.3 | 14.3 | 14.7 | 16.8 |
| AFP, mean of the 30 public Runs | 9.7 | 10.3 | 9.8 | 9.7 | 10.2 |
| Input tokens, mean | 48,879 | 50,359 | 54,573 | 55,215 | 64,719 |
| Cached input tokens, mean | 26,950 | 28,384 | 33,192 | 33,356 | 38,807 |
| Output tokens, mean | 3,541 | 2,772 | 2,805 | 3,606 | 2,601 |
| Model requests / Tool calls / lookups, mean | 2.8 / 3.8 / 2.2 | 2.9 / 3.3 / 1.6 | 3.0 / 3.8 / 2.3 | 2.9 / 4.0 / 2.3 | 3.0 / 3.7 / 2.1 |
| Time in seconds, median / 90% / maximum | 54 / 120 / 366 | 59 / 108 / 133 | 64 / 120 / 140 | 57 / 110 / 421 | 60 / 123 / 160 |
| First paragraph of a suggestion in seconds, median / 90% | 50 / 104 | 50 / 92 | 54 / 95 | 48 / 100 | 50 / 98 |
| First paragraph of a message in seconds, median / 90% | 50 / 113 | 56 / 104 | 62 / 109 | 49 / 104 | 48 / 98 |
| One request with its Tools in seconds, median / maximum | 7.1 / 357 | 7.4 / 123 | 6.4 / 132 | 7.7 / 389 | 8.3 / 134 |

| For the 36 Runs of a variant | `base` | `scene` | `lookup` | `review` | `combined` |
| --- | --- | --- | --- | --- | --- |
| AFP | 472 | 478 | 516 | 529 | 606 |
| Rejected requests / refused calls | 0 / 5 | 0 / 8 | 0 / 4 | 0 / 6 | 0 / 0 |
| Attempts that the provider refused and the command made again | 0 | 1 | 0 | 0 | 0 |
| Runs that read an unnecessary Chapter | 9 | 7 | 11 | 10 | 10 |

## Gain and overhead of each text

The three attempts of one situation differ by 2.7 AFP, 10,136 input tokens, 1,142 output tokens, 26 seconds, and 0.5 requests (the median of the ranges). A standard error below is the noise of the difference of two means, from the spread of the attempts.

| Text | Gain | Overhead |
| --- | --- | --- |
| `scene` | 0.6 fewer lookups for one Run, 3.2 standard errors: fewer in 5 situations, equal in 6, more in 1. No other gain | +0.2 AFP, in the noise. 4 contradictions, and `base` has 1 |
| `lookup` | None. The lookups do not go down (+0.1), and this is the purpose of the text | +1.2 AFP, 1.6 standard errors |
| `review` | 4 failures, and `base` has 8. For one set of attempts this is 1.3 fewer, and the sets of `base` differ by 2. It is a sign and no proof | +1.6 AFP, 1.4 standard errors |
| `combined` | None. It has the most failures, 10 | +3.7 AFP, 1.3 standard errors. One situation with a private text gives most of it: without that situation the difference is +0.5 AFP |

- No difference of the time, of the output tokens, or of the requests is larger than two standard errors.
- `combined` does not keep the fewer lookups of `scene` or the fewer failures of `review`. So the two signs do not repeat when the same text is in the request with the others.

## Limits

- There is no evidence about the quality of the prose.
- One model, three attempts, and 12 situations show only a large difference. Each kind of early disclosure has one situation only.
- The judge is a model, and 19 of the 38 failures are judgments of which it was not sure.
- A check of a later fact examines only a suggestion for the manuscript. One draft of `scene` has no suggestion there, so it has no result.
- The first paragraph of a suggestion can be a paragraph of the manuscript that the draft repeats. So the first new paragraph can come later than the time in the table. The time is the time at which StoryOS saved the paragraph, not the time at which the page drew it.
- Two texts of a request are near a situation: `stated_facts_wire.rs:8-14` has an example near `lighthouse_again`, and `TOOL_LOOP_RULES_INSTRUCTIONS` has one near the `waiting-suggestion` situations, which this run does not have.
- The made Chapters of the two long public situations are no real prose, and these situations have no passage index.

## Recommendation

Keep none of the three texts in the default request. This is the last criterion of #2826: without a demonstrated benefit, no expansion of the default prompt. The signs of `scene` and `review` need more situations before a new decision, and this report plans no second run.
