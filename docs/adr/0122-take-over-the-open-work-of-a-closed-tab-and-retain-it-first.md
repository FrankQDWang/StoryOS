# Take Over the Open Work of a Closed Tab, and Retain It as the First Step

A tab keeps its Editor Session in `sessionStorage`, so a new tab does not find the open work that a closed tab left in the Local Edit Journal ([#2261](https://github.com/FrankQDWang/StoryOS/issues/2261)). On 2026-12-14 the author decided that a new tab takes over that work and sends it, as a reload of the closed tab does, and the first step only keeps its text in Local Recovery. A partition is from a closed tab only when no page holds its Web Lock `exclusive` or waits for it (two scans can hold it `shared`) and it has no mark, and a partition can be taken over only with the seen mark of this client, because a tab of the earlier client that stays open after the deploy can copy its text to a new Session and leave its old partition with no mark.

## Considered options

- A list in Local Recovery that sends nothing, as the only behaviour. Rejected by the author: the text of a closed tab must go to the Server, as at a reload.
- Tell an earlier partition by the time of the first load of this client, or by a list of the partitions that it writes. Rejected: a tab of the earlier client that stays open after the deploy writes partitions after that time.
