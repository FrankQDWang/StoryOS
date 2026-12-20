# PER-008 diagnostic window trial, 2026-12-20

[Issue 2436](https://github.com/FrankQDWang/StoryOS/issues/2436) tests the JSON Lines of
[ADR 0047](../adr/0047-write-server-and-worker-diagnostic-projections-as-json-lines-to-stderr.md).
The profile is off unless a developer starts it. It has no production setting.

## Run a local trial

Build the package and start the Server on a disposable database.

```sh
make release-package
scripts/dev-postgres.sh with python3 scripts/diagnostic-profile.py server --max-age-ms 60000 --max-bytes 65536
```

Use the loopback URL on stdout. For example, send a GET to `/api/v1/projects` without a session.
Type `summary` in the first terminal to see the counts and time buckets on stderr.
Type `records` to see the recent lines in receipt order and then the summary.
Send EOF to stop. Use `worker` for a Worker or `once` for one pass with a final report.
Add `--debug` for debug lines. The profile uses the host fake and the test session.
Each `with` creates a database. To exercise both processes on the same database, run the HTTP test.

```sh
scripts/dev-postgres.sh with pnpm --dir apps/web exec vitest run --project node-postgresql test/node-postgresql/diagnostic-profile-http.integration.test.ts
```

The profile reads the stderr pipe of this child only. It keeps complete lines in memory and opens no database connection.
The child still generates all the bytes. The profile creates no log file and does not copy the raw stream to the journal.
The limits exclude pipe buffers, the current input, Python objects and reports that the operator sends to a terminal or file.
They have no effect on ordinary process stderr, host journal growth or journal policy.

The byte count includes each UTF-8 newline. The profile discards the oldest line from the lowest available class first.
The order is debug, routine, HTTP refusal, failure or retry, warning, then error.
A line too large for the window cannot displace a smaller line. The loss counts show the class or an oversize input.
Pressure clears after one age limit without a size loss. A recovery count then appears.
One writer can have one more report in the queue. A slow reader can lose reports and see skipped lines that expired or left the window.
The one-pass Worker allows one second for its final report after the child exits.

Age starts at receipt on a monotonic clock. At most eight buckets hold counts with no key per ID or route.
Each expires at the age limit of its first event. The last events can leave the trend up to one bucket early.
Each rate uses the observed part of the bucket. A missing count is zero.
Failures count lines, including HTTP refusals. A fault can give several lines.
The completion retry count uses the final claim attempt number. The elapsed times of nested operations can overlap.

## Measurements

I used the R09 package at `1fbdbc3002146c15c0e2a4829ccc027634c373a1` on a shared Mac with 10 CPUs and 32 GiB of memory.
I used a local disposable PostgreSQL database, a new Project for each session, Server info and Worker debug.
I interleaved three sessions each with direct Server stderr to a temporary file, a 65,536 B and 60 s window,
and the same window with a stalled report reader. I also closed the report pipe in one session.

Each session had five Author Edits before, five during and five after 16,000 HTTP 401 responses on one connection.
Each edit added 40 characters. I timed the client call through acknowledgement, checked the returned text after each edit
and read the Chapter after each Run. All sessions reached 600 characters.
The table gives the median and range in ms for 15 saves per cell, or five with the closed pipe.

| Destination | Before | During | After |
| --- | --- | --- | --- |
| Temporary file | 59.20 (56.62–92.42) | 60.38 (56.64–72.48) | 61.69 (53.38–164.28) |
| Window | 62.59 (57.80–77.71) | 73.76 (61.33–407.11) | 60.46 (56.75–84.70) |
| Stalled report | 60.87 (55.23–83.43) | 61.46 (55.00–107.22) | 61.22 (54.57–90.03) |
| Closed report | 55.26 (54.05–63.05) | 60.62 (59.47–62.53) | 61.67 (59.28–78.44) |

The next table uses the first three direct and three window sessions. Each Worker ran once per case per session.
I measured the peak resident size of the invoked command with `wait4` or `/usr/bin/time -l`.
The profile adds a Python process. These peaks do not give the simultaneous sum for the host.

| Case | Profile input, lines and bytes | Largest line | Retained bytes | Size losses | Peak MiB, direct / profile |
| --- | --- | ---: | ---: | ---: | --- |
| First five saves with setup | 34 / 13,949–13,950 | 746 | 13,949–13,950 | 0 | See full session |
| Full Server session | 16,089 / 4,549,507–4,551,442 | 746 | 65,424–65,425 | 15,857 | 21.69–22.12 / 22.75–24.11 |
| Long Tool input | 17 / 9,623 | 655 | 9,623 | 0 | 12.86–13.84 / 21.73–23.19 |
| Run with 24 Attempts | 192 / 111,041–111,051 | 655 | 64,981–64,984 | 81 debug | 12.36–13.41 / 22.41–23.05 |
| Create and Retrieve recovery | 14 / 7,939–7,941 | 657 | 7,939–7,941 | 0 | 9.94–10.16 / 21.91–22.75 |

The temporary Server file grew by 4,549,333–4,549,505 B. Worker output went to pipes in both cases.
The long fake response included a Tool argument with 7,500 Chinese characters.
The largest stored Attempt items took 23,157 B in PostgreSQL JSON text. The diagnostic lines contained no argument text.
The one-pass recovery took 61–75 ms direct and 120–133 ms with the profile, including process start.

### Foreground cost

The first burst median rose 22%. Server command CPU time per session rose from 0.385–0.415 s to 0.686–0.849 s.
I ran four more pairs in both orders on the same shared host.
For these 20 saves during the burst per path the direct median was 98.08 ms (62.99–230.06).
The window median was 97.43 ms (73.52–118.66). Across all seven pairs the medians were 69.70 and 92.54 ms.
The ranges overlap. The 407.11 ms peak did not recur. These trials cannot exclude a delay from the extra process.
A separate Python profile of 16,001 lines spent 234 ms in record admission, including JSON parsing and classification.
All expiry scans together took 20 ms. The optional report reader does no work on the save path.

### Pressure and recovery

- With four parallel connections I sent 2,048 warm requests and three batches of 12,288 requests.
  The direct path gave 86,673–91,591 refusals/s and the profile gave 147,916–170,004/s.
  The profile counted all 38,912 refusals. Of 10,976,263 B with startup it kept 65,448 B.
  This short pipelined trial tests loss accounting. It does not establish a speed increase.
- For age alone, 758 B in a 65,536 B window expired after 700 ms without size loss.
  For bytes alone, 256 refusals and startup gave 72,395 B within 60 s. A 4,096 B window kept 3,949 B and lost 243 lines.
  With both limits at 700 ms and 4,096 B it kept 3,948 B and lost 243 lines.
  At 760 ms it held zero bytes and showed one recovery. A 50 B window admitted neither refusal and counted both losses.
  Across 22 more requests 90 ms apart the trend stayed within eight buckets and then expired.
- In the HTTP test a refusal survived 12 successful Run reads. After expiry the authorized reader still saw the same Model Attempt.
  The request without a session still gave 401. The profile changes no Operational Record.
- With the two SQLSTATE 40001 faults of the Worker canary, the 4,096 B window kept seven of 21 lines (3,503 of 11,831 B).
  It lost 14 debug lines. Both warnings, the failed dispatch, the successful recovery and one completion retry remained visible.
- During each stalled trial I requested 40 record reports after the first 1,001 refusals and waited until all saves ended before reading.
  The profile counted 39 lost report requests and signalled recovery when it accepted a new one.
- I filled a separate 65,536 B pipe before startup. Direct Server stderr held up Project preparation until I drained the pipe after two seconds.
  With the window, Project setup and a save finished before I read the first report. The save took 125.63 ms.
  Direct Worker stderr held up exit beyond two seconds. The one-pass profile exited in 1.34 s with a full pipe and 0.30 s with a closed pipe.
  Both Runs completed with two Attempts.

## Suggested test values for [PER-008](../../EXPERIMENTAL-TUNING-REGISTER.md)

Start a local session at 65,536 B and 60 s per process. This holds the short writing sample and the two-fault sample.
At the [R09](https://github.com/FrankQDWang/StoryOS/pull/2450) peak of 5.07 MB/s the same space holds only about 13 ms of equal-priority lines.
Use the trend to see the scale of the loss. A smaller limit can also discard a warning.
No production value has approval. The author must approve a versioned policy before production use.
Stop the profile and run the ordinary package to reverse the trial. Stop if writing suffers repeated interruptions,
the measured fault case loses a warning, recovery changes or a diagnostic line discloses private data.
