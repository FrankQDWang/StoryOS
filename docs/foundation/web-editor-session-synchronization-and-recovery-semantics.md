# Web Editor Session, Synchronization, and Recovery Semantics

- Status: current
- Canonical issue: [Specify Web Editor Session, Local Journal, Projection, Synchronization, and Recovery Semantics](https://github.com/FrankQDWang/StoryOS/issues/70)
- Evidence owner: [Validate Production Editor Session, Synchronization, and Recovery Semantics](https://github.com/FrankQDWang/StoryOS/issues/69)
- Retained UX evidence: [Validate Production Proposal Refusal, Conflict, and Recovery UX](https://github.com/FrankQDWang/StoryOS/issues/45)
- Release baseline: [Define AI-Independent Editor First-Release Baseline and Handoff Criteria](ai-independent-editor-first-release-baseline-and-handoff-criteria.md)
- Author admission: [Author Command Admission](author-command-admission.md)
- Core state machine: [Manuscript Revision and Proposal State Machine](manuscript-revision-proposal-state-machine.md)
- Artifact classification: [Artifact and Authoritative-State Domain Model](artifact-domain-model.md)
- Public protocol: [Versioned Command, Query, Artifact, and Event Protocol](versioned-command-query-artifact-event-protocol.md)
- Trust boundary: [StoryOS Service, Client, and External Trust Boundaries Threat Model](storyos-service-client-external-trust-boundaries-threat-model.md)
- Verification: [Deterministic Verification and Failure-Recovery Gates](deterministic-verification-and-failure-recovery-gates.md)

## 1. Purpose, authority, and owner boundary

This specification is the sole owner of Web Editor Session identity and
lifecycle, browser-local edit continuity, immediate pending projection, Project Activity
convergence, Snapshot resynchronization, and browser recovery. The form of the
unsaved text, its sends, and its ends are in
[ADR 0167](../adr/0167-store-the-unsaved-text-as-the-whole-text.md).

StoryOS Core and PostgreSQL remain authoritative for manuscript and Proposal
state, Heads, Author Actions, typed Receipts, Artifacts, and Project Activity.
The Server owns Author Command Admission issuance and settlement. The public
protocol owns routes, headers, wire serialization, acknowledgement DTOs,
Problems, Snapshot descriptors, and SSE envelopes. This contract consumes
those facts and defines how one browser session preserves and projects them;
it does not create another authority, Receipt, Admission, wire contract,
retention profile, performance threshold, or Agent-assistance workflow.

A row of the Local Edit Journal, a local sequence, the Pending Edit Projection,
DOM state, clipboard content, network response, or
cached Event is never evidence that a Core effect committed or did not commit.

## 2. Web Editor Session identity and lifecycle

### 2.1 Editor Session identity

`EditorSessionId` is a Server-assigned opaque identity for one browser editing
session and binds:

```text
EditorSessionBinding {
  editor_session_id
  project_scope { owner_user_id, project_id }
  client_session_binding_ref
  client_session_generation
  client_contract_revision
  security_policy_revision
  opened_at
}
```

All fields are immutable for that Editor Session. A reload may recover the
same session only while the Server still validates the exact binding; a new
or invalid Client Session Binding creates a new `EditorSessionId`. An Editor
Session is not a User, Project, browser tab authority, or Admission.

The session disposition is the closed lifecycle:

```text
EditorSessionDisposition =
  Open
  | Closed { reason: author_closed | client_session_ended | project_unavailable }
```

Connection loss, backgrounding, reload, and process death do not close or
reopen the durable identity. They are observations resolved against the
Server-held binding.

### 2.2 Each Editor Session writes

Each open Editor Session of a Project can send each writer command: Author
Edit, Set Current Chapter, the structural commands, Acceptance, rejection,
withdrawal, and Author Undo. No Editor Session is a read-only observer. The
Server keeps no writer generation, and no request form or Editor Session read
carries a writer state. No takeover command exists.

These checks stay: idempotency, the exact Project Scope, the protected Client
Session binding, the exact Revision compare of an Author Edit
(`stale_authoritative_head`), and the head compares of Acceptance, rejection,
and Author Undo. When two Editor Sessions each name the current Revision, both
Author Edits apply in their order. An Author Edit that names an earlier
Revision gets `stale_authoritative_head`, and the tab catches up (section
2.2.1).

At a load, the stored Editor Session of a tab can have a base that is not the
Chapter that the Server reads now, because another Editor Session wrote. The
load then opens a new Editor Session, and the unsaved text goes on in it
(section 2.2.1).

A command of an Editor Session moves only the base Snapshot of that Editor
Session. An applied Author Edit or Undo moves that base to the new Revision
when the base is on the same Chapter, also when the base is on an earlier
Revision. An applied Acceptance moves that base only when the base is on the
prior head. A Delete Chapter that leaves a Current Chapter moves the base of
each Editor Session on the removed Chapter to the head of that Current Chapter.
The base of each other Editor Session stays, because its Chapter stays and each
Editor Session writes (ADR 0107). A Delete Chapter that leaves the Project with
no Chapter moves no base. A Delete Volume removes no Chapter and moves no base.
A Restore Manuscript Object moves no base. Its Author Undo moves the base of each
Editor Session on the Chapter that it removes, as the Undo of a creation does.
An applied Replace All Matches, or its Author Undo, moves that base to the new
Revision when it changed the Chapter of the base.

One tab of a browser edits a Project: the tab that holds the Web Lock of the
Project (ADR 0166). `localStorage` has the name of its Editor Session, and each
open of a tab that edits goes on in that Session. A tab without the lock makes no Editor
Session and does not open the Journal.

#### 2.2.1 A tab with an earlier base catches up

ADR 0107 applies. The page puts its unsaved text on the current Chapter in a new
Editor Session, block by block:

- A block that the two tabs changed has the two changes. Two additions at one
  place stay one after the other, the saved one first, and a change that has
  the whole other one stays alone. When the two rewrote the same words, the
  text of the tab stays, and the other text goes in after it as a paragraph
  with a new Block ID. The kind comes from the tab only when the tab changed
  it.
- A block that only one tab changed has that change.
- A block that the tab added or moved goes after the nearest earlier block of
  the tab, with its Block ID and its kind, also when it is empty.
- A changed block that the other tab deleted goes in as a paragraph at its place
  with a new Block ID, when it has text.
- A block that the tab deleted leaves only when the other tab did not change it.
- A Chapter has one block or more: when the two tabs each removed the blocks that
  the other kept, the result is the blocks of the tab, and each one that the
  current Chapter does not have goes in as a paragraph with a new Block ID.

The catch-up runs at a load, when a save gets `stale_authoritative_head`, and
when the tab comes to the front (`visibilitychange`). At the front, the tab waits
for the end of an open IME composition, saves its input, and then reads the
Chapter one time. Input during that quiet step starts the step again. A tab that
goes to the background ends the check. The tab shows no sentence and no button.

A text with a request that has no answer does not move: its request goes again
with its key, or the page closes the key first (ADR 0159, ADR 0167). A load waits
at most 3 seconds for the requests from before it, and then it reads the Editor
Session.

Text that cannot go again goes to 本地恢复内容 (ADR 0136, ADR 0158), and
so does the text of a Chapter that is not the Current Chapter (ADR 0166).

### 2.3 Ordering domains remain separate

The following orders are not interchangeable:

| Order | Scope and owner | Permitted use |
| --- | --- | --- |
| `local_intent_sequence` | one Project-scoped IndexedDB allocator | the order of the unsaved texts |
| `AuthorActionSequence` | one Project Scope, Core-owned | order successful author-owned Core Transitions and undo |
| Project Activity position | one Project Scope, protocol/Core-owned | order public committed activity and resume projection |
| Authoritative and Proposal Heads | exact durable objects, Core-owned | prove current state and command preconditions |

Recorder sequence, IndexedDB order, timestamps, UUID order, HTTP arrival, and
SSE arrival never establish Project authority order.

## 3. IndexedDB Local Edit Journal

The Protected Web Client has one IndexedDB database for each Project. It has:

- the unsaved text, one row for each save (ADR 0167);
- the rows of 本地恢复内容.

It has no record of a decision (Acceptance, rejection, withdrawal). A decision
with no answer goes again as the same request with the same key while the page is
open (ADR 0164). A load shows what the Server has.

The Web has no upgrade from a Journal version before 5
([ADR 0099](../adr/0099-remove-the-compatibility-with-earlier-local-edit-journal-versions.md)).
The open aborts, and the earlier Journal keeps its version and each row. The editor
enters read-only local recovery with `local_journal_unavailable`, as for a
Journal of an unknown version. The readable export of the Server text stays
available.

## 4. Pending projection and chapter switching

### 4.1 Pending Edit Projection

The Pending Edit Projection is the text of one authorized durable Server Snapshot
with the unsaved text of the selected chapter in its place. It is immediate and
non-authoritative. It never changes an Authoritative or Proposal Head.

The author-facing save state is derived:

| State | Exact meaning |
| --- | --- |
| `saving` | the page has a text with no end, or a write of the store runs, or a decision waits for its answer. For a decision, only the status line shows it, and `data-save-state` stays `saved` |
| `saved` | the Server or 本地恢复内容 has each text, and the store has the last state |
| `needs_attention` | the Server refused a request and the page does not know why, the store takes no write, or another page has the texts |

The status line below the manuscript shows this state by the rule of
[UI standards](../design/ui-standards.md) ("Manuscript"): `saved` has no text,
`saving` shows 保存中 only when the state stays `saving` for 5 s with no
applied save, and `needs_attention` shows 需要处理. The attribute
`data-save-state` of the line always has the state.

Selection, Decorations, NodeViews, editor history, and the cursor position are
presentation state.

The Protected Web Client has one owner of the unsaved text for the whole page
(ADR 0167). The Editor Session writing controller of
[ADR 0046](../adr/0046-give-the-pending-edit-projection-one-owner-in-the-editor-session-writing-controller.md)
shows it in the editor and adds the decisions and the Author Undo.

The page asks before it unloads only while it is the one place of a text: the
write of an input did not end, the browser takes no write, or an IME composition
is open.

### 4.2 Chapter switching

Before a chapter switch, the client saves the text of the open Chapter, or it
refuses the switch with a sentence. A text with no answer waits in the store, and
returning to a chapter shows it again. A switch that fails gives the input back.

A tab shows a new Chapter, a selected one, or the one that ⌘Z opens at once as an
Arriving Chapter, a selected one from a copy in the memory of the tab with its
open suggestions, while the switch above runs with no change
([ADR 0168](../adr/0168-put-the-letters-of-an-arriving-chapter-into-the-store-at-once.md)).
Its letters go into the Journal from the first one, with the Chapter and the text
before them, and the open of the Chapter sends them on the text of the Server.
A decision on one of its suggestions waits in the memory of the tab for that open.
When the switch fails, the Chapter stays with its letters, and the open goes
again. After a conflict that names another Current Chapter, that open reads the
Project before its command. After a load before the open, the letters wait in the
Journal for the open of their Chapter, and that open puts them on its text by the
rule of section 2.2.1. They go into the recovery list when the Server does not
have the Chapter any more.

## 5. Activity convergence, Snapshot, and resync

The client consumes the one Project Activity Stream for results that actually
create Project Activity. It durably deduplicates by `event_id`, validates replay
generation and contiguous `stream_sequence` within that generation, and uses
the Event's Project Activity position, Receipt reference, resulting Heads, and
typed cause. HTTP and SSE may arrive in either order; arrival time changes no
meaning. A zero-authority `ApplyAuthorEdit` Receipt has no matching Project Activity Event and
never enters this Activity convergence path.

A duplicate Event changes nothing. An older retained cursor may replay
overlap, which is deduplicated. A sequence gap, cursor ahead, cursor below the
replay floor, incompatible Snapshot, changed authorization, mismatched Scope,
or irreconcilable Head pauses submission and enters resync.

Resync:

1. keeps each unsaved text;
2. requests an authorized bounded canonical Snapshot with its Project Activity
   position and replay generation; and
3. resumes strictly after the Snapshot position.

A Snapshot is a durable Server reading boundary, not a browser materialization
or authority copy. Resync never silently skips a gap, translates a cursor by
guessing, discards an unsettled payload, or turns local order into Project
order.

## 6. Core result and control projection

### 6.1 `ApplyAuthorEdit` result matrix

The client projects the exact Receipt result; it never infers a Proposal
Acceptance from an authoritative result or from the absence of a candidate.

| Core result | Effect on the unsaved text |
| --- | --- |
| `AuthoritativeApplied` | the text leaves the store, and the base is the new Revision |
| `ProposalRevised` | the text of the candidate leaves the store, and its next text names the new Proposal Revision; the authoritative prose stays unchanged |
| `NoEffect` | the text leaves the store, because the Server has it |
| `Conflicted` | `stale_authoritative_head`: the tab catches up on the current Chapter with no sentence (section 2.2.1). `proposal_head_present`: ADR 0158. Another reason: the text goes to 本地恢复内容, and the tab goes on at the current Chapter (ADR 0158) |
| `Refused` | the text goes to 本地恢复内容, and the tab goes on at the current Chapter (ADR 0158) |

This response-v2 table does not redefine Proposal, Draft, or recovery command
results. `ProposalConflict` and `ProposalRecoveryConflict` remain conditions on
a preserved Proposal surface. Neither is a Draft Artifact.

### 6.2 Editor decision matrix

| Command/result | Controls after convergence |
| --- | --- |
| exact retry of any settled command | same Receipt, Heads, Proposal, lifecycle events, and Author Action identities; never duplicate a surface or control |

Copy is read-only and creates no Receipt.

### 6.3 Proposal, condition, and Draft control consumer matrix

This matrix consumes the current Proposal state and retained production
UX contract. It does not create a Core transition or infer eligibility from a
label.

| Current exact surface | Controls projected by the Web Client |
| --- | --- |
| ordinary Proposal Revision, `open`, `ready`, exact valid Validation Receipt, selected pending Operations | accept selected Operations; reject selected Operations; copy |
| ordinary Proposal without current Acceptance Eligibility | reject only currently pending Operations when allowed; copy; no accept |
| Proposal whose base is not the Chapter Head of the editor, `open`, `ready`, validation `valid` or `conflicted` | accept; reject; candidate edit; copy; a short note that Acceptance replaces the current text of its target; no confirmation dialog (ADR 0064) |
| `ProposalConflict` on a preserved Proposal | accept, reject pending Operations, candidate edit, copy, and the same note (ADR 0064) |
| `ProposalRecoveryConflict` on a preserved Proposal | reject pending Operations, withdraw, copy; no accept and no candidate edit |
| `superseded` Proposal | immutable history/copy only; no accept, reject, or withdraw |
| Removal Operation of an ordinary Proposal | its target Block in grey with a strike-through; a card with the sentence 建议删除这一段, the explanation of the Operation, accept, and reject; no candidate text, candidate edit, or copy; on an earlier base, a short note that Acceptance removes the current text of its Block (ADR 0064); a location link marks the card and puts the caret at the start of the target Block. After an applied Acceptance, the editor takes the caret of a Block Join of the removed Block when it accepts input, unless the author acted before (ADR 0116) |

A state-changing control stores no record of its command (ADR 0123). Copy remains
read-only.

The result consumer is likewise closed:

| Settled explicit command/result | Exact projected surface and stale-control removal |
| --- | --- |
| `AcceptProposal.Applied` | project the exact Commit, applied Operation resolutions, Heads, and remaining Proposal axes; remove controls for applied Operations and derive any remaining controls only from the returned current state |
| `AcceptProposal.Invalid` | project current Proposal with validation `invalid`; remove accept until a new current Revision validates |
| `AcceptProposal.Conflicted` | project its exact `ProposalConflict`; expose accept/reject/copy as the `ProposalConflict` row above |
| `AcceptProposal.Refused` | project the exact returned current target; expose only controls permitted by that current state and never imply Acceptance. After a Core refusal, the status line of the open Proposal shows the refusal text until the next decision or a new Proposal Revision. For `missing_target`, the text tells that the target paragraph is not in the Chapter and that Reject closes the Proposal. For `chapter_too_large`, the text tells that the Chapter is too long and that the candidate stays, and it shows before an earlier recovery state of the Proposal. After a reload it shows only when `getProposal` gives the refusal. |
| `RejectProposalOperations` applied | selected Operations become `rejected`; remove their accept/reject controls |
| `WithdrawProposal` applied | closure becomes `withdrawn`; remove each Operation of the Proposal and its controls from the display |
| `SupersedeProposal` applied | project terminal `superseded`; remove every active Proposal control |
| any explicit decision `Refused`, `Conflicted`, or `NoEffect` | project the returned `DecisionCurrentTarget` and condition exactly; allocate no lifecycle change locally and derive controls only from that returned current target |
| exact retry of any settled explicit command | replay the same Receipt, event identities, Heads, and controls; create no duplicate transition or surface |

No old control survives merely because it was rendered before the Receipt,
Snapshot, or resync. In particular, a Proposal Recovery Conflict
retains `withdraw`, while a Proposal Conflict does not acquire it unless the
current Core state independently permits withdrawal.

The Server list is the source of the open Proposals that this matrix consumes
(author decision of 2026-10-17). The Proposal display reads
`listChapterOpenProposals` for its Chapter when it mounts and at each Proposal
change point, and then reads each Proposal with `getProposal`. Thus each tab and
each browser of the author shows the same open Proposals. A locator that the
current AgentRun or a navigation gives stays in memory and only causes an
earlier read of the list. The Web Client keeps no Proposal locator in browser
storage. When the first list read fails or the list is `truncated`, the client
does not know all Proposal heads, and the Proposal decision controls stay
unavailable. A later list read that fails keeps the last list and the last reads
of the Chapter with their controls, because the Server checks each decision.

Text input does not wait for the list read. Only the Proposal decision
controls wait for a complete list.

### 6.4 Undo and reversal

The browser submits only the exact current `AuthorUndoFrontier` through
`UndoLatestAuthorAction`. It never uses local history order as Core truth and
never skips a Barrier.

| Core undo settlement | Projection |
| --- | --- |
| compensation of direct edit or Proposal edit | exact new Heads/Proposal Revision and Compensation Author Action |
| `ReversalRequired` | one new inspectable Reversal Proposal; source remains uncompensated |
| `Unavailable` or `Conflicted` | no partial local inverse and `needs_attention` |

Native browser undo may form a new direct-edit candidate only against the exact
visible Frontier. There is no durable generic redo. Reapplication is a new
command with a new Admission.

## 7. Local recovery

The unsaved author text stays in the browser: a row of the store, a row of
本地恢复内容, text in memory, or a copy. None of these is an Artifact, and no
route, request field, or upload carries it as one. The local recovery panel shows
the text in pages, and the author can copy it. No step removes a row.
