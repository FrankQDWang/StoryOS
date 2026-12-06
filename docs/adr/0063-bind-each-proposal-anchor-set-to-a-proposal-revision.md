---
status: accepted
---

# Bind Each Proposal Anchor Set to a Proposal Revision

The specification [Keep an Inline Proposal Editable After Replan and List the Open Proposals of a Chapter](https://github.com/FrankQDWang/StoryOS/issues/1198) owns this ADR. The architecture finding [Bind Inline Anchors to Proposal Revisions](https://github.com/FrankQDWang/StoryOS/issues/882) gives the cause. This ADR records the Anchor set binding, the reader rule, the Replan proof rule, and the source of the open Proposal list.

## Context

Before this change, a Proposal Anchor row belonged to a Proposal and its Operation. It did not belong to a Proposal Revision. A Proposal Revision on a new base Authoritative Revision, for example the result of a Replan, kept the old Anchor. Each reader then gave an Anchor whose base was not the base of the current Proposal Revision. The web client cannot show such an Anchor, so the author was not able to edit the Inline candidate.

## Decision

- **Binding.** Each row of `storyos.proposal_anchors` has the column `proposal_revision_id`. It identifies the Proposal Revision that wrote the row. The column is part of the primary key, and a foreign key binds it to `storyos.proposal_revisions`. The runtime role keeps only SELECT and INSERT on the table, so an Anchor row stays immutable.
- **Existing rows.** Migration 0094 binds each existing row to the first Proposal Revision of its Proposal, which is the Revision with no parent. Before this change, only that Revision wrote Anchor rows. Release 1 storage bootstrap runs all migrations on an empty database. Thus the binding is for the migration contract, and it is not an in-place upgrade path.
- **Anchor set.** The Anchor set of a Proposal Revision comes from the nearest Revision in its parent chain that wrote Anchor rows. This includes the Revision itself. A Revision on the same base as its parent, for example a candidate edit, writes no new set. It uses the set of its parent chain.
- **Reader rule.** The SQL function `storyos.proposal_anchor_set_revision` selects the Anchor set Revision. Each Anchor reader uses it:
  - getProposal.
  - The Acceptance facts.
  - The Author Edit inline ownership and the inline ranges.
  - The Refused Edit Draft source capture.
- **Fail closed.** The selected Anchor set can have a different base Authoritative Revision than the Proposal Revision. Then the function stops the read with SQLSTATE `XX001` (`data_corrupted`). The reader then reports the read as unavailable. It never gives a stale Anchor.
- **Writers.** Each writer records the identity of the Proposal Revision that it writes:
  - Inline creation writes the set of the opening Revision.
  - Refused Edit Draft expansion writes the set of the opening Revision.
  - The Derived mode of Author Undo of an Acceptance copies the set of the accepted Revision to the opening Revision of the derived Proposal. The reader rule selects that set.
  - The Reopen mode of Author Undo of an Acceptance copies the set of the accepted Revision to the reopened Revision. After an `exact_base` Acceptance, each copy is on the restored Authoritative Revision. Reopen occurs only without lineage drift, so each range and each digest stay exact. An Inline Acceptance with `proven_range` or `base_block_replacement` is different. Then Reopen and Derived put the Proposal and each copy on the base of the accepted Revision, where the set is exact ([ADR 0064](0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)).
  - An applied Replan of an Inline Proposal writes the proven set of the new Revision on the expected Authoritative Revision.
  - Author Undo of a Replan copies the set of the source Revision to the restored Revision. Author Undo of other Proposal decisions keeps the base, so the parent chain gives the correct set.
- **Inline creation checks.** Inline creation reads no Anchor row. Its reservation check uses `storyos.proposal_operations`, so the reader rule does not apply to it.
- **Archive.** The Project archive export writes each row of `canonical/proposal_anchors.json` with its `proposal_revision_id`. Thus the archive keeps the Anchor set of each Proposal Revision.

## Replan proof

An explicit Replan of an Inline Proposal proves each Anchor of the Anchor set of the conflicted Revision on the expected Authoritative Revision. Each condition is necessary:
  - The Block has the same identity and the paragraph kind on the base and on the current Revision.
  - The Anchor has the current schema version, coordinate profile, and boundary profile.
  - The base slice matches the stored base-slice digest.
  - An exact comparison of the base and current Block text puts the complete range inside one unchanged run.
  - The slice text at the new range is equal to the base slice.
  - No other unresolved reservation is on the Block.

- **Comparison for the proof.** The comparison takes the common prefix and the common suffix as unchanged runs, and Myers compares only the middle. Thus a long insertion at an edge stays exact. An insertion inside the range slides out to the nearest edge when the slide moves it only over equal characters. Thus a space typed next to a space at an edge keeps the proof. When the comparison reaches its trace limit, it has no exact runs, and the proof fails.
- **Structural premise.** The proof does not examine the neighbor Blocks. While the reservation exists, Author Edit accepts in the reserved Block only a collapsed insertion at an Anchor edge. Thus a split, a join, a move, or a deletion of the Block cannot occur before the Replan.
- **Replan result.** When each Anchor has a proof, one transaction writes the new Revision, its Anchor set on the expected Authoritative Revision, and the Receipt. The Operation keeps its identity. When one proof fails, the Replan is refused with `unavailable_proof`. It writes no Revision, and the conflict stays. The proof comes after the head check, so a changed head stays a conflict of the Replan. A changed head does not make Acceptance a conflict ([ADR 0064](0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)).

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

- Keep the Anchor on the Operation and change its base at Replan. Rejected: an Anchor row is historical target evidence, and a change of it removes the evidence of the earlier Revision.
- Ignore the base difference in the web client. Rejected: this weakens the exact target authority.
- Prove the Replan Anchor also against the neighbor Blocks. Rejected: an author edit in a neighbor Block then refuses a Replan, and the author loses the edit path of the Inline candidate. The ownership rule already prevents the structural changes.
- Map the old offsets without an exact comparison. Rejected: an equal slice at a different place can hide a changed range.
- Keep the Proposal locators in the storage of each browser tab, or copy them to a shared browser store. Rejected by the author on 2026-10-17: a new tab or a different browser does not show the pending Proposals.
- Give the reader rule to each reader as its own query. Rejected: five SQL readers include Anchor rows in larger joins. One function gives the rule one owner.

## Consequences

- Each Author Undo path that changes the base writes its own Anchor set. Thus a read of an Inline Proposal after that Undo gives the Anchor on the base of the restored Revision.
- A Replan with no proof keeps the conflict. The author can then reject or withdraw the Proposal, or ask for a new Proposal. ADR 0064 also lets the author accept it.
- After Author Undo of a Replan, the restored Revision is on the old base. Thus the editor shows it as a card with the earlier-base note, and the author can accept, edit, or reject it ([ADR 0064](0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)).
