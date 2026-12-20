# Writing and recovery as a novel grows

[Measure writing and recovery as a novel grows](https://github.com/FrankQDWang/StoryOS/issues/2427) supplies the original comparison for the [optimization criteria](../design/optimization-criteria.md). The planning commit and the execution start were the same. The package had source commit `a4b7fb1fc8b72b2570318349aaa45fd865303a28`, tree `aba6e61e9d841ec9225862e10ca9a40fb7601435` and Web manifest `sha256:eee30c38461d29b5dcab534e2fac6c17f03088cf5c7f1b900f97981617c0aa75`. This is one original population, recorded on 2026-12-20.

## Repeat the comparison

Use a clean checkout with Chrome, Docker and the build tools. From the root run the following commands on the integrated commit. On the original commit, replace the copy command with a copy of the same [driver](../../scripts/measure-writing.mjs) and [table generator](../../scripts/summarize-writing.py) from this change into `target/`. The driver checks both Git identities against the package. Each invocation needs the new disposable container of `scripts/dev-postgres.sh with`.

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

Compare each profile and phase with its three [original rows](evidence/issue-2427/writing.jsonl). Keep the same workload, cache conditions, measurement boundaries and order. Keep failures. Check the exact text, Revision and cancellation outcomes before comparing costs. Use the range of the original samples to judge variation. Repeat a doubtful difference under matched host load before assigning it to a change. Compare each batch with its own start too.

## Conditions

- macOS 15.6.1 arm64, 10 logical CPUs, 32 GiB RAM, Docker 29.8.2, PostgreSQL 17.12 from the [pinned pgvector image](../../scripts/lib/controlled-postgres.sh), Rust 1.98.1, Node 24.16.0, pnpm 11.21.0, Playwright 1.62.1 and headless Chrome 159.0.8154.110 at 1487 × 1058.
- The packaged Web Client used a separate Server and Worker with pools of 8 and 4 and their listeners, as in the [connection budget](../operations/hosted-personal-instance.md#the-connection-budget). The database ran locally in Docker over loopback. The disposable database turns off `fsync`, `synchronous_commit` and `full_page_writes`. The reload checks client recovery. It cannot establish durable recovery from a host failure.
- Each sample started a new container, Server, Worker and browser context. Setup warmed application caches and the connection pools. The phases shared them in order. The package and Docker image were already built. The host file cache was not cleared. Other builds and checks shared the host. The raw rows give the one-minute host load and counts of Rust compiler and Clippy processes before history setup and after export. They do not isolate the effect of these tasks.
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
| manual | quiet | 5 | 327 (325–378) | 80 | 98 | — |
| daily | quiet | 6 | 355 (328–399) | 112 | 109 | — |
| daily | busy | 9 | 386 (342–397) | 98 | 120 | 109 (106–120) |
| daily | recovered | 5 | 310 (303–325) | 62 | 97 | — |
| novel | quiet | 6 | 296 (291–329) | 48 | 97 | — |
| novel | busy | 13 | 344 (326–375) | 60 | 96 | 106 (105–121) |
| novel | recovered | 4 | 313 (299–314) | 61 | 98 | — |
| path | quiet | 6 | 329 (323–345) | 67 | 97 | — |
| path | busy | 10 | 377 (353–416) | 97 | 112 | 107 (107–110) |
| path | recovered | 7 | 339 (306–368) | 82 | 105 | — |
| retained | quiet | 5 | 309 (306–335) | 64 | 98 | — |
| retained | busy | 8 | 340 (326–387) | 65 | 83 | 108 (102–118) |
| retained | recovered | 5 | 295 (294–321) | 61 | 96 | — |

## Traffic and process cost

Each cell is a median. Each phase includes checks through the public client. Busy also includes send, observation of the held stream, the extra reads, stop and the cancellation check. Its extra work is intentional. The phase totals cannot identify a single slow query.

| Profile | Phase | To DB (B) | From DB (B) | To page (B) | Server / Worker CPU (ms) | Server / Worker peak RSS (KiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| manual | quiet | 120,370 | 245,036 | 253,597 | 40 / 0 | 23,872 / 8,720 |
| daily | quiet | 145,882 | 248,125 | 249,986 | 30 / 0 | 25,296 / 15,568 |
| daily | busy | 761,420 | 7,713,608 | 494,260 | 130 / 20 | 28,304 / 14,816 |
| daily | recovered | 102,694 | 243,178 | 255,481 | 30 / 0 | 28,304 / 15,552 |
| novel | quiet | 122,722 | 7,455,684 | 256,044 | 30 / 0 | 48,096 / 15,296 |
| novel | busy | 790,591 | 17,378,086 | 499,536 | 130 / 10 | 53,744 / 15,744 |
| novel | recovered | 110,168 | 7,454,175 | 257,570 | 40 / 0 | 52,640 / 16,048 |
| path | quiet | 149,551 | 248,644 | 253,944 | 30 / 0 | 24,912 / 14,416 |
| path | busy | 777,713 | 7,926,695 | 508,288 | 140 / 10 | 29,168 / 15,632 |
| path | recovered | 98,597 | 240,363 | 254,160 | 30 / 0 | 29,168 / 16,432 |
| retained | quiet | 138,469 | 247,315 | 253,944 | 20 / 0 | 25,648 / 14,944 |
| retained | busy | 784,705 | 7,688,581 | 494,260 | 110 / 10 | 30,576 / 15,136 |
| retained | recovered | 116,343 | 244,585 | 255,481 | 20 / 0 | 30,576 / 15,664 |

## Recovery, export and storage

Reload starts after the interrupted request and ends with the recovered text saved. Export runs from the start button through download and file read. Values are medians. Growth is relative to the activated database with its test fixture.

| Profile | Reload (ms) | Export (ms) | File (B) | After setup (B) | At end (B) | Inserted / updated / deleted rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| manual | 373 | 552 | 20,043 | 696,320 | 843,776 | 170 / 107 / 1 |
| daily | 384 | 540 | 20,043 | 1,417,216 | 1,777,664 | 356 / 266 / 1 |
| novel | 388 | 598 | 2,420,295 | 1,933,312 | 2,359,296 | 800 / 542 / 1 |
| path | 371 | 554 | 20,043 | 1,441,792 | 1,794,048 | 347 / 269 / 1 |
| retained | 363 | 551 | 20,043 | 1,744,896 | 2,072,576 | 536 / 458 / 1 |

## What the counters can show

- A loopback TCP relay counts application bytes in each direction for both processes, including listeners. It keeps no payload. It follows the [store traffic recorder](../../crates/storyos-adapter-postgres/src/shared_tests/message_counting_proxy.rs). The relay adds copies and scheduling. Administrative reads and Challenge resets use a separate connection. Chrome DevTools `Network.dataReceived.dataLength` counts resource data received by the page. It excludes the driver's own requests. Neither counter measures billed network traffic.
- The report uses `ps` CPU time differences and maximum sampled resident memory for each process. The sampler waits 80 ms between observations. Short peaks can fall between samples. CPU time has 10 ms resolution. A zero can mean less than one tick. The [connection pool](../../crates/storyos-adapter-postgres/src/connection_pool.rs) does not expose time waiting for a permit. Pool wait duration, true memory peaks, database CPU and hosted network latency are unavailable. A burst above the pool maximum cannot establish how long a checkout waited.
- The size is the sum of `pg_total_relation_size` for StoryOS user tables, with indexes and TOAST. Whole-run insert, update and delete counts come from `pg_stat_user_tables` after both application processes exit. They include setup, Worker work and resets of the Challenge counters. They measure row operations, exclude WAL and do not give physical write volume. The measured growth cannot predict the size of a real manuscript.
- A pilot with all Chapters at about 200 kB did not observe a completed first Run within 15 s. The cause was unresolved. The fixed foreground Chapters in this comparison isolate growth elsewhere in the book. They leave the large active Chapter untested. Other pilots exposed an attempt to enable assistance during setup without a model, an incomplete scripted response and a script above the input limit, a browser startup stall, a timeout after interruption at submission and a missing Challenge before a switch had a verified end. The final driver uses separate setup without AI, checks the complete target list, limits startup, waits for the end of arrival and cuts the Challenge before submission. The pilot measurements are outside this comparison.

## Use of the result

All 15 runs completed the final workload. Each of the 12 busy phases ended with a cancelled Run. Each recovered phase completed the same edit and undo. All 15 interrupted edits reached the expected saved text, kept the same Revision across the second reload and passed the complete export comparison.

- Daily save took 355 ms in the quiet phase, 386 ms under load and 310 ms after it. The first two ranges overlap. The later sample can reuse connections from the busy phase. The evidence shows continued writing and recovery, with no reliable estimate of the cost of contention alone.
- The larger book increased the median bytes from the database during quiet writing from 248,125 to 7,455,684. The page received about a quarter of a megabyte in both cases. Test repeated manuscript reads before attributing this cost to the Web Client.
- The four-turn path and the extra retained Runs did not show a comparable jump in quiet read bytes. More retained Runs took more storage. Larger histories need separate measurements before a decision about limits.

The benefit is a common comparison for subsequent changes. The cost is a local package build, 15 disposable databases, browser sessions and the measurement overhead. The strongest objection is that compressed text, short histories, a held response and local database access can hide the costs of the personal instance. Use the comparison only for the stated cases. If the driver changes a result or cannot separate an effect from its own overhead, withdraw that comparison. Revert the driver and table generator to remove the added work. No production change, policy change or saving follows from this baseline.
