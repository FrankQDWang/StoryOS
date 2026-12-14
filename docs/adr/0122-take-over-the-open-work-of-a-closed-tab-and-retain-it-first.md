# Take Over the Open Work of a Closed Tab, and Retain It as the First Step

A tab keeps its Editor Session in `sessionStorage`, so a new tab does not find the open work that a closed tab left in the Local Edit Journal, and the product does not send it or show it ([#2261](https://github.com/FrankQDWang/StoryOS/issues/2261)). The author decided on 2026-12-14 that a new tab takes over that work and sends it, as a reload of the closed tab does. The change comes in two pull requests. This first step puts the text of each partition of a closed tab in local recovery one time and sends nothing. The second step takes over the newest such partition and sends its work.

A partition of a closed tab has open work, no mark, and a free Web Lock of its Editor Session. Each place where a page leaves a stored Editor Session for another Session marks the partition before the lock ends, and each retain marks it, so a partition with no mark and a free lock comes from a tab that closed with no hand-over. The open of this client also writes a seen mark for its partition, and only a partition with that mark can be taken over. A tab of an earlier client that stays open after the deploy can copy its text to a new Session and leave its old partition with no mark, so a time or a list of the first load cannot tell such a partition from a closed tab.

## Considered options

- A list in Local Recovery that sends nothing, as the only behaviour. Rejected by the author: the text of a closed tab must go to the Server, as at a reload.
- Decide "existed before" by the time of the first load of this client, or by a list of the partitions that it writes. Rejected: a tab of the earlier client that stays open after the deploy writes partitions after that time.
- Find a copied partition in the rows of an earlier client. Rejected: a copy writes no link to its source, and the Server base of the old Session moves only for some copies.

## Consequences

- Until the second step, the work of a closed tab is retained in local recovery and not sent.
- A partition that this step retained has a mark, so the second step never takes it.
- The retained row of a partition that an earlier client copied to a new Session shows text that the manuscript already has.
- A retained partition keeps only the text of the Chapter of its base and the text of its candidates. Text of another Chapter of that partition is not retained.
- Without Web Locks, a client cannot tell an open tab from a closed one, so it retains nothing and takes nothing.
