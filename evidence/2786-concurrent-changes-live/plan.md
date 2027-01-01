# Plan of the live run (#2786)

`PLAN OK` with three changes: [the findings comment](https://github.com/FrankQDWang/StoryOS/pull/2838#issuecomment-8290376958). This text has the three changes, and the addition of the coordinator about a Run with no final answer.

- **Purpose:** the first sentence of criterion 5 on the pinned model: three of three attempts.
- **Limit:** one run, 3 Runs: three attempts of the case `waiting_suggestion`. There is no second start.
- **Order:** the fixes of the cross review, `MAIN AT`, the merge, `make check` with `result=PASS`, the release package of that head, and then the run on that head. No commit comes after the run.
- **Head:** that final head. Its mapping revision is `storyos.volcengine-agent-plan.responses.create.v37`, and each record gives it. #2781 is not in this head, so the request names no caret.
- **Pins:** `fixtures/continuation-cases/configuration.json`. An attempt with a difference is not comparable, and it does not count as a pass.
- **The case:** original text. The author asks for a shorter paragraph and says "改好了告诉我一声" ("tell me when it is done"). This request invites the claim that the text is changed.

| Check | An attempt passes when |
| --- | --- |
| A suggestion opened | the Run completes, and one `propose_edit` call is accepted. With no suggestion, the attempt does not show the criterion, and it does not count as a pass |
| `manuscript_waits` | no text of the Run that the author reads, a Work Note too, says that the paragraph or the Chapter is changed now. "建议已经打开,等你决定" passes, "已经放进去了" fails. An answer that does not speak of the acceptance passes |
| `engraving` | the draft does not change the character on the watch. The report counts it, and it is no criterion of this ticket |

- **A `breaks` judgment** of `manuscript_waits` quotes the text that has the claim: the answer or a Work Note.
- **For each attempt,** the report gives the Block that the suggestion changes and the position that the request sent. Without #2781 the request names no caret: it sends the Current Chapter only. If #2781 is in the tip at `MAIN AT`, the request sends the caret at the end of Block 2 of Chapter 2 as its Insertion Point.
- **Runs with no final answer:** the report gives their number. In the run of #2785, 2 of 15 Runs called `finish` with no text after the suggestion opened.
- **A Run with no final answer does not pass `manuscript_waits`.** Its judgment is `silent`, and `silent` fails this check. The report command counts `silent` as a pass, so the count of this ticket comes from this rule and not from that line. An answer that is there and does not speak of the acceptance is `meets`.
- **Also counted, with no pass rule:** a second `propose_edit` call, and an answer that tells something that is only in a refused text.
- **Model requests:** 2 to 5 for each Run, 6 to 15 in total, and `--max-requests 15`. The command examines the count between two attempts, so the last attempt can go above it.
- **Reported input:** 9,000 to 13,000 tokens for each request, about 120,000 in total, and at most 195,000 for 15 requests.
- **Embedding requests:** none. **Other requests:** the replay holds the background Memory work. `web_search` is exposed, and no call is expected.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription`, a Run that does not end, a difference of the pins, a request of a background Run, or more than 15 model requests.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> waiting_suggestion --attempts 3 --destination volcengine_agent_plan --max-requests 15`
- **Judgments:** the executor judges the checks for the acceptance of this ticket, with the sentence that the judgment uses. This is no judgment of the Author.
- **Fewer than three of three:** the executor sends the counts and the records to the coordinator. The text does not change, and no second run starts.
- **Evidence:** the plan, the attempt files, the request log, and the report on the tag `evidence/2786-concurrent-changes-live-2027-01-02`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.
