# List the Open Proposals of a Chapter From the Server

The specification [Keep an Inline Proposal Editable After Replan and List the Open Proposals of a Chapter](https://github.com/FrankQDWang/StoryOS/issues/1198) owns this ADR. This ADR records the source of the open Proposal list.

## Open Proposal list

- **Source.** The Server list is the source of the open Proposal list. The `listChapterOpenProposals` query gives the open Proposals of one Chapter in one Project Scope.
- **Open.** An open Proposal has the closure `open` and at least one pending Operation.
- **Order.** The list order is the Proposal identity order. Each producer makes the Proposal identity with UUIDv7, so this order is the open order.
- **Length.** The list has a maximum of 64 entries. The author approved this number on 2026-10-17. A longer set gives the completeness value `truncated`.
- **Client.** The Protected Web Client reads this list when the workspace loads and at each Proposal change. Changed on 2026-12-06 by #2105:
  - It reads with `getProposal` each Proposal of the complete list, and each Proposal of an Acceptance or a Rejection that is not settled. It does not read a Proposal that has only settled decisions and that the list does not have. When the list read fails or the list is truncated, it reads the locators, the entries of a truncated list, and the Proposals of a decision that is not settled.
  - A locator that the current AgentRun gives causes an earlier read of the list, and an early read of its Proposal before the list of its report answers. It causes no other read. The client keeps no Proposal locator in browser storage.
  - A report of the assistant panel or a navigation to a Proposal reads the list and the reported Proposal. The hand-over of Arrival Input reads the list and names no Proposal. A settled Author Edit, a decision, or an Author Undo reads the list and each Proposal of the first item whose read has an outcome. Each refresh also reads a Proposal whose read failed. Only a refresh that names a Proposal replaces its open read, and the outcome of the earlier read then changes nothing.
  - For each read, the client keeps the head that the list gave for its Proposal when the read started. A read with an answer is current when its revision is the head in the list, or when it started with that head. A failed read is current only for the head that it started with, or with no head at its start, for the head of the first later list that has its Proposal. At each list answer and at each outcome of a read, the client reads again each listed Proposal whose read has an outcome and is not current.
  - A read with no answer, the status 429, or a status 5xx reads again after 1 s, doubled to 8 s, and an answer sets the wait back to 1 s (ADR 0112 section 6). Another status, or an answer of another scope or source, reads again only at the next refresh. A Proposal that leaves the first item loses its read and its waits. A Chapter change or the end of the editor part ends its reads.
- **Unknown heads.** When the list read fails or the list is truncated, the client does not know all Proposal heads. Then it keeps the Proposal decision controls unavailable. Changed on 2026-12-06 by #2105: all heads are known when the list is complete and each Proposal of the list has a current read with an answer. A read of a Proposal that the list does not have changes no control of a listed Proposal. Input in a candidate does not wait for a current read, because the controller journals the input against the Revision that the settlement of the Author Edit made.

## Considered options

- Keep the Proposal locators in the storage of each browser tab, or copy them to a shared browser store. Rejected by the author on 2026-10-17: a new tab or a different browser does not show the pending Proposals.
