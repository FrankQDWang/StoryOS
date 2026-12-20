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

Use the environment of the daily case. Copy the three scripts from this change into `target/` on each of these two clean sources. Make the release package on each source. Run these commands with `mode=control` on the earlier package and `mode=background` on the new package.

- Earlier package after the original comparison, commit `2e191f4faa95560ae64bf8cf610b713aaa3dd8b9`, tree `d4d2e5ceffd23ed5c57c281b70b13b55d24a6659`.
- New package, commit `6be9ad89bba6ab8e114398c5b2d4a9d185878fa7`, tree `7a037afad0c4c0de8dcaf76dab80b80c1b9f5521`.

```sh
set -e
make release-package
scripts/dev-postgres.sh with node target/measure-worker-idle.mjs
for pass in 1 2 3; do
  scripts/dev-postgres.sh with node target/measure-writing.mjs daily HEAD "$mode"
done
```

Run the pairs in order twice. The [writing driver](../../scripts/measure-writing.mjs) and its [background case](../../scripts/measure-writing-background.mjs) check the work and emit counts. The [idle driver](../../scripts/measure-worker-idle.mjs) counts PostgreSQL Query or Execute messages, Query or Sync messages and bytes in both directions. It discards the first signal after startup. Each following signal starts one idle turn. Time runs from the first to the last byte observed by the proxy. The 150 ms gap separates samples and is outside the time.


## Observations on 2026-12-20

Each package completed all three daily cases in each of two batches. Two exploratory runs on the earlier package stopped with a store fault. A diagnostic repeat reached the end of the writing case and showed a serialization failure on the blocked rename (SQLSTATE `40001`, HTTP 503). We added the one exact retry above and kept the counter. All later samples needed that retry and recorded one Receipt. This deliberately long lock does not represent the ordinary duration of a command.

- The earlier Worker started two extra capture requests during the wait. It consumed the queued Run, the due schedule and the ready index mark. The new Worker kept all three pending through the wait and restart. The exact due time stayed the same. It still recovered the expired author Run and capture, served the other author Runs, cleared the cancelled Run and settled the readable export. Each download matched all 20,043 bytes.
- The new Worker logged the delay once per process and the return to ordinary work once. The extra lock of the same role was still present when the backlog reached zero. All three captures settled with three Model Attempts for three Conversations. The [raw samples](evidence/issue-2428/writing.jsonl) count one terminal Model Gateway dispatch per Run in the setup Project, four in total including the recovered author Run. Only the first batch of the earlier package predates this dispatch counter. No duplicate dispatch appeared for these Runs. The test did not send a live request.
- Each [idle turn](evidence/issue-2428/idle.jsonl) sent 15 Query or Execute messages and 15 Query or Sync messages on either package. The earlier package sent 632 bytes and received 1,466. The new one sent 639 and received 1,471. The median time was 13.92 ms (6.03–20.74) and 15.54 ms (9.44–29.56), respectively. Each turn now reads session activity. Each command starts with one more SQL statement in the same message. Only a one-shot Worker makes a separate check between index steps.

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

The benefit in this test was the removal of two new requests and one index claim from the lock wait. The work still has to run. The cost includes the later availability of the captures and the index. A test that sees a new background claim under this signal, a missed stop, a lost write, a repeated request, or a backlog that does not drain after release would refute the result.
