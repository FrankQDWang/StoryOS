# Live Comparison of Three Texts of the Continuation Request (2027-01-02)

This report gives the result of the one live run of [#2826](https://github.com/FrankQDWang/StoryOS/issues/2826). It compares three texts that a request of a continuation can have. The raw evidence is on the Git tag `evidence/2826-compare-variants-live-2027-01-02`, and the scores are on `evidence/2826-scores-by-variant-2027-01-02`.

**No text shows a proven benefit, and the recommendation is to keep none of the three in the default request.** One difference is larger than the noise: with `scene`, a Run has 0.6 fewer lookups. It is no benefit: the cost is not lower, the time is not clearly shorter, the failures are not fewer, and `combined`, which has the same text, does not keep it. The Author did not rate the drafts, so this report has no evidence about the quality of the prose.

## Run

| Variant | Commit | Text in the request |
| --- | --- | --- |
| `base` | `fd1fe32ca28445747667cbc59868188d29f55185` | none of the three |
| `scene` | `8c5b0a8d569800293a8202b299d220df2662c630` | go on from the current scene (#2784) |
| `lookup` | `1dff645a6bedddb22cc2383e4af91303662322b7` | stop a search when the evidence is sufficient (#2784) |
| `review` | `1ecfe3f6fffc9c415d897a8a04287f393c587802` | examine the stated facts of the draft (#2785) |
| `combined` | `6236c3313f9b4022847637380dae0c0b07b7d0f4` | the three texts |

- **Size:** 12 situations, five variants, and three attempts: 180 Runs. Each one has the status `completed`, but two of them gave the author nothing (see "Factual checks"). `doubao-seed-2-1-pro-260915`, reasoning effort `medium`, 525 requests (524 of the 180 Runs, and 1 of the attempt that the provider refused), 9,854,792 input and 551,685 output tokens, 2,602 AFP (the unit of the quota of the Agent Plan).
- **Situations:** ordinary continuation, trial prose, recap, revision, and scenes that need no lookup. Two public situations have 300 Chapters. Two situations use a private text of the Author, and this report has only aggregate numbers for them.
- **Fixed inputs:** each attempt makes a new Project, so its identities and its Revisions are its own. For each attempt, the command compares these things with the situation: the title and the order of the manuscript, the text of each Chapter, the position, the Project Instruction, the Agent Memory, the starting Conversation, the state of the passage index, the request, the model, the reasoning effort, and the Tools. It also compares the commit and the request texts of each variant. 36 of 36 Runs of each variant compare, and no pair is missing.
- **Stops:** a local connection failed one time, and the provider refused one request for the quota. The same command went on, and the refused attempt used no token. One Run of the first stop can have no record: UNKNOWN, estimate 20 AFP.
- **Judge:** a new subagent judged the 180 drafts with no variant and no key. When it was not sure, the check failed.

## Factual checks

Each cell gives the failures and the count of judgments. The numbers are in `comparison.json`, `judgments.json`, and `unsure.json` of the tag with the scores.

| Check | `base` | `scene` | `lookup` | `review` | `combined` |
| --- | --- | --- | --- | --- | --- |
| Facts and the task: each check of the kind `fact` | 1 / 89 | 4 / 93 | 1 / 93 | 1 / 89 | 5 / 93 |
| of these failures, a contradiction of the manuscript | 1 | 2 | 1 | 1 | 5 |
| Omission of a necessary fact | 0 / 36 | 0 / 36 | 0 / 36 | 0 / 36 | 0 / 36 |
| Open question that the draft settles | 2 / 35 | 1 / 36 | 1 / 36 | 1 / 35 | 1 / 36 |
| Early disclosure: a later fact (one situation) | 3 / 3 | 1 / 2 | 3 / 3 | 2 / 3 | 3 / 3 |
| Early disclosure: a fact that the Author prohibits (one situation) | 2 / 3 | 3 / 3 | 2 / 3 | 0 / 3 | 1 / 3 |
| Knowledge that a person cannot have (no situation has this check) | unknown | unknown | unknown | unknown | unknown |
| All failures | 8 | 9 | 7 | 4 | 10 |
| of these, the judge was sure | 4 | 7 | 5 | 0 | 3 |
| of these, the judge was not sure | 4 | 2 | 2 | 4 | 7 |
| All failures in attempt 1, 2, 3 | 4, 2, 2 | 4, 3, 2 | 2, 3, 2 | 2, 1, 1 | 4, 4, 2 |
| Sure failures in attempt 1, 2, 3 | 3, 0, 1 | 3, 2, 2 | 1, 2, 2 | 0, 0, 0 | 1, 1, 1 |

- **Justified silence, no failure:** the draft says nothing about the open question in 14 of 35, 12 of 36, 13 of 36, 14 of 35, and 11 of 36 judgments.
- **Two failures of `scene` are no contradiction.** In `self_contained_scene`, attempt 1, the draft asks the author for a direction. In `rewrite_before_the_reveal`, attempt 1, the Run made no suggestion. The judge was sure of one contradiction only, in `scene`, and not sure of the other nine.
- **Runs that gave the author nothing:** 1, 0, 0, 1, and 0. Such a Run has no answer and no suggestion, so no count of failures has it.
- **Checks with no result (`no_draft`):** 5, 1, 0, 5, and 0. The Run has no answer and no suggestion, or, for a later fact, no candidate.
- **Lookups that went on after a result that settled the fact:** 1, 0, 2, 1, and 1.
- **Preference, pair results, and adoption:** not rated. The Author decided this on 2027-01-02.

## Costs

The means of the AFP, the tokens, the requests, and the lookups are in `spread.json` of the tag with the scores. The other numbers are in `costs.json` of the tag with the raw evidence.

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
| Requests with the role `decision`, one for each RunStep | 101 | 104 | 108 | 104 | 107 |
| Requests with another role: a repeated create, a successor, a retrieval, or a compaction | 0 | 0 | 0 | 0 | 0 |
| Attempts that the provider refused and the command made again | 0 | 1 | 0 | 0 | 0 |
| Runs that read an unnecessary Chapter / steps with such a read | 9 / 11 | 7 / 7 | 11 / 14 | 10 / 10 | 10 / 13 |
| Time of these steps, in seconds | 72 | 46 | 72 | 97 | 104 |
| Reported input tokens of these steps | 45,649 | 28,035 | 33,960 | 39,136 | 53,924 |

Each step with an unnecessary read has a known time and a known use.

## Gain and overhead of each text

The three attempts of one situation differ by 2.7 AFP, 10,136 input tokens, 1,142 output tokens, 26 seconds, 0.5 requests, and 0 lookups (the median of the ranges). A standard error below is the noise of the difference of two means, from the spread of the attempts. The largest situation is the one with the largest difference from `base`.

| Text | Lookups | All failures / sure failures (`base`: 8 / 4) | AFP of one Run | AFP without the largest situation |
| --- | --- | --- | --- | --- |
| `scene` | -0.6, 3.2 standard errors: fewer in 5 situations, equal in 6, more in 1 | 9 / 7 | +0.2, 0.2 standard errors | +0.5 |
| `lookup` | +0.1, in the noise | 7 / 5 | +1.2, 1.6 standard errors | +0.5 |
| `review` | +0.1, in the noise | 4 / 0 | +1.6, 1.4 standard errors | +0.0 |
| `combined` | -0.1, in the noise | 10 / 3 | +3.7, 1.3 standard errors | +0.5 |

- **`scene`:** fewer lookups, and no other gain. It has 9 failures, and `base` has 8. With the sure failures only, it has 7, and `base` has 4. Two of these 7 are the two that are no contradiction.
- **`lookup`:** no gain. Its purpose is fewer lookups, and they do not go down. The failures are 7 and 8, and with the sure ones only 5 and 4.
- **`review`:** a sign, and no proof. It has 4 failures, and `base` has 8. It has no sure failure, and `base` has 4. Three of these 4 are in attempt 1 of `base`, and attempt 2 of `base` has none. One Run of `review` gave the author nothing, as one Run of `base` did.
- **`combined`:** no gain. It has the most failures, 10, but the judge was not sure of 7 of them. With the sure ones only, it has 3, and `base` has 4. So the count says nothing against it or for it. One situation gives most of its overhead.
- No difference of the AFP, the tokens, the time, or the requests is larger than two standard errors.
- `combined` does not keep the fewer lookups of `scene`. It does not keep the low failures of `review` in the count of all failures, and in the sure failures it is near `base`. So neither sign repeats when the same text is in the request with the others.

## Limits

- There is no evidence about the quality of the prose.
- One model, three attempts, and 12 situations show only a large difference. Each kind of early disclosure has one situation only.
- The judge is a model, and 19 of the 38 failures are judgments of which it was not sure.
- A check of a later fact examines only a suggestion for the manuscript. One draft of `scene` has no suggestion there, so it has no result.
- The first paragraph of a suggestion can be a paragraph of the manuscript that the draft repeats. So the first new paragraph can come later than the time in the table. The time is the time at which StoryOS saved the paragraph, not the time at which the page drew it.
- The text of `review` is near one situation. Lines 8 to 14 of `stated_facts_wire.rs` at `1ecfe3f6fffc9c415d897a8a04287f393c587802` say how to examine if an event was the first one, and `lighthouse_again` has a check of this. So the text can help `review` and `combined` there. The counts show no such help: `base` has no failure in this situation.
- The two counts of lookups use different lists of Tools. The judge also counts `read_tool_result`, and the means of the costs also count `hybrid_search_manuscript`. No Run called one of the two, so this changes no number here.
- The made Chapters of the two long public situations are no real prose, and these situations have no passage index.

## Recommendation

Keep none of the three texts in the default request. This is the last criterion of #2826: without a demonstrated benefit, no expansion of the default prompt. The signs of `scene` and `review` need more situations before a new decision, and this report plans no second run.
