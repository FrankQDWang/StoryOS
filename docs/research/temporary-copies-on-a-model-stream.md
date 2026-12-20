# Temporary copies on a model stream

For [Issue 2433](https://github.com/FrankQDWang/StoryOS/issues/2433), keep both changes. With 64 events per provisional batch and 131,072 bytes in the final message, borrowing alone reduced the median peak resident memory of the Worker from 56.12 to 40.80 MiB. A separate comparison of the original Worker with both borrowing and the Run lock projection gave 46.20 and 35.45 MiB. The peak ranges did not overlap. With one event per batch and the same final message, the medians differed by only 0.84 MiB. There is no clear memory benefit for a short response.

The [stream sink](../../crates/storyos-application/src/model_stream_commit.rs) borrows a new batch and its reference for the immediate attempts. If those attempts fail from contention, the sink keeps the pending values. It appends later events once to a pending batch because the store accepts one ordered slice. A later reference replaces the pending reference. A stop clears both. No change to the stream interface, time interval, event bound or retry policy is necessary.

The [Run lock](../../crates/storyos-adapter-postgres/src/agent_run_phase_lock.rs) has one query. A stream commit omits the active Attempt payload in this query and gets only the two stop checks from the helper. It still locks the undecided target Attempt next, reads its items and checks the stop conditions in the [store](../../crates/storyos-adapter-postgres/src/agent_run_dispatch.rs). Other callers still get the full phase. This keeps the lock order of [ADR 0058](../adr/0058-commit-model-stream-events-in-a-read-committed-transaction.md).

## Worker comparison

The [repeat procedure](evidence/issue-2433/repeat.md) uses the real Worker, gateway and PostgreSQL store. A local change to the Host fake supplies the same stream at each revision. For each size it sends four provisional batches for one message ID, an empty batch, then the final message and the finish call. With 64 events per batch the message grows by 1 or 512 ASCII bytes per event. With one event it grows by 64 or 32,768 bytes. All [96 observations](evidence/issue-2433/worker.jsonl) gave a completed Run, the same 76-byte advisory answer, and two stored items. The first was the one complete message with the exact expected text.

Each row gives six observations per version. In each of three fresh databases the order for each size was original, final, final, original. The table gives medians with minimum and maximum values in parentheses. Time is the sum of the six awaited sink calls. It excludes input generation and final settlement. The resident peak is for the whole Worker process, including startup and settlement.

| Final message | Events per provisional batch | Original peak MiB | Final peak MiB | Original time ms | Final time ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 256 B | 64 | 17.60 (17.38–17.75) | 17.50 (17.08–18.00) | 10.13 (9.32–10.89) | 10.51 (9.40–12.05) |
| 131,072 B | 64 | 46.20 (38.61–49.34) | 35.45 (32.09–37.61) | 33.40 (29.84–38.12) | 28.41 (27.13–30.45) |
| 256 B | 1 | 17.73 (17.38–18.92) | 17.36 (17.19–17.86) | 10.24 (9.48–12.10) | 9.37 (9.08–10.16) |
| 131,072 B | 1 | 20.85 (20.64–20.94) | 20.01 (19.73–20.34) | 27.30 (25.90–30.86) | 26.52 (25.27–27.73) |

The short response with full batches cost 0.38 ms more at the median. The time ranges overlap in all four comparisons. Median Worker CPU time with full batches stayed at 0.07 and 0.10 seconds for the two sizes. Elapsed time for the whole process includes start delays up to a total of 0.55 seconds in these two comparisons. A shared host, local database and synthetic batches cannot establish a time saving on a hosted model.

We used macOS 15.6.1 on arm64, Rust 1.98.1, the Cargo dev profile, Node 24.16.0, and the repository PostgreSQL fixture. The Server and storage package used the [original tree](https://github.com/FrankQDWang/StoryOS/tree/76559e30f6bea70efb688cd1f35adecb048779e1). The Worker changes were separate.

- `original` is `76559e30f6bea70efb688cd1f35adecb048779e1`. `borrow` is `650a5a066e7bd106c6d73b2744d19153116671af` with only the change to ownership. `final` is `d4cc7f7fbb5a330b8d6f298b1b3edffa5687cb73` with both changes. The pair name with `small` uses one event per batch.
- The first comparison of `original` and `borrow` with full batches gave long response peaks of 56.12 and 40.80 MiB at the median. Their ranges were 47.05–58.34 and 34.98–42.16 MiB. The median times were 58.48 and 59.35 ms. Short response peaks were 19.16 and 19.19 MiB.
- In a separate comparison, `project` was the local trial of the same SQL change on top of `borrow`, before the lock helper returned only the stop checks. The median long response peaks were 38.07 and 34.22 MiB for `borrow` and `project`, with overlap. The short response peaks were 17.90 and 17.84 MiB. Host load varied between groups. Compare only versions from the same group. Do not add the differences.

## Copies and traffic

Count only the generated message text in the extra copy of the Gateway. With full batches the original sink copied the sum of lengths 1 through 256, plus 256 for the complete message, times the growth per event. This gives 33,152 or 16,973,824 bytes. With one event per batch the counts were 896 and 458,752. The new sink copied zero of these bytes on successful immediate commits. These are counts from the input and the copy operation. They exclude the adapter, store, allocator and other fields. A local check of the text buffer address at the producer and store failed on the original sink and passed through two immediate retries on the new sink.

We repeated the [seven calls of Issue 2432](quiet-model-stream-commits.md#repeat-the-comparison) with the same local counters in three databases per version. This is a separate workload. All [database counts](evidence/issue-2433/database.jsonl) agreed. The trial and final query gave the same counts.

| Interval | Original bytes sent | Final bytes sent | Original bytes received | Final bytes received |
| --- | ---: | ---: | ---: | ---: |
| Quiet after short replacement | 514 | 521 | 9,855 | 3,517 |
| Quiet after 131,072 bytes | 514 | 521 | 272,252 | 134,579 |
| All seven calls | 138,436 | 138,485 | 330,180 | 155,051 |

Each Run lock now sends one extra Boolean parameter, also for full phase reads. It cost 7 bytes per call here. The seven calls still used 25 Execute messages, 14 simple queries, two preparations and 34 waits. All three quiet calls gave zero updates and zero Run Wake Notifications. Four changes gave four updates and four notifications. The Run lock still transfers the Context Assembly payload and the Worker decodes it. PostgreSQL also reads the selected items to find the author message. Longer selected passages can cost more on each commit. The Attempt lock still transfers the stored items and the Worker decodes them. That cost grows with the response length. Skipping that decode would need separate evidence for damaged data.

## Interruption and reversal

The [gateway cases](../../crates/storyos-application/src/model_stream_commit_tests.rs) use a controlled clock. Each starts a new Create and checks the dispatch claim before any stream commit. Two failed attempts before success give two waits and one durable batch. With nine failed attempts, two items, a reference and a third item wait through six delays. The next empty interval commits them in order exactly once. A fourth item commits separately. A deferred reference followed by an item can also commit at the end before the observation. Four consecutive deferrals continue. The fifth stops after ten waits in all. Other failures stop at once.

The cancellation case commits one item. A second item and a reference wait for retries. A committed cancellation on the third item stops the stream and leaves only the first item durable. The sink does not retry at the end. The gateway records one refused Abort for the cancelled Attempt. The [store cancellation case](../../crates/storyos-adapter-postgres/src/agent_run_abort_tests.rs) also keeps the later result as evidence. The [payload case](../../crates/storyos-adapter-postgres/src/stream_commit_payload_tests.rs) checks full payloads, first reference, replacement order, and repair of missing, null or non-array items. The [contention case](../../crates/storyos-adapter-postgres/src/stream_commit_contention_tests.rs) and [Subrun case](../../crates/storyos-adapter-postgres/src/subrun_control_tests.rs) check lock order, fences and the parent lease.

Keep the borrow while the peak benefit on large batches persists. Revert the sink change if a deferred item or reference can be lost or repeated. Keep the projection for its independent traffic saving. Restore the full phase call and the previous query if the checks diverge or the extra parameter costs more than the data it saves. Neither change needs a migration.
