# Background work during a command lock wait

[Issue 2428](https://github.com/FrankQDWang/StoryOS/issues/2428) adds a controlled lock wait to the [daily writing case](writing-and-recovery-as-a-novel-grows.md). The Server and the Worker ran in separate processes. Both used the runtime role. The measurements below cover the local PostgreSQL 17 container and fake destinations only.

## When work waits

The command sequence sets a transaction-local prefix on the PostgreSQL application name. At the Run claim, the Worker asks whether another active session of this role in this database has that prefix and waits for a lock. It reads one Boolean with the existing Worker Scope statement. It does not read the statement text or a Project identity. A slow model exchange alone gives no signal. This test gives no measure of host CPU pressure, a remote queue, or a pool wait.

- During that wait, an export, an author Run, a cancelled Run with pending work, and a claim with an expired lease stay eligible. A step already in progress can settle. A new queued background Run, a due Memory schedule, and an index step wait. The sample can miss a wait that starts later in the turn.
- After a completed index step the Worker can drop the local claim. The database keeps its existing lease and mark. This avoids a release write that could wait on the same row as an edit. Reclaim can cost the rest of the 60-second lease. A new edit keeps its own 10-minute quiet time.
- The Worker records the change to delay and the change back. An idle turn uses the existing notification or 30-second timer. A persistent command lock wait can delay optional work until the wait ends. The delay applies to the personal instance across Projects. A session with no visible activity gives no signal. No new setting, connection, or data change is necessary. Revert the Worker and Server changes together if the delay interrupts direct work, prevents recovery or makes ordinary polling too expensive.

## Workload

In a separate Project of the same author, create three Conversations. Give one Memory capture an expired lease. Leave another capture queued and the third schedule due. Make one Chapter index mark ready. Hold the Command Challenge row of a Project rename until after the daily writing case. Stop a Worker after it claims an author Run with a zero lease in that test process only. The Server waits for that row. The test uses the admin connection of the disposable container to set up and inspect the cases.

The daily writing case includes the long model response, concurrent reads, saves, undo, Chapter changes, cancellation and its cleanup, Local Edit Journal recovery, and a readable export. Check the exported bytes and a single settled export claim. Check that both expired claims reach generation two. If the rename returns a store fault, use the same key and Challenge for one retry. Repeat the settled rename with the same key and check for one Receipt.

After the daily case on the new package, stop the Worker. Send the wake signal before the next Worker starts. Observe the delay again. Keep an unrelated lock wait of the same runtime role active while the command finishes. Send no manual wake. Check the captures, the index generation, and the number of Model Attempts. Separate Worker and store tests cover an index claim after one vector and an edit before the previous lease ends.

## Repeat

Use the environment of the daily case. Copy the three scripts from this change into `target/` on each clean source. Make the release package on each source. Run these commands with `mode=control` on the earlier package and `mode=background` on the new package.

- Earlier package after the original comparison, commit `2e191f4faa95560ae64bf8cf610b713aaa3dd8b9`, tree `d4d2e5ceffd23ed5c57c281b70b13b55d24a6659`.
- Revised package, commit `98a1c96f6254a9a99b597b072dc0653a4639266a`, tree `01c3f8e8b0528e170d072dea290e0710784d794e`. Use the scripts from that commit for both packages.
- For the two initial pairs only, the new package was commit `6be9ad89bba6ab8e114398c5b2d4a9d185878fa7`, tree `7a037afad0c4c0de8dcaf76dab80b80c1b9f5521`. Use the scripts from commit `01a722af003f8416316d1d771c862aa194b1eb18` to repeat that earlier experiment.

```sh
set -e
make release-package
scripts/dev-postgres.sh with node target/measure-worker-idle.mjs
for pass in 1 2 3; do
  scripts/dev-postgres.sh with node target/measure-writing.mjs daily HEAD "$mode"
done
```

Run the earlier package first. The [writing driver](../../scripts/measure-writing.mjs) and its [background case](../../scripts/measure-writing-background.mjs) check the work and emit counts. The [idle driver](../../scripts/measure-worker-idle.mjs) counts PostgreSQL Query or Execute messages, Query or Sync messages and bytes in both directions. It discards the first signal after startup. Each following signal starts one idle turn. Time runs from the first to the last byte observed by the proxy. The 150 ms gap separates samples and is outside the time.


## Initial measurements on 2026-12-20

Each package completed all three daily cases in each of two batches. Two exploratory runs on the earlier package stopped with a store fault. A diagnostic repeat reached the end of the writing case and showed a serialization failure on the blocked rename (SQLSTATE `40001`, HTTP 503). We added the one exact retry above and kept the counter. All later samples needed that retry and recorded one Receipt. This deliberately long lock does not represent the ordinary duration of a command.

- The earlier Worker started two extra capture requests during the wait. It consumed the queued Run, the due schedule and the ready index mark. The new Worker kept the Run and schedule pending through the wait and restart. The index stayed incomplete. The later measurements below also check whether a Worker took the index claim. The exact due time stayed the same. It still recovered the expired author Run and capture, served the other author Runs, cleared the cancelled Run and settled the readable export. Each download matched all 20,043 bytes.
- The new Worker logged the delay once per process and the return to ordinary work once. The extra lock of the same role was still present when the backlog reached zero. All three captures settled with three Model Attempts for three Conversations. The [raw samples](evidence/issue-2428/writing.jsonl) count one terminal Model Gateway dispatch per Run in the setup Project, four in total including the recovered author Run. Only the first batch of the earlier package predates this dispatch counter. No duplicate dispatch appeared for these Runs. The test did not send a live request.
- Each [idle turn](evidence/issue-2428/idle.jsonl) sent 15 Query or Execute messages and 15 Query or Sync messages on either package. The earlier package sent 632 bytes and received 1,466. The new one sent 639 and received 1,471. The median time was 13.92 ms (6.03–20.74) and 15.54 ms (9.44–29.56), respectively. Each turn now reads session activity. The first implementation sent one more SQL statement in the same message at command start. The revision below removes it. Only a one-shot Worker makes a separate check between index steps.

### Foreground time and backlog

The times below are medians of three samples in ms. The busy save includes the concurrent reads. Each new batch held the three items until release. Catch-up includes the release, retry, wait for ordinary Worker polling and observation of all three completions. The earlier batches had no pending item at release. The original daily case had no forced backlog.

| Package and batch | Host load | First save | Busy save (range) | Next save | Stop | Reload | Export | Catch-up |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original daily | 4.42–5.57 | 324 | 351 (345–362) | 310 | 107 | 362 | 546 | — |
| Earlier 1 | 22.59–26.21 | 427 | 443 (405–510) | 347 | 154 | 626 | 634 | — |
| New 1 | 12.99–16.49 | 323 | 346 (318–388) | 296 | 105 | 355 | 553 | 29,900 |
| Earlier 2 | 11.51–12.55 | 332 | 346 (324–353) | 315 | 108 | 387 | 538 | — |
| New 2 | 7.64–11.32 | 323 | 330 (328–349) | 302 | 104 | 349 | 535 | 29,882 |

The two new batches took 7,813–11,673 ms from the start of the lock setup to release and 29,611–29,996 ms from release to catch-up. One first save took 930 ms in the first new batch. The other two took 305 and 323 ms. We repeated the comparison because of that sample and the unequal host load. No first save in the second new batch exceeded 379 ms. The cause of the long save is unknown. No sample in these four batches saw a Rust compiler or Clippy process at either host reading. The readings do not cover all activity between them. Other test processes shared the host. The times do not establish a speed gain.

For the second pair, the medians over the writing case give the following costs. The original counters start at Project setup and stop at export. They exclude the separate backlog setup and the wait after restart. The database growth includes both Projects through shutdown. PostgreSQL reports table growth in pages, so a difference of a few pages does not show a storage saving.

| Package | To / from database (bytes) | Server / Worker CPU (ms) | Server / Worker peak RSS (KiB) | Database growth (bytes) |
| --- | ---: | ---: | ---: | ---: |
| Earlier 2 | 2,341,289 / 11,531,975 | 240 / 50 | 30,816 / 16,336 | 2,351,104 |
| New 2 | 2,294,745 / 11,469,362 | 270 / 60 | 28,736 / 16,416 | 2,342,912 |

Two new requests moved out of the lock wait. The work still has to run. The cost includes the later availability of the captures and the index. A test that sees a new background claim under this signal, a missed stop, a lost write, a repeated request, or a backlog that does not drain after release would refute the result.

## Check the claim and the mark after the revision

The Application now selects the permitted queued Run kind. The store applies that selection in its atomic claim. The command sets its local prefix in the existing Project Scope statement. The Worker reads the lock signal with the existing Worker Scope statement. There is no added statement or round trip for either of those steps. The activity check still costs database work. A one-shot Worker also checks between index steps. It records the reason for a delay, as does the running Worker.

The [new samples](evidence/issue-2428/writing-generations.jsonl) include the actual lease state, mark generation, claim generation, fence token and completed generation. The earlier package completed the work during the command wait. The revised package kept the following values in each of three runs.

| Point | Mark | Claim | Fence | Completed | Lease | Queued capture | Due schedule |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| Before the wait | 1 | 0 | 0 | 0 | None | 1 | 1 |
| After writing, still waiting | 1 | 0 | 0 | 0 | None | 1 | 1 |
| After the missed notice and restart, still waiting | 1 | 0 | 0 | 0 | None | 1 | 1 |
| After catch-up | 1 | 1 | 1 | 1 | None | 0 | 0 |

The driver also ran a one-shot Worker during the delay and checked its reason. That call came after the writing measurements. The [Worker cases](../../crates/storyos-worker/src/background_tests.rs) separately cover a held claim that has already written a vector. The [store case](../../crates/storyos-adapter-postgres/src/passage_index_wait_tests.rs) checks the newer edit, its quiet time, the stale fence and reuse of the vector. The [claim case](../../crates/storyos-adapter-postgres/src/agent_run_claim_tests.rs) holds a real Command Challenge lock. An author Run gets a claim while a capture waits. The capture gets its claim after release.

Each writing case still checked the exact saved and recovered text, an identical export, and a completed cancellation with no pending cleanup. The Worker recovered both expired leases under the marked wait. Each setup Project had four distinct Runs with one terminal dispatch each. The three captures settled once. The rename required one exact retry and gave one Receipt. During catch-up an unmarked session of the same role still waited for a different lock.

The following medians in ms retain both pairs in order. One attempt on the revised package closed while the new Chrome page was starting. It gave no writing sample. We used a new disposable database for the replacement. Concurrent compilation and other tests increased the load after the first control. The second pair checks whether the slower saves and stops recur.

| Package | Host load | Compiler count | First save | Busy save (range) | Next save | Stop (range) | Reload | Export | Catch-up |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier 1 | 5.17–6.35 | 0–0 | 306 | 343 (329–395) | 312 | 105 (103–108) | 344 | 537 | — |
| Revised 1 | 5.80–11.30 | 0–1 | 334 | 438 (346–1,142) | 392 | 211 (159–257) | 395 | 575 | 29,797 |
| Earlier 2 | 12.72–13.73 | 0–0 | 333 | 388 (350–434) | 330 | 108 (105–116) | 386 | 541 | — |
| Revised 2 | 8.00–14.02 | 0–0 | 349 | 437 (344–1,132) | 308 | 107 (103–119) | 365 | 542 | 29,804 |

For all six revised samples it took 8,188–12,981 ms from setup to release. Catch-up took 29,279–29,924 ms from release. In the second pair the earlier and revised median Server CPU times were both 330 ms. Worker CPU times were 140 and 80 ms. The earlier and revised cases received 11,840,753 and 11,568,803 bytes from PostgreSQL during the measured case. That interval excludes catch-up. Neither the CPU readings nor the byte counts measure a saving across all work.

In both [idle measurements](evidence/issue-2428/idle-generations.jsonl) the revised Worker kept 15 Query or Execute messages and 15 Query or Sync messages per idle turn. It sent 638 bytes and received 1,471, up 11 bytes in total from the earlier package. Median times for the earlier and revised packages were 5.60 and 4.71 ms in the first pair and 13.89 and 9.07 ms in the second pair. These small samples cannot separate host load from the cost of the activity check.

### Investigate the two slow saves

The revised busy samples included 1,142 and 1,132 ms saves. The earlier package did not show a delay of this size in these two batches. The original times do not separate the browser, HTTP and store intervals. A single cause cannot be assigned to either save.

For a closer comparison, append `intervals` after the mode in the daily command and include the [save observer](../../scripts/measure-writing-save.mjs) and the current writing driver in `target/` on each source. Run four pairs with the earlier package first and four with the revised package first. Keep the same pools, forced command lock, fake response, read bursts, browser, and text checks. This comparison ends after the writing case. It omits the restart and catch-up checks, which the previous batches cover.

The observer counts runtime sessions of both processes in the disposable container from a separate test connection. It samples at most once each 30 ms. It keeps the peaks for the save interval. Brief waits can fall between samples. It cannot measure the pool queue. The Server spans include the work of the handlers. The proxy counts bytes for all concurrent requests. No user data or SQL text enters the [timing samples](evidence/issue-2428/save-intervals.jsonl).

The eight paired busy saves gave the following medians in ms. The first browser interval ends when the observer receives the Challenge request event. The HTTP interval ends at the end event for the Author Edit response. The last interval ends when the page shows the saved Revision. Server time is the sum of the two request spans. It overlaps the browser observations. Each column uses its own median.

| Package | Save (range) | First interval | HTTP interval | Last interval | Server time | Stop (range) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier | 334.5 (325–390) | 265 | 53 | 13 | 51.5 | 108 (106–114) |
| Revised | 338.5 (312–428) | 268.5 | 53.5 | 13 | 52 | 107.5 (102–118) |

All 16 busy saves had two HTTP 200 responses. The observed peak was 11 runtime connections in each case. There was only one observed lock wait, the one set up by the test. No sample showed a wait for a client to read a database response. The median received traffic during a busy save was 2,621,387.5 bytes on the earlier package and 2,625,548.5 bytes on the revision. No host reading in these pairs saw a compiler. Load ranged from 4.23 to 8.75.

The two long busy saves did not recur in the paired samples. One save on the revised package after cancellation took 931 ms. Input took 5 ms. At 802 ms the observer received the first Challenge request event. The Server recorded 489 ms for the Challenge, but only 43 ms separated the observed request and response events. The observer can receive events late. The Challenge precedes the new command transaction marker. The Author Edit then took 66 ms on the Server, and the page showed the Revision 15 ms after the observed response end. The samples cannot assign the extra time to one cause. Keep this case with the first 930 ms sample and both slow busy saves when comparing future changes. The paired data do not show a repeatable change in busy save or stop time under the measured conditions.

## Yield before a new Memory request

The earlier claim filter kept a new capture in the queue. It could also recover an expired lease. But on `39a84448` a capture finished at position 1 while a Project command still waited for its Challenge row. The first change kept it queued at that step. On `a9b75ca2` an expired claim at position zero with no Attempt still sent one request during the wait.

### Recover two expired claims

The [claim test](../../crates/storyos-adapter-postgres/src/agent_run_claim_tests.rs) now holds a Chapter rename on its Challenge row. The two Projects let the test check two recovery cases under the same lock wait. One has a capture with a committed Create claim. The other has a capture with no Attempt. Both leases have expired. An earlier test setup used a second author Run as the blocked command. It could get a refusal of `ConversationBusy` after the concurrent writes. The Chapter rename keeps that retry out of the test.

- The Worker claim took a queued author Run before the capture with the committed Create. The author Run completed under the lock wait.
- The Worker claim recovered the capture with no Attempt. The capture went back to the queue before its first exchange. No Attempt was present.
- The Worker claim recovered the other capture. Its accepted Create went to the fake destination once. Its ToolCall settled. The capture returned to the queue at position 1 with no lease. The next ordinary claim in each Project found no Run.
- After release, an unmarked lock wait of the same runtime role did not delay either capture. Each continued with one exchange. The capture with the committed Create recorded one Observation in all. Both completed. The test uses ordinary claims and the Application loop. It does not measure Worker poll time.

The Application distinguishes two reasons to give the claim back. A command lock wait delays a new request even at position zero. A queued author Run delays a later step only. The store skips the queue query in the first case and at position zero. After commit it reports the reason as a fixed message. The sample cannot detect a wait that starts after it.

### Count the work before a request

Use a disposable database for each run. Run these filters together for the new version. For the earlier version use only the order test.

```sh
scripts/dev-postgres.sh with cargo test -p storyos-adapter-postgres --lib --all-features -- \
  --ignored --nocapture a_run_of_the_author_goes_first a_command_lock_wait_keeps_the_capture_queued
```

For a local count, pass the runtime URL from `STORYOS_TEST_DATABASE_URL` to the [recording proxy](../../crates/storyos-adapter-postgres/src/shared_tests/message_counting_proxy.rs). Use its URL in `PostgresProjectReader::new` for the store under test. Before each call below, reset the message counts to their default and clear the reply buffer. After the call, read `executes`, `simple_queries`, `parsed.len()`, `round_trips` and the length of the reply buffer. The proxy counts a simple Query or a Sync except after a Close as a round trip. It does not see the separate admin connections.

In the [order test](../../crates/storyos-adapter-postgres/src/memory_capture_order_tests.rs), count the call to `complete_agent_run` for the capture with an author Run in the queue. Then count `run_capture` for two later requests and settlement. Its [helper](../../crates/storyos-adapter-postgres/src/shared_tests/agent_run_finish_rule.rs) sets the claim through the admin connection. The 180 round trips exclude that claim and the admin status read. This test still checks the independent order of requests and the stored position. Three runs per version gave these counts.

| Interval | Execute | Simple Query | Parse | Round trips | Reply bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Earlier first step and return to queue | 69 | 22 | 11 | 102 | 41,981 |
| Revised first step and return to queue | 68 | 22 | 10 | 100 | 41,799 |
| Earlier two later steps and settlement | 138 | 36 | 6 | 180 | 130,059 |
| Revised two later steps and settlement | 138 | 36 | 6 | 180 | 130,069 |

At position zero the order test no longer checks the queue. The Worker Scope statement now matches the one for a claim. One fewer statement needed preparation in the first interval. This depends on the statement cache. For each later step the reply added five bytes for the length and the Boolean. An intermediate version that changed how the transaction started added another 24 bytes across the two steps. We kept the existing `BEGIN`. The check of database activity still costs database work. We did not measure that CPU cost.

In the claim test, count each [claim in one Project](../../crates/storyos-adapter-postgres/src/shared_tests/command_sequence_background_run.rs) and the separate calls to `complete_agent_run` on the captures. The claim here calls the real store through the proxy. The admin connection that locks other Projects for test isolation is outside the count. These intervals cover both recoveries, the empty claims, and the last step of the capture with a ToolCall for `read_chapter`. They exclude the setup, the author Run, the rename and the later completion of the other capture. Three runs on `59e2415d` gave these results.

| Interval | Execute | Simple Query | Parse | Round trips | Reply bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Recover one expired claim, either case | 5 | 2 | 0 | 7 | 971 |
| Give back the claim before the first request | 5 | 6 | 0 | 11 | 2,612 |
| Finish the accepted Create, settle the ToolCall and give back the claim | 49 | 20 | 8 | 77 | 54,962 |
| Find no claim during the wait, each case | 3 | 2 | 0 | 5 | 651 |
| Claim the capture at position 1 after release | 5 | 2 | 0 | 7 | 971 |
| Run the last step and settle that capture | 76 | 20 | 9 | 105 | 80,401 |

A local JSON subscriber for each test recorded two events with the message `Worker Memory request deferred for a command lock wait` in the claim test. The order test recorded one `Worker Memory request deferred for a queued author Run` event. These events have only a fixed message and no span.

The change delays optional work. It adds no poll or connection. It gives no evidence of a faster save. A repeated exchange, a lost ToolCall result, a new ordinary capture claim during the marked wait or a failure to continue after release would refute the result.
