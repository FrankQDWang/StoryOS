# Keep Challenge Wait Input in the Local Edit Journal as Records That Follow an Unsettled Group

The Local Edit Journal had at most one unsettled submission group, so input during a Challenge wait after `429` stayed in the in-memory submission queue, and a reload, a crash, or the queue bound lost it. Input during the wait or during an unknown outcome now enters the Journal at once as records that follow the unsettled group, and each run of these records starts its own payload chain and submits only after the group before it settles. Input during the request of the group follows the same rule, also in a Proposal candidate (issue 2260). Thus the input in the Journal survives a reload, and collection and prefix retirement still take one group at a time.

## Considered options

- Continue the payload chain of the earlier group. Rejected, because collection needs a chain with the records of only one group, and prefix retirement stops at the first group that is not collected. A shared chain needs fences for more than one group and a new retirement proof.
- Freeze the later groups during the wait. Rejected, because the request of a later group needs the Authoritative Revision that the earlier group installs.
