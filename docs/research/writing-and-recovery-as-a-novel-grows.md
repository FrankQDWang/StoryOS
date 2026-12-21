# Writing and recovery as a novel grows

[Measure writing and recovery as a novel grows](https://github.com/FrankQDWang/StoryOS/issues/2427) supplies the original comparison for the [optimization criteria](../design/optimization-criteria.md). The planning commit and the execution start were the same. The package had source commit `a4b7fb1fc8b72b2570318349aaa45fd865303a28`, tree `aba6e61e9d841ec9225862e10ca9a40fb7601435` and Web manifest `sha256:eee30c38461d29b5dcab534e2fac6c17f03088cf5c7f1b900f97981617c0aa75`. These tables use a new run of that package on 2026-12-20 with continuous counters.

## Repeat the comparison

Use a clean checkout with Chrome, Docker and the build tools. From the root run the following commands on the integrated commit. On the original commit, replace the copy command with a copy of the same [driver](../../scripts/measure-writing.mjs) and [table generator](../../scripts/summarize-writing.py) from this change into `target/`. The driver checks the package commit and tree. This run used the existing package. It supplied the original commit as a second argument after the profile. With this option the driver also checks the application, generated contracts, database scripts and dependency lock against that commit. Each invocation needs the new disposable container of `scripts/dev-postgres.sh with`.

```sh
set -e
make release-package
cp scripts/measure-writing.mjs scripts/summarize-writing.py target/
for pass in 1 2 3; do
  for profile in manual daily novel path retained; do
    scripts/dev-postgres.sh with node target/measure-writing.mjs "$profile"
  done
done > target/writing.jsonl
python3 target/summarize-writing.py target/writing.jsonl
```

Compare each profile and phase with its three [original rows](evidence/issue-2427/writing.jsonl). Keep the same workload, cache conditions, measurement boundaries and order. Keep failures. Check the exact text, Revision and cancellation outcomes before comparing costs. Use the range of the original samples to judge variation. For each later comparison use matching host load and concurrent build activity. If these differ, repeat both packages under like conditions before attributing a gain. Compare each batch with its own start too.

## Conditions

- macOS 15.6.1 arm64, 10 logical CPUs, 32 GiB RAM, Docker 29.8.2, PostgreSQL 17.12 from the [pinned pgvector image](../../scripts/lib/controlled-postgres.sh), Rust 1.98.1, Node 24.16.0, pnpm 11.21.0, Playwright 1.62.1 and headless Chrome 159.0.8154.110 at 1487 × 1058.
- The packaged Web Client used a separate Server and Worker with pools of 8 and 4 and their listeners, as in the [connection budget](../operations/hosted-personal-instance.md#the-connection-budget). The database ran locally in Docker over loopback. The disposable database turns off `fsync`, `synchronous_commit` and `full_page_writes`. The reload checks client recovery. It cannot establish durable recovery from a host failure.
- Each sample started a new container, Server, Worker and browser context. Setup warmed application caches and the connection pools. The phases shared them in order. The package and Docker image were already built. The host file cache was not cleared. The coordinator held new heavy checks during this run. Other processes shared the host. Host load ranged from 4.24 to 5.72. The compiler process count ranged from 0 to 2. The raw rows give the one-minute host load and counts of Rust compiler and Clippy processes before history setup and after export. They do not isolate the effect of these tasks.
- No remote database, production instance, model service or network delay emulator took part. The [earlier study](representative-writing-path-performance-and-storage-growth-envelope.md) supplied the 2.4 MB reference size. Its synthetic schema, delayed acknowledgements and browser measurements stay separate. The only network fault here was a deliberate interruption of one Command Challenge.

## Workload

| Profile | Manuscript UTF-8 bytes | Chapters | Completed Runs at start | Runs on selected Conversation path |
| --- | ---: | ---: | ---: | ---: |
| manual | 19,982 | 2 | 0 | 0 |
| daily | 19,982 | 2 | 4 | 1 |
| novel | 2,419,970 | 14 | 4 | 1 |
| path | 19,982 | 2 | 4 | 4 |
| retained | 19,982 | 2 | 16 | 1 |

Each profile uses the same first two Chapters. The novel adds twelve Chapters of 199,999 bytes each. All paragraphs use repeated synthetic text that compresses well. Each setup Run uses the same instruction. The path case puts the four Runs into one Conversation. The retained case adds separate Conversations. These are small steps in history length. They give no capacity limit.

1. In the quiet phase enter text in Chapter A, wait for a new saved Revision and check the stored text. Use Author Undo, switch to Chapter B, return to A and check the restored text. The manual profile has no model destination and verifies zero Model Attempts.
2. For the other profiles continue the selected Conversation. The Host fake returns a long `propose_edit` call with 100 synthetic Block IDs. Hold the Worker after the stream commit, before it executes a Tool. Verify all 100 targets in the Run read. The arguments were 21,162 bytes in each sample. Repeat the writing phase. Send 12 concurrent Run reads at each of input, edit submission, undo, switch and stop. These 60 extra reads create contention. They do not represent ordinary author traffic. Stop the Run in the panel, verify cancellation and release the Worker. This exercises a large committed response in an open exchange. It does not measure token cadence or model quality.
3. After the pending wake clears, repeat the writing phase without extra reads. The manuscript returns to the same text after each phase. The cancelled Run and the history of the Author Actions remain. Setup resets the test Project's Challenge counters between phases to fit the accelerated steps.
4. For every profile interrupt a new Author Edit at its Command Challenge after the Local Edit Journal append. Check that the stored text is still unchanged. Reload and wait for the exact recovered text and a new saved Revision. Reload again and verify the same Revision. Export through the Worker. Compare all downloaded bytes with the expected manuscript.

The driver uses the [project setup and Run helpers](../../apps/web/test/support/acceptance.ts) and the [packaged Server harness](../../apps/web/test/support/node-integration.ts). The steps follow the [writing](../../apps/web/test/browser-exact-dist/s2-sustained-writing.integration.test.ts), [undo](../../apps/web/test/browser-exact-dist/s2-undo.integration.test.ts), [interruption](../../apps/web/test/browser-exact-dist/s2-interruption.integration.test.ts), [export](../../apps/web/test/browser-exact-dist/s2-readable-export.integration.test.ts) and [held stream](../../apps/web/test/support/production-run-preview-journey-command.ts) journeys.

## Foreground results

All times are milliseconds, with the median of three samples and the range for save and stop. Input runs from Playwright insertion to observation of the text in the editor. Save starts at the same point and ends at a new saved Revision. Undo ends when the original text returns with a new saved Revision. Change ends when Chapter B is current, editable and saved with the expected text and the switch has ended. Stop ends at the cancelled state in the panel. These include automation and frame scheduling. Input does not measure paint. Stop does not measure an external provider abort.

| Profile | Phase | Input | Save (range) | Undo | Change | Stop (range) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| manual | quiet | 4 | 316 (303–317) | 60 | 99 | — |
| daily | quiet | 3 | 324 (314–327) | 48 | 98 | — |
| daily | busy | 7 | 351 (345–362) | 62 | 82 | 107 (103–109) |
| daily | recovered | 4 | 310 (302–317) | 48 | 98 | — |
| novel | quiet | 5 | 323 (304–556) | 60 | 115 | — |
| novel | busy | 6 | 348 (325–364) | 72 | 76 | 107 (102–110) |
| novel | recovered | 4 | 311 (305–314) | 40 | 81 | — |
| path | quiet | 5 | 322 (320–323) | 62 | 99 | — |
| path | busy | 10 | 341 (340–344) | 64 | 84 | 108 (108–108) |
| path | recovered | 4 | 307 (304–315) | 49 | 87 | — |
| retained | quiet | 4 | 330 (321–330) | 61 | 99 | — |
| retained | busy | 6 | 336 (329–341) | 47 | 82 | 107 (104–108) |
| retained | recovered | 4 | 306 (300–310) | 45 | 99 | — |

## Traffic and process cost

Each cell is a median. Each phase includes checks through the public client. Busy also includes send, observation of the held stream, the extra reads, stop and the cancellation check. Its extra work is intentional. A phase ends when its action checks finish. A later read can finish between phases. Do not add these rows to get a total.

| Profile | Phase | To DB (B) | From DB (B) | To page (B) | Server / Worker CPU (ms) | Server / Worker peak RSS (KiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| manual | quiet | 115,922 | 243,134 | 253,597 | 20 / 0 | 23,856 / 8,832 |
| daily | quiet | 130,200 | 246,594 | 253,944 | 20 / 0 | 25,200 / 13,520 |
| daily | busy | 784,485 | 7,685,422 | 494,260 | 90 / 10 | 30,720 / 13,728 |
| daily | recovered | 121,002 | 244,937 | 255,481 | 20 / 0 | 30,720 / 14,608 |
| novel | quiet | 131,766 | 5,033,554 | 251,044 | 30 / 0 | 47,824 / 13,184 |
| novel | busy | 757,551 | 17,399,788 | 499,536 | 120 / 20 | 55,680 / 12,768 |
| novel | recovered | 97,567 | 7,452,092 | 257,570 | 30 / 0 | 55,872 / 13,792 |
| path | quiet | 152,691 | 249,495 | 253,944 | 20 / 0 | 25,488 / 14,560 |
| path | busy | 758,350 | 7,984,693 | 508,288 | 100 / 10 | 32,224 / 14,768 |
| path | recovered | 110,092 | 243,915 | 255,481 | 20 / 0 | 32,384 / 14,960 |
| retained | quiet | 155,137 | 250,098 | 253,944 | 10 / 0 | 25,296 / 14,352 |
| retained | busy | 789,655 | 7,689,412 | 494,260 | 100 / 10 | 31,152 / 14,544 |
| retained | recovered | 98,380 | 242,008 | 255,481 | 20 / 0 | 31,280 / 15,856 |

## Continuous counters

The writing window starts after setup and includes the gaps between phases. It ends after the return to Chapter A, the cancellation work when applicable and the statistics check. The total window includes Project creation, history setup, writing, interrupted edit, both reloads, export and final checks. It excludes process startup and shutdown. The total sampler runs during the phase samplers. Each cell is a median. The writing column also shows the range.

The driver waits for the expected Chapter and manuscript character counts, zero statistics lag and the end of pending statistics requests. It checks these after setup, after the writing phases, after recovery and after export. It counts requests at start. Navigation clears pending reads of the previous document. A read that ends late can add traffic after its start phase. The counters include late work up to the window end. Future scheduled work is outside the window.

| Profile | Writing from DB (B, range) | Writing statistics requests | Total to DB (B) | Total from DB (B) | Total to page (B) | Total statistics requests | Server / Worker CPU (ms) | Server / Worker peak RSS (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| manual | 243,134 (243,046–245,632) | 3 | 573,972 | 675,664 | 4,447,151 | 12 | 80 / 0 | 24,736 / 10,096 |
| daily | 8,814,047 (8,811,451–8,820,336) | 9 | 2,363,763 | 11,421,841 | 6,657,970 | 19 | 210 / 40 | 30,800 / 14,640 |
| novel | 32,953,634 (32,953,017–32,955,010) | 9 | 12,470,982 | 103,271,316 | 18,891,083 | 43 | 510 / 50 | 70,656 / 31,472 |
| path | 9,138,461 (9,081,610–9,183,538) | 9 | 2,431,088 | 12,074,659 | 6,680,489 | 19 | 230 / 50 | 32,448 / 15,376 |
| retained | 8,817,207 (8,815,326–8,859,040) | 9 | 4,085,258 | 17,016,526 | 6,678,106 | 19 | 240 / 120 | 31,344 / 15,856 |

## Recovery, export and storage

Reload starts after the interrupted request and ends with the recovered text saved. Export runs from the start button through download and file read. Values are medians. Growth is relative to the activated database with its test fixture.

| Profile | Reload (ms) | Export (ms) | File (B) | After setup (B) | At end (B) | Inserted / updated / deleted rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| manual | 370 | 541 | 20,043 | 704,512 | 843,776 | 170 / 107 / 1 |
| daily | 362 | 546 | 20,043 | 1,417,216 | 1,753,088 | 356 / 266 / 1 |
| novel | 363 | 607 | 2,420,295 | 1,925,120 | 2,375,680 | 800 / 542 / 1 |
| path | 378 | 553 | 20,043 | 1,441,792 | 1,843,200 | 347 / 269 / 1 |
| retained | 359 | 542 | 20,043 | 1,753,088 | 2,097,152 | 536 / 458 / 1 |

## What the counters can show

- A loopback TCP relay counts application bytes in each direction for both processes, including listeners. It keeps no payload. It follows the [store traffic recorder](../../crates/storyos-adapter-postgres/src/shared_tests/message_counting_proxy.rs). The relay adds copies and scheduling. Administrative reads and Challenge resets use a separate connection. Chrome DevTools `Network.dataReceived.dataLength` counts resource data received by the page. It excludes the driver's own requests. Neither counter measures billed network traffic.
- The report uses `ps` CPU time differences and maximum sampled resident memory for each process. The sampler waits 80 ms between observations. Short peaks can fall between samples. The sampler accepts macOS `ps` CPU time in `minutes:seconds.hundredths` format. It rejects other formats. Resolution is 10 ms. A zero can mean less than one tick. The [connection pool](../../crates/storyos-adapter-postgres/src/connection_pool.rs) does not expose time waiting for a permit. Pool wait duration, true memory peaks, database CPU and hosted network latency are unavailable. A burst above the pool maximum cannot establish how long a checkout waited.
- The size is the sum of `pg_total_relation_size` for StoryOS user tables, with indexes and TOAST. Whole-run insert, update and delete counts come from `pg_stat_user_tables` after both application processes exit. They include setup, Worker work and resets of the Challenge counters. They measure row operations, exclude WAL and do not give physical write volume. The measured growth cannot predict the size of a real manuscript.

## Unresolved observation for a large active Chapter

One pilot put about 200 kB in each of 12 Chapters, including the active Chapter. The first Run did not reach an observed completed state within 15 s. The cause is unknown. This is a separate open observation. The comparison keeps the active Chapter small. It gives no result for that timeout.

## Checks of the driver

One pilot tried to enable assistance without a model. Others showed an incomplete response, an input above the limit and a browser startup stall. One timed out after interruption at submission. Another missed a Challenge before a verified end of the Chapter switch.

The final driver uses separate setup without AI. It checks all targets, limits startup, waits for the end of arrival and interrupts the Challenge before submission. The pilot measurements are outside this comparison. A further trial could retain an old pending read across a reload. The counter now follows Chrome network request IDs in the active document.

For a failure check, a temporary substitute for `ps` returned `00:00:04` during sampling. The driver rejected the unsupported format. It wrote no result row and both application processes exited. The table generator also rejected two changed inputs. One repeated the first five samples three times. One changed the Conversation length of one daily sample.

## Use of the result

All 15 runs completed the final workload. Each of the 12 busy phases ended with a cancelled Run. Each recovered phase completed the same edit and undo. All 15 interrupted edits reached the expected saved text, kept the same Revision across the second reload and passed the complete export comparison.

- Daily save took 324 ms in the quiet phase, 351 ms under load and 310 ms after it. Later samples can reuse connections. The evidence shows continued writing and recovery. It cannot isolate the cost of contention.
- The [earlier run of the same package](https://github.com/FrankQDWang/StoryOS/blob/d540b7f4153d803b34977d752d8a5e01525c3124/docs/research/evidence/issue-2427/writing.jsonl) had host load from 7.69 to 13.70 and zero to three compiler processes. Its quiet novel reads ranged from 5,029,020 to 7,455,721 bytes. The difference of 2,426,701 bytes is about one copy of the book. The earlier counters omitted work between phases. The host load and measurement method changed. No time or traffic difference between runs is a product gain.
- In this run quiet novel reads ranged from 5,029,467 to 5,035,538 bytes. The continuous novel writing window counted 3,067,137 to 3,068,775 bytes from the database outside the three action windows. The three continuous writing totals differed by at most 1,993 bytes. Use that window to compare writing. The full scenario still ranged from 103,270,745 to 105,695,638 bytes. The slowest quiet save took 556 ms. Three trials cannot establish a typical worst case. The counters cannot assign every byte to a query.
- The median total bytes from the database during writing rose from 8,814,047 to 32,953,634 bytes with the larger manuscript. The page received 1,003,685 and 1,013,150 bytes. These totals include the 60 extra Run reads on the database side only.
- The four-turn path and the extra retained Runs did not show a comparable jump in quiet read bytes. More retained Runs took more storage. Larger histories need separate measurements before a decision about limits.

The benefit is a common comparison for subsequent changes. The cost is a local package build, 15 disposable databases, browser sessions and the measurement overhead. The strongest objection is that compressed text, short histories, a held response and local database access can hide the costs of the personal instance. Use the comparison only for the stated cases. If the driver changes a result or cannot separate an effect from its own overhead, withdraw that comparison. Revert the driver and table generator to remove the added work. No production change, policy change or saving follows from this baseline.
