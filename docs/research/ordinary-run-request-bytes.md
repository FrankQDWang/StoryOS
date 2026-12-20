# Database replies for an ordinary Run read

[Issue 2430](https://github.com/FrankQDWang/StoryOS/issues/2430) changes two result fields. The [decision read](../../crates/storyos-adapter-postgres/src/create_agent_run_read.rs) and [successor read](../../crates/storyos-adapter-postgres/src/agent_run_successor.rs) already omitted `evidence` for an ordinary read. Both still returned the serialized request. Remove `wire.serialized_payload` from these two results. Keep the other fields, including `wire.joinable_block_ids`. The decision query for one selected Model Attempt still takes its full payload under [ADR 0113](../adr/0113-give-the-attempt-evidence-only-in-a-read-of-one-model-attempt-and-compress-the-event-streams-at-the-reverse-proxy.md).

## Repeat

The integration base was `d41e91e074835035f13dae8d61a25ee66f6516fe`. Both query files were unchanged from `a4b7fb1fc8b72b2570318349aaa45fd865303a28`. Use the same [test](../../crates/storyos-adapter-postgres/src/create_agent_run_read_tests.rs) at `e6c608815718bb241a8240a7fc972d7fa3c7256c` for the original queries and at `507c629ace1c2953d5a2e419e2f1d991eaeb362e` for the change. On 2026-12-20 each run used a new local PostgreSQL 17.12 database and the fake Tool loop. The storage executable came from the release package of the base tree `0ce72d41e8ba9545c881cb5381d5080c955a083a`.

```sh
scripts/dev-postgres.sh with cargo test -p storyos-adapter-postgres --lib --all-features -- \
  --ignored --nocapture only_the_read_of_one_model_attempt
```

1. Warm one connection with a Run read and a read of the selected Model Attempt. Compare the original request in the evidence with the stored serialized request. Compare the whole context and the model after removal of the evidence.
2. Give each of the two copies in each row its own marker. Add a Joinable Block to the decision. Read the Run first without a successor, then with a selected successor whose usage differs. Compare each full Run with the first record and the expected changes. Read the selected Model Attempt again.
3. For the large case, add 65,536 spaces at the end of each marked serialized request only. The test database used a trigger before insert or update on `storyos.model_attempts` that set the following value when the serialized text contained `request d2a`. This adds JSON white space and leaves both evidence values intact. The trigger existed only in disposable test databases.

```sql
NEW.payload := jsonb_set(NEW.payload, '{wire,serialized_payload}',
    to_jsonb((NEW.payload #>> '{wire,serialized_payload}') || repeat(' ', 65536)));
```

4. The [recorder](../../crates/storyos-adapter-postgres/src/shared_tests/message_counting_proxy.rs) keeps each database reply before it reaches the driver. Clear its buffer before each read. Count the complete replies, the DataRow messages including framing, and the text fields that contain the Joinable Block list. The three printed lines give the direct Run, Run with a successor, and selected Model Attempt with a successor. The marker order is decision evidence, decision request, successor evidence, successor request. The test with the original queries fails at the marker check. The original decision marker from the serialized request crosses the direct read. With a successor, both serialized markers cross the Run read. Neither evidence marker crosses either ordinary read.

## Measured bytes

Three fresh runs per case and version gave the same counts. All columns give bytes. Each arrow goes from the original value to the changed value. The decision and successor fields are part of the DataRow messages, which are part of the replies.

| Input and read | All replies | DataRow messages | Decision field | Successor field |
| --- | ---: | ---: | ---: | ---: |
| Small, direct | 9,879 → 9,019 | 9,344 → 8,484 | 6,118 → 5,258 | absent |
| Small, with successor | 16,051 → 14,329 | 15,516 → 13,794 | 6,118 → 5,258 | 6,121 → 5,259 |
| Small, one Attempt | 17,105 → 16,243 | 16,795 → 15,933 | 7,566 → 7,566 | 6,121 → 5,259 |
| Large, direct | 75,415 → 9,019 | 74,880 → 8,484 | 71,654 → 5,258 | absent |
| Large, with successor | 147,123 → 14,329 | 146,588 → 13,794 | 71,654 → 5,258 | 71,657 → 5,259 |
| Large, one Attempt | 148,177 → 81,779 | 147,867 → 81,469 | 73,102 → 73,102 | 71,657 → 5,259 |

The stored request text measured 733 and 735 bytes in the small rows and 66,269 and 66,271 in the large rows. The reductions include the key and JSON escaping. The changed ordinary results contained none of the four markers. The selected read kept both decision markers, gave the exact sent content and took neither successor marker. No write, retention rule, protocol or page changed. The figures show only local database traffic.

## Cost and decision

The extra JSON operation can cost time for a small request. On the same two marked rows, use `EXPLAIN (ANALYZE, TIMING OFF, COSTS OFF, SUMMARY ON)` for this aggregate. Replace the expression inside the cast with `payload - 'evidence' #- '{wire,serialized_payload}'` for the other query. Each query formats 4,000 fields without a network transfer of their contents.

```sql
SELECT sum(octet_length((payload - 'evidence')::text))
FROM storyos.model_attempts, generate_series(1, 2000)
WHERE run_id = '018f0000-0000-7001-8000-00000004d2a6'
  AND attempt_role IN ('decision', 'successor');
```

After one warm pair, reverse the order on each of six pairs per database. On two small databases the original median was 138 ms (89–595), and the changed median was 186 ms (118–381). On nine databases with the large inputs, including three early trials of the same expressions, the medians were 494 ms (426–960) and 144 ms (121–246). The shared host had other work. This comparison covers expression cost and text conversion. It cannot predict the duration of a Run read. A separate trial also removed the entire wire and rebuilt it with only the Joinable Blocks or returned the list separately. Both variants need another access to the payload and showed no consistent advantage.

Keep the two projections. The [continuation cases](../../crates/storyos-adapter-postgres/src/agent_run_continuation_tests.rs) check the next request and the permitted Blocks after an edit. The [recovery case](../../crates/storyos-adapter-postgres/src/agent_run_continuation_retrieval_tests.rs) checks exact request reuse and a single successor. The [next request](../../crates/storyos-adapter-postgres/src/agent_run_successor_route_tests.rs) uses the continuation binding of that successor. The [compaction case](../../crates/storyos-adapter-postgres/src/agent_run_compaction_step_tests.rs) still reads the only request copy of the summary, installs it, and sends both Tool results. The summary Attempt has no second copy in evidence.

If the read loses a permitted Block, changes the next request, loses evidence or takes more time than the bytes justify, remove the two `#-` expressions. No data repair is necessary.
