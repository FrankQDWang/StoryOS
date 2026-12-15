# Take Over the Open Work of a Closed Tab, and Retain It as the First Step

On 2026-12-14 the author decided that a new tab with no stored Editor Session takes over the open work that a closed tab left in the Local Edit Journal ([#2261](https://github.com/FrankQDWang/StoryOS/issues/2261)), as a reload of that tab: the closed tab with the newest record, of any Chapter, opens in its own Session, so the outcome Query, the frozen requests, and their idempotency keys stay in one partition. A partition is from a closed tab only when no page holds or waits for its Web Lock `exclusive` and it has no mark, and only a partition with the seen mark and the revisions of this client is taken over, because a tab of the earlier client that stays open after the deploy can leave a partition with no mark. A new tab is never worse than with no take-over: when the take-over does not open, the same load opens a new Session. After an end that the next load repeats, the text of the taken partition goes to Local Recovery; after a transient end, nothing is written, and the next new tab takes it over again. A load that chooses retains the text of each other candidate one time; a load that does not choose leaves the candidates for a later new tab.

## Considered options

- A list in Local Recovery that sends nothing, as the only behaviour. Rejected by the author: the text of a closed tab must go to the Server, as at a reload.
- Tell an earlier partition by the time of the first load of this client, or by a list of the partitions that it writes. Rejected: a tab of the earlier client that stays open after the deploy writes partitions after that time.
- Copy the work of the closed tab into the Session of the new tab. Rejected: it duplicates the settlement state of the closed partition, and it needs a second rule for what was sent.
- Take over only a closed tab of the Current Chapter. Rejected by the author: the take-over is a reload, and a reload sets its Chapter current again (ADR 0107).
