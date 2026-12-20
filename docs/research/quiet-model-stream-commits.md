# Quiet intervals of a model stream

[Issue 2432](https://github.com/FrankQDWang/StoryOS/issues/2432) keeps the cancellation check that runs when a model sends no new event. On `e688aeb385c4f9d661eb71d0dd9949da9f7e1af2` each check also replaced the items on the Model Attempt and notified Run Watches, even when nothing changed. On `3d478954f884e3c77c34fb167ed3610da89b72bd` a quiet interval commits the checks without a write when the Attempt has an item array and the batch has no event or response reference.

The [store](../../crates/storyos-adapter-postgres/src/agent_run_dispatch.rs) keeps the read committed transaction of [ADR 0058](../adr/0058-commit-model-stream-events-in-a-read-committed-transaction.md). It locks the fenced Run first and the undecided Attempt second. The check comes after cancellation, settlement and the decode of the stored items. An absent, null or non-array value still goes through the merge. Each is repaired to an empty array on an empty batch. The first reference still commits without an item. An arrival with events still goes through the merge even if it repeats a value.

## Writes and Run Wake Notifications

We ran the [payload case](../../crates/storyos-adapter-postgres/src/stream_commit_payload_tests.rs) in three disposable databases per version. It uses the fake destination and the real store. Each batch runs in a separate transaction. The test compares the row version (`xmin`) before and after each commit, as well as the entire payload. A separate [listener](../../crates/storyos-adapter-postgres/src/shared_tests/wake_probe.rs) counts the `storyos_run` notifications up to a marker after that commit. The local measurement also counted the database replies that reported one updated row. The three runs per version agreed.

| Batch | Updated rows before / after | Run notifications before / after | Waits before / after |
| --- | ---: | ---: | ---: |
| No event after dispatch | 1 / 0 | 1 / 0 | 7 / 5 |
| Two new items | 1 / 1 | 1 / 1 | 5 / 6 |
| Replace the first item | 1 / 1 | 1 / 1 | 5 / 5 |
| No event after the replacement | 1 / 0 | 1 / 0 | 5 / 4 |
| First reference only | 1 / 1 | 1 / 1 | 5 / 5 |
| Replace the first text with 131,072 bytes | 1 / 1 | 1 / 1 | 5 / 5 |
| No event after the long text | 1 / 0 | 1 / 0 | 5 / 4 |
| Total | 7 / 4 | 7 / 4 | 37 / 34 |

The first real write now pays for statement preparation if the first interval was quiet. It took one more wait in this case. Each sequence prepared two statements in all. The sequence still sent two simple queries per commit. It sent 25 Execute messages, down from 28. Other writes, including lease renewal, can still notify a Run Watch.

## Database traffic

The following ranges cover all three runs. Each entry gives bytes before and after the change. The proxy covers the runtime connection during the calls only. It excludes the admin reads of the fixture and the separate listener.

| Interval | Sent before | Sent after | Received before | Received after |
| --- | ---: | ---: | ---: | ---: |
| Quiet after the short replacement | 1,107–1,110 | 514–517 | 9,880 | 9,855 |
| Quiet after the long replacement | 132,169–132,172 | 514–517 | 272,277 | 272,252 |
| All seven calls | 270,900–270,921 | 138,436–138,457 | 330,255 | 330,180 |

The long response still costs a large read. The Run phase loads the active Attempt payload. The second lock reads the current items of the target Attempt. The change avoids the serialization and transfer of an unchanged array back to the database. We did not measure CPU, peak memory, disk growth, physical I/O or time saved. The lock and read cost remains at each interval.

## Check the stop and recovery paths

- The [contention case](../../crates/storyos-adapter-postgres/src/stream_commit_contention_tests.rs) holds the Attempt row. While the append waits for that row, another transaction cannot take the Run row with `FOR UPDATE SKIP LOCKED`. The case does this with progress and with no events. A cancelled Run gives a stale fence on the old claim and the committed cancellation on the current claim.
- The [Subrun case](../../crates/storyos-adapter-postgres/src/subrun_control_tests.rs) finds the claimed Subrun of this parent through its Subrun Request. The parent already has a Decision. Only the Subrun accepts the empty batch with no reference. After the parent lease expires, the same Subrun fence gives a stop even before the new Worker claim. The new claim continues the same Subrun.
- The [Gateway case](../../crates/storyos-application/src/model_stream_commit_tests.rs) exhausts the retries of the item batch and of the first reference. The next interval has no new event. The store still receives the pending items and the reference together. The [stalled stream](../../crates/storyos-adapter-volcengine-responses/src/stream_tests.rs) stops at the next interval with an empty batch.
- The [store tests](../../crates/storyos-adapter-postgres/src/run_wake_notification_tests.rs) use real notifications for progress of the Run and Subrun, cancellation, lease renewal and settlement. The [Server tests](../../crates/storyos-server/src/run_watch_tests.rs) use a controlled clock and answers. At 5 seconds the Run becomes claimed. At 10 seconds a signal gives the new Run Preview at once. In a separate case with no listener, the quiet read shows the longer preview at 15 seconds and settlement at 30 seconds. In both cases the preview changes while the Run stays claimed. The store and Server tests check the two sides of the notification separately.

## Repeat the comparison

Use the same release storage executable and a new database per run. We used the package from tree `6ee2248e16c678eca80767e9bba31f212e728d50`, the tree of the integration base.

```sh
scripts/dev-postgres.sh with cargo test -p storyos-adapter-postgres --lib --all-features -- \
  --ignored --nocapture a_stream_commit_keeps_the_attempt_payload \
  a_stream_commit_beside_the_work_of_another_run a_lost_lease_of_the_parent_continues_the_same_fourth_subrun
```

1. Use the revised tests on both versions. Remove only the new early return for the original behavior. The seven calls then all change the row version and give one Run notification each. The assertion for the quiet calls fails. To continue through the repair cases on that version only, expect one update and one notification on each quiet call.
2. For [local counts](evidence/issue-2432/commits.jsonl), pass the runtime URL to [recording_proxy](../../crates/storyos-adapter-postgres/src/shared_tests/message_counting_proxy.rs) and its URL to `PostgresProjectReader::new` for the payload case. In the client message loop after startup, add the header length and body length to a local counter before forwarding each message. Clear the counter, the message counts and the reply buffer before each append.
3. Run the append through [counted](../../crates/storyos-adapter-postgres/src/statement_cache_waits.rs). Record the number of waits, sent bytes, length of the reply buffer and counts of Execute, simple Query and Parse messages. In this fixture the only possible update in one append is on the target Attempt. Check for the command tag `UPDATE 1` with its terminating zero in the replies. Compare this count with the change of row version and the independent notification count. Each array in the samples follows the order of the seven calls above.

Remove the early return if it hides a stop, skips a repair, loses a reference or a pending item, or prevents a Run Watch from getting a change. No stored record or trigger needs conversion.
