# One read of the ToolCalls for a Run

[Issue 2431](https://github.com/FrankQDWang/StoryOS/issues/2431) compares the current Run read and the Conversation read. Start at `e8844556e026f1eb4cff6b2381aac5148dbd412e`. The three source files of the read had not changed since `a4b7fb1fc8b72b2570318349aaa45fd865303a28`. The comparison uses local disposable PostgreSQL databases with the fake destination. It sends no model request to a service.

## Which reads can share the rows

The [group of shown data](../../crates/storyos-adapter-postgres/src/create_agent_run_read_groups.rs) used to request ToolCalls three times for each Run. All three requests used the same statement, Project Scope, Run ID, seven columns and order. Only the revision sets differed. A call of `load_skill` came back twice. The separate [first Skill selection](../../crates/storyos-adapter-postgres/src/agent_run_skill_uses.rs) still reads the first decision manifest, even if the Run has no calls.

The [shared read](../../crates/storyos-adapter-postgres/src/agent_run_tool_uses.rs) takes the Tool Use revisions, which include `load_skill`, and the revision of `update_plan`. Its SQL still orders the calls by RunStep and call position. It asks Core for the part of each result to return. For example, a Chapter read needs at most two lines and a Memory search needs all lines. A Skill load and a plan need no result text. The filters for the three Core rules keep the order and borrow each argument from the same list. A Conversation still asks only for the Runs inside its limit. The Subrun read keeps its own revision set.

## Comparison

We kept the shared read of `2260ac1654fbcc1b6443d4fa7603b4000f43c91d`. It reduced the database work and the replies without changing the number of waits. The elapsed times overlapped. The measured version added five lines in all to three production files. After the comparison we restored the order of error propagation and clarified the module descriptions. The query, filters and Core rules did not change. It needs no additional connection, stored copy, index or cache.

### Replies and waits

Each [sample](evidence/issue-2431/reads.jsonl) covers an entire read on a connection with prepared statements. Execute counts are the number of statements in the extended protocol. Each case also sent two simple queries, for the transaction start and commit. The `protocol` count is the number of simple Query messages and Sync messages other than a Sync after Close. It is **not** the number of waits. The [wait counter](../../crates/storyos-adapter-postgres/src/statement_cache_waits.rs) counts one wait when the task sends a request with no earlier request still waiting for an answer. The first group of reads already sent the three history queries together.

| Read | Execute before | Execute after | Reply bytes before | Reply bytes after | Waits on both |
| --- | ---: | ---: | ---: | ---: | ---: |
| No ToolCall | 20 | 18 | 8,715 | 8,665 | 6 |
| Skill selection, load and refusal | 20 | 18 | 18,487 | 18,108 | 6 |
| Search, Chapter read, search | 20 | 18 | 17,883 | 17,833 | 6 |
| Three versions of the plan | 20 | 18 | 17,769 | 17,719 | 6 |
| Newest two Runs of six | 29 | 25 | 3,655 | 3,555 | 5 |
| All six Runs | 83 | 71 | 12,270 | 11,641 | 6 |

Each Run saved two executions. Without a Skill load, the reply fell by 50 bytes in this fixture. For two load calls, including one refusal, the earlier read also sent 329 bytes of repeated rows. The six Runs saved 629 bytes. Adding 131,072 letters and a marker after the used part of each of five results did not change the reply sizes. No reply contained the marker. This compares received traffic only.

### Time of the whole read

We ran three batches of 8, 12 and 12 pairs. We alternated which version ran first, with the earlier version first at the start of batches 1 and 3. Each value in the table uses the median of five direct reads in one half of a pair. The table gives the median and range of those 32 values in microseconds. The last column counts the pairs in which the shared read took less time. We sampled the host load and compiler count before each half. One-minute load ranged from 8.91 to 12.85. No sample saw a Rust compiler. Other work shared the host.

| Read | Earlier | Shared | Shorter time in 32 pairs |
| --- | ---: | ---: | ---: |
| No ToolCall | 4,749 (4,127–9,019) | 4,711.5 (3,800–7,339) | 21 |
| Skill | 2,374.5 (1,989–4,310) | 2,323.5 (1,938–7,311) | 14 |
| Search | 2,495 (2,003–5,240) | 2,421.5 (1,883–4,889) | 18 |
| Plan | 2,425.5 (1,974–3,147) | 2,418 (1,732–23,006) | 15 |
| Newest two Runs | 4,097 (3,563–8,181) | 4,141.5 (3,295–15,533) | 17 |
| All six Runs | 6,103.5 (5,357–12,754) | 6,134.5 (4,842–17,977) | 17 |

The first batch gave longer median times with the shared read for all six cases. In the next two batches that direction did not hold for the Skill or for all six Runs. The plan still took more time at the median of each batch. In pair 5 of batch 2 its median was 23,006 microseconds. We could not assign the extra time to a cause. The medians across all pairs and the medians by batch weight these samples differently. These results do not establish a speed gain.

### Database work of the history alone

The [plan samples](evidence/issue-2431/history.jsonl) compare the sum of the three earlier queries and one shared query. There were 30 pairs per case, after four warm pairs. The shared buffer counts held in each pair. Each plan reported zero shared blocks read. A hit can refer to the same buffer more than once. Execution time is the time that PostgreSQL reported with instrumentation. It excludes planning, reply transfer and client processing.

| Run | Buffer hits before | Buffer hits after | Earlier execution in µs, median (range) | Shared execution in µs, median (range) |
| --- | ---: | ---: | ---: | ---: |
| No ToolCall | 3 | 1 | 30 (27–147) | 10 (9–88) |
| Skill | 23 | 9 | 45 (38–72) | 16.5 (14–23) |
| Search | 23 | 13 | 99 (97–116) | 79.5 (77–93) |
| Plan | 21 | 11 | 36 (35–43) | 16 (15–23) |

The main objection is that each client filter now scans a longer list. The combined list can live until the other reads of the group finish. We did not measure peak memory or the CPU cost of those filters. The smaller database work and replies, with the same rules and SQL, support the change. Restore the separate reads if a required revision drops out, if the result gets wider or if a larger workload shows a repeatable cost that outweighs those savings.

## Repeat the comparison

Use the repository test build with the same storage executable for both versions. We used the package from tree `d2cb49a3107b28fa32b9a2bf9783723192f0a22b`, the tree of the integration base. Use only the synthetic fixture in a new database for each batch.

```sh
scripts/dev-postgres.sh with cargo test -p storyos-adapter-postgres --lib --all-features -- \
  --ignored --nocapture create_agent_run::read_wait_tests:: \
  the_read_of_a_conversation_with_2_runs the_read_of_a_conversation_gives_each_kind \
  a_failed_read_of_the_data_of_one_run agent_run_tool_uses:: agent_run_skill_uses::
```

The [Run wait cases](../../crates/storyos-adapter-postgres/src/create_agent_run_read_wait_tests.rs) failed with the new counts on the original code. They saw 20 and 22 Execute messages instead of 18 and 20. Both saw the expected six waits. For a local comparison, keep the original counts in the earlier test binary. Use the same [six-Run fixture](../../crates/storyos-adapter-postgres/src/create_agent_run_conversation_read_tests.rs) from the revised code in both binaries.

1. In a local test, use the completed Run with no ToolCall and the six-Run fixture. Read the current Run with no call, the Skill Run, the Run with interleaved manuscript calls and the plan Run. Also read that Conversation with limits 2 and 64. Use `read_agent_run` with `Current` and `read_project_conversation` with no named end. With the Project Scope of the first fixture, the other Run and its Conversation must both give no record.
2. Compile each version with `cargo test -p storyos-adapter-postgres --lib --all-features --no-run`. Keep the two test binaries separately. Use `scripts/dev-postgres.sh with` to run them in one disposable database. Populate the fixtures once. Compare all returned fields with the earlier read of the same rows. For the local comparison we kept the complete debug form of the synthetic values only in the test directory. The retained samples include no such values.
3. Before the timed pairs, extend the settled results of one Skill load, one Chapter read and three plan updates in the test fixture. Append a line break, a line of text, a line break, a unique marker and 131,072 letters. Set the stored size and digest to match. Compare the answers again. Check the marker against the actual database replies. The first batch checked the small results on the original version and the large results on both. The other batches checked both sizes on both versions.
4. In each half of a pair start one reader on the direct runtime URL and another on the URL of [recording_proxy](../../crates/storyos-adapter-postgres/src/shared_tests/message_counting_proxy.rs). Warm both with one read of each case before its five samples. Clear the proxy counts and replies. Use `counted` around the read through the proxy. Record Execute, simple Query, protocol count, length of replies and waits. Check that the Parse list is empty. Then time the direct read alone with `Instant`. Both answers must equal the warm answer. The `direct_us` arrays keep the five times in each pair. The last row of each batch gives the one-minute load and count of compiler processes in order.
5. Separately take the SQL of `stored_calls` from the proxy Parse list on the first read. In a read-only transaction in the same Project Scope, prefix the statement with `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)`. Use the same parameters and result parts. Alternate the old revision sets (Skill load, Tool Uses, plan) with their union. Sum the first shared buffer counts and execution times across the statements of each version. Do not include the planning buffer counts.

We also ran the fixture from the start with each version. The [RunStep requests](../../crates/storyos-adapter-postgres/src/shared_tests/agent_run_steering.rs) had the same decision position, decision kind, author message, Tool choice and ordered output call IDs for the Skill, manuscript and plan cases. This compares those fields only. The [plan test](../../crates/storyos-adapter-postgres/src/agent_run_plan_tests.rs) also checks the plan before each new request. In another disposable check we cleared the Skill requirements of the later decision manifest in the Skill Run. Both versions still gave the selection from the first manifest and the settled load. The refused load gave neither a Skill Use nor a Tool Use.
