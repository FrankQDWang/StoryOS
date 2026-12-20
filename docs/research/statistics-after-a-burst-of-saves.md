# Statistics after six saves during a slow read

[Issue 2429](https://github.com/FrankQDWang/StoryOS/issues/2429) tests the daily and novel texts of the [original writing comparison](writing-and-recovery-as-a-novel-grows.md). We kept one pending automatic refresh per slow read. An open of a Project, a Chapter change or a new tree revision can start its own read at once. The Web Client still counts the text of the shown Chapter locally.

## Repeat

Use a clean source and the environment of the original comparison. These are the sources of the two release packages on 2026-12-20.

- Earlier package, commit `d8b62b3b231f4b7f50f2925245fc32a2b1edaeae`, tree `9972a7b4c8c6b7eeeff53d499f5df4b021690049`. This is the tree of the integration base for the experiment.
- Candidate, commit `7b79916e10884b937634885fca40e6a1fd67e7fc`, tree `ec523d03e22c0857fe214c0865583e854050b5f1`.

Copy the [writing driver](../../scripts/measure-writing.mjs) and the [statistics case](../../scripts/measure-statistics.mjs) from the candidate into `target/` on both sources. Build each release once. Repeat the two profiles three times on each release. Use earlier then candidate for the first two pairs and candidate then earlier for the third. Start a fresh database, Server, Worker and browser for each profile.

```sh
set -e
make release-package
for profile in daily novel; do
  scripts/dev-postgres.sh with node target/measure-writing.mjs "$profile" HEAD statistics
done
```

1. Set up the same two active Chapters and four Runs as in the daily case. The novel case adds twelve large Chapters. Reload the seeded Project. Wait for the correct Chapter and manuscript counts and a settled read.
2. Add one character at the end of Chapter A six times. For each input, check the visible text and the local count. Wait for a new saved Revision before the next input. The save time includes the local count check. The input time ends when the browser sees both the text and the count.
3. For the first automatic refresh, let the Server read the whole manuscript. Hold only the delivery of its response to the page through the other five saves. The test simulates a slow response. It does not hold a database transaction.
4. While that response waits, request statistics directly. Check both counts and the latest watermark. Release the first response. Wait for the exact counts, zero lag and no statistics request in flight. Check that the page reaches the same watermark without moving back. Make another explicit read with that required watermark.
5. Compare the [raw samples](evidence/issue-2429/statistics.jsonl). The Server request spans count successful statistics reads. The [Application](../../crates/storyos-application/src/manuscript_statistics.rs) reads all Chapters for each such request. The browser counts automatic requests. The burst covers the first input through catch-up, including the direct read during the wait. The total covers Project setup through the last explicit read. Both counters include all concurrent traffic of the Server and Worker. Bytes during the explicit read alone can include the end of another read.

## Results

Each open made one full read. Each earlier burst made six automatic reads. Each candidate burst made two, the first read and one refresh after release. With the direct read, the burst totals were seven and three. The browser counts for the whole case, including setup, fell from 13 to 9 on the daily text and from 37 to 33 on the novel. The final explicit read is outside the burst and inside the total.

Each row gives the median of three fresh runs. The daily text had 19,982 bytes. The novel had 2,419,970 bytes. A byte count includes protocol traffic. The open and burst run inside the total. Do not add them to it.

| Text and package | Open (ms) | Open from DB (B) | Burst to DB (B) | Burst from DB (B) | Burst to page (B) | Total from DB (B) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Daily earlier | 60 | 93,130 | 193,401 | 320,631 | 279,934 | 2,692,699 |
| Daily candidate | 77 | 86,266 | 195,407 | 236,594 | 274,650 | 2,622,163 |
| Novel earlier | 63 | 2,497,927 | 174,728 | 17,138,067 | 279,972 | 77,549,078 |
| Novel candidate | 73 | 2,498,370 | 172,513 | 7,441,889 | 274,672 | 67,889,065 |

For input and save the entries give the median and range of 18 actions in ms. Catch-up runs from release of the first response to the final check. It excludes the time that the response was held. CPU time is for the whole burst. Peak resident memory (RSS) is sampled.

| Text and package | Input | Save | Burst (ms) | Catch-up (ms) | Server / Worker CPU (ms) | Server / Worker peak RSS (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Daily earlier | 5 (3–33) | 312.5 (291–403) | 1,894 | 3 (2–6) | 30 / 0 | 25,296 / 15,264 |
| Daily candidate | 4.5 (3–8) | 317.5 (295–362) | 1,933 | 27 (24–28) | 30 / 0 | 22,496 / 13,520 |
| Novel earlier | 5 (3–337) | 324.5 (297–543) | 2,027 | 5 (2–8) | 60 / 0 | 49,472 / 12,608 |
| Novel candidate | 5 (3–13) | 320.5 (293–679) | 2,261 | 37 (26–82) | 30 / 0 | 51,184 / 15,280 |

The host was shared. The earlier samples recorded one-minute load from 8.83 to 24.20 with zero to four compiler processes. The candidate recorded 8.24 to 19.72 and no compiler at the readings. A compiler can run between readings. One earlier input took 337 ms. One candidate save took 679 ms. Neither delay recurred in the other samples of that package. These measurements do not establish a time or memory saving.

## Freshness and decision

During the delay the earlier page reached watermark 19 on the daily text and 55 on the novel. The candidate stayed at 9 and 45. The held responses had 14 and 50. The direct read already gave 19 and 55 on both packages. The candidate ignored the obsolete response and moved to the latest watermark. The final page and the required-watermark read after recovery agreed on every run. No observed watermark decreased. The local Chapter count followed all 72 inputs before release.

The [panel tests](../../apps/web/test/browser-source/manuscript-statistics.integration.test.ts) cover a failed read with a pending refresh, a changed Project during the delay and a late response after a newer tree. The [local count cases](../../apps/web/test/browser-source/chapter-character-count.integration.test.ts) cover failure and Author Undo. The [packaged journey](../../apps/web/test/browser-exact-dist/s2-statistics.integration.test.ts) checked edits, Chapter changes and deletion. The [HTTP smoke case](../../apps/web/test/node-postgresql/smoke-check-http.integration.test.ts) for `getStatistics` checked the successful read and the 401 and 404 responses.

Keep the change. It removes four full reads and about 9.7 MB of database responses from a six-save burst on the novel. The full run also received about 9.7 MB less. The cost is that automatic manuscript totals can stay old until the running request ends and the last refresh finishes. There is no new timer. An unanswered request can delay later automatic saves of the same Chapter from updating those totals. The shown Chapter count, the edits and explicit reads do not wait. This case does not predict a saving when each read finishes before the next save.

Revert the scheduling change in `manuscript-statistics.tsx` if the local count falls behind, a fresh explicit read has to wait, an older answer replaces a newer one or the delay costs more than the reads it removes. No storage or protocol change is necessary.
