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
lifecycle, browser-local edit continuity, immediate pending projection,
submission queueing, branch-shaped HTTP settlement and Project Activity
convergence, Snapshot resynchronization, browser recovery, and
Local Edit Journal payload collection.

StoryOS Core and PostgreSQL remain authoritative for manuscript and Proposal
state, Heads, Author Actions, typed Receipts, Artifacts, and Project Activity.
The Server owns Author Command Admission issuance and settlement. The public
protocol owns routes, headers, wire serialization, acknowledgement DTOs,
Problems, Snapshot descriptors, and SSE envelopes. This contract consumes
those facts and defines how one browser session preserves and projects them;
it does not create another authority, Receipt, Admission, wire contract,
retention profile, performance threshold, or Agent-assistance workflow.

A Local Edit Journal intent record/group, local sequence, browser checkpoint,
Pending Edit Projection, DOM state, clipboard content, network response, or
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

These checks stay: the Command Challenge and its rate classes, idempotency,
the exact Project Scope, the protected Client Session binding, the exact
Revision compare of an Author Edit (`stale_authoritative_head`), and the head
compares of Acceptance, rejection, and Author Undo. When two Editor Sessions
each name the current Revision, both Author Edits apply in their order. An
Author Edit that names an earlier Revision gets `stale_authoritative_head`, and
the tab catches up (section 2.2.1).

At a load, the stored Editor Session of a tab can have a base that is not the
Chapter that the Server reads now, because another Editor Session wrote. When
the Journal partition of the stored Session has no open work, the load opens a
new Editor Session, as a new tab does. The check uses the rule of the working
set (ADR 0036, ADR 0118). Open work is a record that no closed group covers, a group that
has no payload collection and is not closed, a decision flight, or an unresolved
Withdrawal. A text that the author kept for manual re-entry stops no catch-up,
and the recovery list shows it with each Session. A closed group has no outcome
query and no reconciliation, and it is one of these:

- an applied Author Edit;
- a zero-authority Author Edit with no effect, when the Journal proves that its
  text is the text of the base;
- a zero-authority Author Edit that revised a Proposal, when no later record
  targets that Proposal Revision.

A zero-authority group of another Chapter that a record follows is open work.
When such a group revised its Proposal, or its checkpoint proves no effect, its
records do not count as unsettled on another Chapter, because no request waits
for them. Such a group leaves the working set only after the manuscript tree
that the open of the editor read lists its Chapter, because the closure of a
removed Chapter reads its records. A group is also open work while a later
record that no group covers follows it. A conflicted or refused Author Edit is
open work, because the Server does not have its text. The load then leaves the
stored Session, as section 2.2.1 tells, and the text goes again or to local
recovery (ADR 0158). A Delete Chapter that
leaves a Current Chapter moves the Server base of each Editor Session on the
removed Chapter to a later Snapshot. When the Server base of the stored Session
has a later Project Activity Position than the base that the Journal stores, the
check uses the stored base, because the Journal proves its groups against that
base. When open work exists, the load keeps the stored Session and its recovery
state, and the load does not remove or change its records, unless the catch-up
of section 2.2.1 applies.

A command of an Editor Session moves only the base Snapshot of that Editor
Session. An applied Author Edit or Undo moves that base to the new Revision
when the base is on the same Chapter, also when the base is on an earlier
Revision. An applied Acceptance moves that base only when the base is on the
prior head. A Delete Chapter that leaves a Current Chapter moves the base of
each Editor Session on the removed Chapter to the head of that Current Chapter.
The base of each other Editor Session stays, because its Chapter stays and each
Editor Session writes (ADR 0107). A Delete Chapter that leaves the Project with
no Chapter moves no base. A Delete Volume removes no Chapter and moves no base.

Before the open puts the text of a group with no known result into the recovery
list because of a Delete Chapter, it closes the key of the group
(`closeAuthorEditKey`, ADR 0160), also when the Chapter came back and when the
Project has no Chapter. Only a terminal answer permits the row of a removed
Chapter. `Committed` settles the group and gives no row. At an open, the base of
the Editor Session can be later than the save, on another Chapter or again on the
same one. The settlement then has no `installed_base_snapshot`, a record that
follows the group stays unbound, and the partition gets no more input: the tab
leaves the Editor Session, and the text of such records goes to the recovery list.

A page takes a Web Lock with the name of its Editor Session
(`editorSessionLock`: `storyos-editor-session:<id>`). It ends the lock of an
earlier Editor Session only after `sessionStorage` names the new Editor
Session. The browser command "Duplicate tab" copies `sessionStorage`. When
another page holds the lock of the stored Editor Session, the load opens a new
Editor Session, so two pages never freeze or settle the records of one
partition.

#### 2.2.1 A tab with an earlier base catches up

ADR 0107 applies. The Journal binds each record to the base of its
Editor Session, so a record cannot get a new base in its partition. The tab
catches up in a new Editor Session on the current Chapter:

1. The open reads the text of the stored Editor Session: the blocks of its base,
   and the blocks that the tab shows (a live tab gives them after its captured
   input is in the Journal; a load takes the Pending Edit Projection).
2. It puts that text on the current Chapter block by block. A block that the tab
   changed replaces the current block, so the later edit of a block wins. A
   block that only the other tab changed keeps its current text. A block that
   the tab added or moved goes after the nearest earlier block of the tab, with
   its Block ID and its kind, also when it is empty. A changed block that the
   other tab deleted goes in as a paragraph at its place with a new Block ID,
   when it has text. A block that the tab deleted leaves only when the other tab
   did not change it. A Chapter has one block or more: when the two tabs each
   removed the blocks that the other kept, the result is the blocks of the tab,
   and each one that the current Chapter does not have goes in as a paragraph
   with a new Block ID.
3. It creates a new Editor Session. When another tab saved between the Chapter
   read and the creation, the base of the new Editor Session is later than the
   read, and the open uses that base. The open appends the edits from the blocks
   of that base to the result to the new partition as one replacement in one
   undo group, and only then writes the new Editor Session to `sessionStorage`.
   A stop before that point keeps the stored Editor Session and its records, so
   the next load catches up again. Each edit has the input origin
   `selection_replacement`, also a split, a join, or a move step, so no step
   ends the group (section 4), and the edits go out as one Author Edit with one
   Revision and one Author Undo. A changed block with the blocks after it that
   the result adds or removes is one replacement, as a paste is. A block at the
   start goes in after the first block and then moves to the start, and the
   first block leaves after it moves after the second block.

The catch-up runs at a load, when a save gets `stale_authoritative_head`, and
when the tab comes to the front (`visibilitychange`). At the front, the tab
waits for the end of an open IME composition, saves its input, then reads the
Chapter one time. Input during that quiet step refuses it, so the check waits
for the save of that input and runs again, with no limit. Each wait is for the
editor, and not for a timer. A tab that goes to the background ends the check,
and its next return to the front starts a new one. When the tab installs a
Revision during the read, that Revision is at least as late as the read, so the
read starts no catch-up. A live tab waits for the end
of an open IME composition, then ends input: the editor is read-only, and the
controller starts no submission and no Author Undo, but captured input still
enters the Journal. After the submission in flight ends, the tab takes the
blocks that the editor shows, closes the controller, and opens again. The close
abandons an Author Undo, and an abandoned Undo is never sent. An Undo that went
out before has an effect only when the Server takes it before the stale save, so
the Chapter read of the reopen has that effect. A front read that finds a later
Revision gives the read to the reopen. A save that gets
`stale_authoritative_head` during the front read also starts the catch-up, and
the reopen uses the front read, so one return to the front reads the Chapter one
time in both orders. The quiet step of a Chapter switch or a deletion refuses
with `earlier_base`: the tab catches up, a Chapter switch runs again on the new
editor, and the author can delete again. The tab shows no sentence and no
button.

When another tab set another Chapter current and the stored Editor Session has
text that can catch up on the Chapter of its base, a load or a reopen sets that
Chapter current again with that Editor Session, and then catches up on it. The
later action wins, as for a block. A conflict (`wrong_target_head` or
`stale_current_chapter`) is a command of another tab after the reads, so the tab
reads the Project and its Chapter again and sends the command again, at most 8
times. A Project read after an applied command that names another Chapter is
one more conflict. When another tab set the Chapter current again, the tab sends
nothing more. After the last conflict, a tab at the front keeps its Chapter: it
opens nothing, its editor stays read-only with its text, and it sends no other
request. Its next return to the front reads its Chapter one time and opens
again. A reopen that finds another Current Chapter reads that Chapter
only when it does not set its own Chapter current again. With no such text and
no group that keeps its Chapter (see below), a
load or a reopen opens the Chapter that the other tab set current, in a new
Editor Session when the records of the stored Session have no net change. A tab
that comes to the front keeps
its Chapter: when its front read finds a later Revision, the reopen sets that
Chapter current again, with or without input, and does not read the other
Chapter. When the front read finds no later Revision, the tab sends nothing and
stays writable.

Set Current Chapter moves the base of the named Editor Session to the head of
the Chapter at a later position. When the page closes after that and before the
copy of step 3, the records still bind the earlier base. When the base of the
Journal is on the Chapter of the Server base and the text of its open work can
catch up, the next load decides on the catch-up with the base of the Journal, so
it catches up on the current Revision and does not reject the Journal. When that
text does not fit in one Author Edit, it goes to local recovery. Else a
command of the Editor Session moved its base, as a Chapter switch (ADR 0105) or
an Author Edit with a lost response does, and the load decides with the Server
base as before.

The catch-up does not run when the stored partition has a group that went out
with no known result, a group that needs a reconfirmation, a decision flight, or
an unresolved Withdrawal: the catch-up cannot know if that work applied, or the
author decides on it. Such work keeps the stored Editor Session and its recovery
state.

Other text that the Session cannot save goes to local recovery, and the client
does not send it (ADR 0158). The rows go in the transaction that ends the copy to
the new Editor Session:

- one row with the text of the Chapter that the tab showed, when a save of it was
  refused or conflicted for another reason, when the edits have no Author Edit
  form, or when they are more than one Author Edit can have (240 units, or 2,000
  normalized primitives in all its units, ADR 0136);
- one row for each candidate with input that no group revised. When that input
  did not go, and another tab only set another Chapter current, the load sets the
  Chapter of the input current again and saves it, only while that Chapter is at
  the Revision of the Session.

A save that the Server refused, that conflicted, or that has no Admission starts
this open in a live tab and at a load, also at the same Chapter Revision.

A load asks the outcome of each group that went out with no known result
before the Chapter choice and before each command of the stored Editor Session
(#1972), as the `DeliveryUnknown` row of section 6.1 permits. A load is an open in
a page that did not hold the lock of the Session; a reopen in a page with an
editor of the Session leaves the Query to the save of that editor. A load waits
at most 3 seconds for these Queries, and at most 3 seconds more for all closes of
the keys of a deleted Chapter. A Query with no answer in that time stops,
and its group stays unknown. A group with no available capsule gets no Query and
becomes `OutcomeQueryUnresolved { NoOutcomeObserved }`, so its save does not go
again. The answer decides the Chapter:

- `Committed`: the group settles, and its text is on the Server. The rules above
  choose the Chapter.
- `Rejected`: the Server proved that the first request cannot apply. The closed
  group does not go again, and its text goes in a new Author Edit, by the catch-up
  above. Text that cannot catch up, and input in a candidate, go to local recovery.
- A reconfirmation: the group did not apply. When another tab set
  another Chapter current, the load sets the Chapter of the group current again
  with the stored Session, and shows its text in its recovery state. The load
  does not send the group again. It sends Set Current Chapter only while the
  Chapter is at the Revision of the Server base of the Session, so the command
  does not move that base past the group. When another tab wrote a later
  Revision of the Chapter, the load sends no command and opens the Chapter of
  the group as in the next item.
- `StillUnknown`, or no answer: the Session sends no new command until the result
  is known. After `ChallengeIssued` or HTTP 404 it sends the stored request again,
  with its key (ADR 0159, ADR 0160). The load opens the Chapter of the group as its Current Chapter, as a tab
  that did not see the Set Current Chapter of the other tab does, and shows the
  text. The Project keeps the Current Chapter of the other tab. The load keeps
  the Journal base of the Session: the group can have moved the Server base, and
  that later base drops the records of the group, so the page shows them as
  saved and does not settle them.

When another tab wrote a later Revision of the Chapter of such a group, the
load opens that Chapter at the Server base of the stored Session, as a tab that
stayed open does, and shows the text of the group there in its recovery state.

The Admissions, Receipts, and Activity of a writer takeover from before ADR
0107 stay in the store, and the Activity stream replays them.

### 2.3 Ordering domains remain separate

The following orders are not interchangeable:

| Order | Scope and owner | Permitted use |
| --- | --- | --- |
| `local_intent_sequence` | one Project-scoped IndexedDB allocator shared by exact Editor Session journal partitions | preserve browser-local intent and deterministic reconciliation order |
| `AuthorActionSequence` | one Project Scope, Core-owned | order successful author-owned Core Transitions and undo |
| Project Activity position | one Project Scope, protocol/Core-owned | order public committed activity and resume projection |
| Authoritative and Proposal Heads | exact durable objects, Core-owned | prove current state and command preconditions |

Recorder sequence, IndexedDB order, timestamps, UUID order, HTTP arrival, and
SSE arrival never establish Project authority order.

## 3. IndexedDB Local Edit Journal

### 3.1 Database, partition, and local order

The Protected Web Client maintains one Project Scope-bound IndexedDB database.
It owns the one atomic `local_intent_sequence` allocator shared by same-origin
tabs, but it does not turn all tabs into one Local Edit Journal.

One canonical Local Edit Journal is an immutable-identity partition:

```text
LocalEditJournalPartition {
  journal_partition_id
  project_scope
  editor_session_id
  client_session_binding_ref
  client_session_generation
  client_contract_revision
  security_policy_revision
  created_at
  disposition:
    Open
    | Closed {
        reason:
          editor_session_closed
          | client_session_ended
          | project_unavailable
      }
}
```

Every intent and submission group binds exactly one partition. A partition
never rewrites its Editor Session. This preserves the ubiquitous-language
definition of Local Edit Journal as one Project Scope and Editor Session while
retaining one Project-wide local order for deterministic cross-tab
reconciliation. Each open partition admits a `CompletedIntentRecord`.

### 3.2 Immutable intent records

The journal has two closed intent kinds. Each receives one unique, never-reused
`local_intent_sequence` in the same transaction that makes its complete payload
durable.

```text
CompletedIntentRecord {
  completed_intent_record_id
  local_intent_sequence
  journal_partition_id
  project_scope
  editor_session_id

  chapter_object_id
  base_snapshot_id
  base_activity_position
  target_refs
  expected_authoritative_heads
  expected_proposal_heads
  proposal_target (optional: exact Proposal, Operation, Revision, and Block)
  proposal_anchors
  observed_ownership_partition

  author_edit_unit {
    normalized_primitives
    selection_snapshot
  }
  retry_source
  editor_contract_revision
  undo_group_binding

  payload_chain_ref
  payload_digest
  projection_dependency { snapshot_id, prior_sequence }
  follows_submission_group (optional, version 5) {
    journal_submission_group_id
  }
  created_at
}

ExplicitEditorCommandRecord {
  explicit_command_record_id
  local_intent_sequence
  journal_partition_id
  project_scope
  editor_session_id

  command_kind
  exact_semantic_payload_ref
  semantic_payload_digest
  exact_target_head_anchor_bindings
  editor_contract_revision
  author_visible_decision_ref
  created_at
}
```

`CompletedIntentRecord` mirrors the Core `AuthorEditUnit` exactly: its
`selection_snapshot` is nested inside that unit and there is no parallel
selection list. It contains no action class, request contract, idempotency key,
challenge, Command, or Admission. The journal cannot choose authoritative
versus Proposal routing.

IndexedDB version 5 adds only the optional `follows_submission_group` binding.
A record without it binds its stored base fields, as in version 4. A record with
it follows the unsettled group G. Its base fields then record the projection base
at append time, and they are not its submission binding. Its submission binds the
installed base Snapshot and the authoritative heads of G when G applies.

The editor writes such a record for input during the request of a group, a
Challenge wait, or an unknown outcome (ADR 0065, section 5.3). The binding names
the latest group.

Take the group that covers the
record just before a run of these records. The run binds the installed base of
that group after that group applies. The checkpoint of an authoritative run must
also be equal to the installed text. After a `proposal_revised` group, the run
binds the session base. A candidate run binds the latest Proposal Revision that
the settlements before the run give.

When that group ends in another way, the run has no binding. No request sends it,
and the tab opens a new Editor Session for its text (section 2.2.1, ADR 0158). A reader
that finds a binding that names no earlier group also enters local
recovery. The records stay immutable in each case.

A version 5 Journal upgrades to version 6 (ADR 0107). A version 5 partition
identifier has the writer generation after the Editor Session identifier. In
the version-change transaction, the upgrade changes that identifier in each
field and key that stores it, and it removes the writer fields from each row.
It changes no other text, so the text of the author stays. A frozen request
keeps the form that the client sent, because its digest names that form. Each
version 6 identifier gets the partition of the highest writer generation that
has records or groups. The rows of another partition stay as they are: a
partition with an identifier that does not match its fields, a partition with
a group that has no version 5 request, and a partition whose version 6
identifier is the identifier of a stored partition. When such a partition has
work that the Server does not have, its last Chapter text and the text of each
candidate with unsent input go to the retained local recovery rows, which each
Editor Session of the Project shows. When the client cannot read its groups,
the text comes from its records only.

A tab opens the Session of the changed rows only when no other open tab has it:
the tab holds the Web Lock of that Session, as for each Editor Session. A tab
with no Editor Session in its session storage opens the first such Session.
When that Session cannot open, because the Server does not have it or a check
of its Journal fails, its text goes to local recovery, and the tab opens a new
Session. A request or a write that fails changes nothing of that Session: the
page is read-only for that load, and the next load tries again (ADR 0158).

A version 5 group that the client sent keeps its v1 request, its digest, and
its capsule, because the Server keeps that Admission. The next save asks for
its outcome as today, and no POST of it goes again. A version 5 group with no
capsule was never sent. After the open, the Web freezes it again as v2 with a
new idempotency key, and the next save sends it. When another tab completed
that freeze first, the group keeps the freeze of that tab. A settled group
keeps its v1 request as history. When the Server rejects a version 5 group (no
Admission), its text goes in a new Author Edit as v2 (section 2.2.1). The Web
never sends a v1 request.

The Web has no upgrade from a Journal version before 5
([ADR 0099](../adr/0099-remove-the-compatibility-with-earlier-local-edit-journal-versions.md)). When IndexedDB asks for an upgrade from such a version,
the Web aborts the version-change transaction. The open fails, and the earlier Journal keeps its
version and each row. The editor enters read-only local recovery with
`local_journal_unavailable`, as for a Journal of an unknown version. It does
not show the text of that Journal, and the readable export of the Server text
stays available.

An `ExplicitEditorCommandRecord` durably represents Acceptance,
rejection, withdrawal, supersede,
Author Undo, or another explicit editor command before network
submission. It is never coalesced. Before Admission, its protected transport
attempts may only finish that same already-confirmed submission; after
Admission, uncertainty can never automatically invoke it.

### 3.3 Bounded payload representation and checkpoints

Direct-edit intent records store completed intent as a bounded chain of typed
structural patches over one exact materialized checkpoint. The journal does not
copy the whole chapter before and after every intent.

```text
JournalPayloadChain {
  checkpoint_ref {
    chapter_object_id
    materialized_payload
    materialized_payload_digest
    source_snapshot_id
    source_heads
    proposal_target (optional)
    proposal_head_revision_ids (required with proposal_target)
  }
  ordered_patch_refs {
    patch_id
    completed_intent_record_id
    local_intent_sequence
    normalized_primitives
    resulting_payload_digest
  }
}
```

An authoritative chain uses the materialized Chapter checkpoint and has no
Proposal target. A candidate chain uses the candidate text checkpoint, binds
the exact Proposal target, and retains the complete observed Proposal Head set.
The checkpoint of a candidate run that follows a group is the candidate text
before the run. The check of the Journal compares it with the last earlier record
of that candidate when local recovery does not have that record and the settled
groups lead from its Revision to that of the run. Else the text changed outside
this Journal, and the checkpoint stands by itself.

While a save of a Proposal has no result, a Proposal read can give a Revision
that this Journal does not know. A card on the page then keeps its Revision and
its unsent input until the save settles, and the page reads the Proposal again.
After a load, the page has no earlier Revision to keep, so the candidates of that
Proposal take no input until the save settles. After a load with
`needs_attention`, no candidate takes input.
Its patches contain one `ReplaceSelection` primitive per intent. Candidate
patches never change the authoritative Chapter projection.

Each run of records that follow a group (section 3.2) has its own authoritative
chain. Its checkpoint is the full projection text before the first record of the
run, and its source fields are the projection base at that time. Thus each later
group collects alone (section 11).

Input after a settled group starts a new chain, also when the base did not
change. An append never continues a chain whose last record a group covers.

These optional fields extend the IndexedDB version 4 record shape, and version 5 keeps them.
Existing records without them retain their authoritative checkpoint behavior;
they are not assigned a candidate target during recovery. A candidate record
with a missing target, missing head set, or inconsistent checkpoint fails
closed. No IndexedDB version change or rewrite of old records is required.

Every retained direct-edit record must be reconstructable to its exact
`AuthorEditUnit` and complete structured author-edit payload without a network,
cache, DOM, ProseMirror history, or collected predecessor. Every retained
explicit-command record must likewise reconstruct its complete semantic
payload. Checkpoint replacement is atomic: the new
materialization and all still-required patch coverage become durable before
the old materialization or patches are eligible for collection. Patch count,
materialization cadence, byte ceilings, and performance targets are supplied
by the applicable Protocol Limit Profile and the measurement owner; this
contract does not invent numerical thresholds.

### 3.4 Atomic local durability

One IndexedDB transaction atomically:

1. validates the Project Scope store and schema;
2. allocates `local_intent_sequence`;
3. writes the immutable intent record, complete payload or patch bytes,
   digests, and referenced checkpoint;
4. advances the journal's durable high-watermark; and
5. records the projection dependency needed to reproduce the pending view.

Network submission cannot start before this transaction commits. The author
may see the browser's native editing response during the interaction, but the
Web Client may label the edit `saving` only after it can rebuild that completed
intent from durable journal bytes.

Before accepting more editing input, the client proves that the current
journal schema, transaction, checkpoint, and complete-payload reconstruction
are usable. Quota, corruption, schema incompatibility, or persistence failure
stops new editing and submission and enters read-only local recovery.
In-memory or copyable text remains plainly labelled local payload. It is not an
Artifact, Snapshot, or successful save (section 9).

### 3.5 Frozen groups, transport attempts, and browser evidence

Network submission is owned by a separate group identity:

```text
JournalSubmissionGroup {
  journal_submission_group_id
  journal_partition_id
  project_scope
  editor_session_id

  ordered_coverage: NonEmptyList {
    local_intent_sequence
    intent_record_ref
    payload_digest
  }
  covered_sequence_range { first, last }

  action_class: direct_editor_action | explicit_editor_command
  api_major
  method
  route_template
  command_schema
  command_kind
  digest_profile
  idempotency_key

  frozen_request_body_ref
  frozen_request_digest_input_ref
  frozen_payload_coverage_digest
  frozen_at
}

GroupReconciliation =
  NoReconciliationNeeded {
    basis:
      frozen_not_submitted
      | active_attempt {
          transport_attempt_id
          prior_no_admission_proof_observation_id | null
        }
  }
  | TransportOrAdmissionUnknown {
      transport_attempt_id
      exact_transport_retry_capsule_id
    }
  | KnownSettlementQuery {
      source_observation_id
      settlement_query
    }
  | ProtocolIncompatibleAccepted {
      accepted_observation_id
      settlement_query
    }
  | OutcomeQueryUnresolved {
      original_delivery_unknown_attempt_id
      strongest_valid_observation:
        NoOutcomeObserved
        | ChallengeIssued { expires_at }
        | AdmissionCommitted {
            command_id
            author_command_admission_id
            reconciliation_required: true
          }
      latest_outcome_query_attempt_id
      latest_outcome_query_observation_id | null
    }
  | ProvenNoAdmission {
      proof_observation_id
      disposition:
        terminal_pre_admission_refusal
        | fresh_challenge_permitted
    }
  | TerminalResolved {
      terminal_observation:
        PreAdmissionProblem { protocol_observation_id }
        | Committed {
            observation:
              CommandResponse { protocol_observation_id }
              | OutcomeQueryResponse { outcome_query_observation_id }
          }
        | OutcomeQueryRejected { outcome_query_observation_id }
        | RequiresReconfirmation { protocol_observation_id }
    }

GroupSettlement =
  Unsettled
  | PreAdmissionRefused {
      pre_admission_problem_observation_id
    }
  | OutcomeQueryRejectedNoAdmission {
      outcome_query_observation_id
      reason: challenge_expired_unconsumed
      observed_at
    }
  | AppliedReceiptSettled {
      apply_author_edit_applied_observation_id
      receipt_ref: DomainReceiptRef
      project_activity_position
      committed_at
    }
  | ZeroAuthorityReceiptSettled {
      apply_author_edit_zero_authority_observation_id
      receipt_ref: DomainReceiptRef
      result: ProposalRevised | NoEffect | Conflicted | Refused
      committed_at
    }
  | OtherEditorReceiptSettled {
      other_editor_committed_observation_id
      receipt_ref: ReceiptRef
      project_activity_position
      committed_at
    }
  | RequiresReconfirmation {
      requires_reconfirmation_observation_id
      author_command_admission_id
      reconfirmation_reason
      recorded_at
    }

AuthorSurfaceConvergence =
  Pending
  | AppliedReceiptConverged {
      apply_author_edit_applied_observation_id
      receipt_ref: DomainReceiptRef
      project_activity_position
      projection_proof:
        ProcessedProjectActivity {
          processed_through_project_activity_position
        }
        | SnapshotProjection {
            snapshot_id
            snapshot_activity_position
          }
      resulting_heads
      resulting_surface_refs
    }
  | ZeroAuthorityReceiptVisible {
      apply_author_edit_zero_authority_observation_id
      receipt_ref: DomainReceiptRef
      result: ProposalRevised | NoEffect | Conflicted | Refused
      unchanged_installed_base_proof | attention_surface_proof
    }
  | OtherEditorReceiptConverged {
      other_editor_committed_observation_id
      receipt_ref: ReceiptRef
      project_activity_position
      projection_proof:
        ProcessedProjectActivity {
          processed_through_project_activity_position
        }
        | SnapshotProjection {
            snapshot_id
            snapshot_activity_position
          }
      resulting_heads
      resulting_surface_refs
    }
  | PreAdmissionRefusalConverged {
      pre_admission_problem_observation_id
      local_refusal_surface_id
      preserved_local_payload_ref
    }
  | OutcomeQueryRejectedVisible {
      outcome_query_observation_id
      local_rejected_surface_id
      preserved_local_payload_ref
    }
  | ReconfirmationConverged {
      requires_reconfirmation_observation_id
      author_command_admission_id
      preserved_local_payload_ref
      local_reconfirmation_surface_id
    }

AuthorAttention =
  None
  | Required { reason, local_author_surface_id }
  | Resolved { decision_receipt_ref | local_resolution_observation_id }

GroupPayloadRetention =
  Retained
  | Eligible { eligibility_evidence }
  | Collected { collection_fence }
```

Coverage is strictly ordered by `local_intent_sequence`, contains no duplicate
or skipped record inside its `covered_sequence_range`, and is complete for the
frozen body. Once grouped, one intent record belongs to exactly one
not-yet-collected group; groups never overlap. A direct-edit group contains one
or more `CompletedIntentRecord` values. An explicit-command group contains
exactly one `ExplicitEditorCommandRecord`. The group—not an intent record—owns
the action class, request contract, idempotency key, final body and digest
coverage, transport, reconciliation, Admission, settlement, convergence, and
collection lifecycle. Its transport, reconciliation, settlement, convergence,
attention, and retention axes advance only through the positive transitions
below.

Before each physical send, the Protected Web Client durably commits one
short-lived exact-retry capsule in a protected IndexedDB store:

```text
ProtectedExactTransportRetryCapsule {
  exact_transport_retry_capsule_id
  journal_submission_group_id
  project_scope
  client_session_binding_ref
  client_session_generation
  request_identity {
    api_major
    method
    route_template
    command_schema
    command_kind
  }
  exact_request_body_ref
  canonical_command_digest
  digest_profile
  exact_client_controlled_headers {
    "Idempotency-Key": idempotency_key
    "X-StoryOS-Anti-Forgery": anti_forgery_nonce, not for ApplyAuthorEdit
    "Content-Type": content_type
  }
  challenge_expires_at, not for ApplyAuthorEdit
  committed_before_send_at
  disposition:
    Available
    | Collected {
        reason:
          replayable_response_evidence_durable
          | original_attempt_proven_no_admission
      }
}
```

The capsule contains only the exact request and client-controlled header
material required by #58 to replay the same Scope, method, route, kind, key,
body, and digest, including the returned nonce. It is never exposed to the
editor DOM, diagnostics, logs, export, clipboard, extension, Tool, or MCP
surface and is never authority. The protected Client Session credential
remains owned by its normal binding; the capsule cannot replace or renew it.
`challenge_expires_at` is the challenge response's public expiry, not an
Admission issuance time or lifetime. An `ApplyAuthorEdit` is one request with no
Command Challenge request before it, so its capsule has no nonce (ADR 0160). The
client does not read the nonce of an `ApplyAuthorEdit` capsule of an earlier page.
Exact replay revalidates the same protected Host, Origin, and Client Session
binding at send time. If any is invalid or expired, the original delivery
remains unknown and the client never sends blindly.

For an `ApplyAuthorEdit` initial attempt whose acknowledgement is wholly absent,
`getApplyAuthorEditOutcome` is the first reconciliation action. The browser uses
the original `idempotency_key` in the route and sends no nonce. It revalidates the exact protected
Host, Project Scope, current Client Session binding and generation, and complete
stored challenge binding. It does not perform `ExactTransportReplay` before this
read. The one exception is an answer to the first attempt that is a problem of
StoryOS with a code of rule 8 of ADR 0160, which the Server gives only before a
Challenge exists. This one copy changed nothing, so the client removes its capsule
and its attempt, and the group is a group that was never sent. Each other answer
leaves the delivery unknown. The same answer to a later attempt tells nothing about
an earlier one, so the client closes the key (`closeAuthorEditKey`), but at the
rate limit it waits.
The read uses `SensitiveSafeReadWithRefererFallback`. Every success and Problem
response is `Cache-Control: no-store`; a cache is never outcome evidence.

Physical delivery is an append-only attempt log:

```text
PhysicalTransportAttempt {
  transport_attempt_id
  journal_submission_group_id
  attempt_ordinal
  attempt_kind:
    Initial
    | ExactTransportReplay {
        replay_of_transport_attempt_id
      }
    | FreshChallengeAfterProvenNoAdmission {
        proof_observation_id
      }
  exact_transport_retry_capsule_id
  started_at
  outcome:
    InFlight
    | ResponseObserved { protocol_observation_id }
    | DeliveryUnknown {
        observed_at
        evidence:
          connection_lost
          | process_crashed
          | response_unreadable
      }
}
```

Every send names a capsule already committed before `started_at`. An initial
or fresh-challenge attempt owns a new capsule; an exact replay reuses the
original capsule byte-for-byte. A fresh-challenge attempt is legal only after
positive no-Admission proof and commits a new capsule with the new nonce but
the same frozen Scope, method, route, kind, key, body, and digest. Each group
has at most one `FreshChallengeAfterProvenNoAdmission` attempt; another
no-Admission refusal terminates that original logical submission rather than
opening a challenge loop. The latest attempt's `InFlight` record is durably
appended before the network send and derives the current transport view; the
append-only log makes a second `InFlight` reachable without rewriting an
earlier attempt.

The Web Client stores no universal Admission attachment. It appends only
locally identified observations whose protocol fields are copied from the
exact received #58 variant:

```text
BrowserProtocolObservation =
  PreAdmissionProblemObservation {
    protocol_observation_id
    local_problem_payload_ref
    exact_problem_payload_digest
    type
    status
    code
    retryability
    correlation_id
    project_scope | null
    command_id: null
    author_command_admission_id: null
    settlement_query: null
    recovery_disposition: null
    safe_conflict | null
    resync | null
    limit_profile_revision
    observed_at
  }
  | UnresolvedTransportProblemObservation {
      protocol_observation_id
      local_problem_payload_ref
      exact_problem_payload_digest
      type
      status
      code
      retryability
      correlation_id
      project_scope | null
      command_id | null
      author_command_admission_id: null
      settlement_query: null
      recovery_disposition: null
      safe_conflict | null
      resync | null
      limit_profile_revision
      observed_at
    }
  | AcceptedObservation {
      protocol_observation_id
      acknowledgement_kind: "accepted"
      envelope_version
      command_id
      project_scope
      correlation_id
      operation_ref
      settlement_query
      admitted_activity_position
      accepted_at
      limit_profile_revision
    }
  | ApplyAuthorEditAppliedObservation {
      protocol_observation_id
      schema_id: "storyos.command.apply-author-edit.response.v2" | "storyos.command.apply-author-edit.response.v3"
      command_id
      author_command_admission_id
      project_scope
      correlation_id
      receipt: DomainReceipt { result: AuthoritativeApplied }
      effect: AuthoritativeApplied {
        authoritative_revision
        authoritative_commit_id
        author_action_sequence
        project_activity_position
      }
      // v3 only, and only on the first run of the edit: the Editor Session after the edit, as a read gives it. The
      // Web then sends no read of the Editor Session (ADR 0106).
      editor_session_state?: { editor_session, base_snapshot, author_undo_frontier_sequence? }
      completed_intent_record_id
      local_intent_sequence
      observed_at
    }
  | ApplyAuthorEditZeroAuthorityObservation {
      protocol_observation_id
      schema_id: "storyos.command.apply-author-edit.response.v2" | "storyos.command.apply-author-edit.response.v3"
      command_id
      author_command_admission_id
      project_scope
      correlation_id
      receipt: DomainReceipt { result: ProposalRevised | NoEffect | Conflicted | Refused }
      effect: ProposalRevised | NoEffect | Conflicted | Refused
      completed_intent_record_id
      local_intent_sequence
      observed_at
    }
  | OtherEditorCommittedObservation {
      protocol_observation_id
      acknowledgement_kind: "committed"
      envelope_version
      command_id
      project_scope
      correlation_id
      receipt_ref: ReceiptRef
      project_activity_position
      committed_at
      limit_profile_revision
    }
  | RequiresReconfirmationObservation {
      protocol_observation_id
      acknowledgement_kind: "requires_reconfirmation"
      envelope_version
      command_id
      project_scope
      correlation_id
      author_command_admission_id
      reconfirmation_reason
      recorded_at
      limit_profile_revision
    }
  | OutcomeUnknownProblemObservation {
      protocol_observation_id
      local_problem_payload_ref
      exact_problem_payload_digest
      type
      status
      code
      retryability: outcome_unknown
      correlation_id
      project_scope
      command_id
      author_command_admission_id
      settlement_query
      recovery_disposition: reconciliation_required
      safe_conflict | null
      resync | null
      limit_profile_revision
      observed_at
    }
```

`protocol_observation_id`, `local_problem_payload_ref`,
`exact_problem_payload_digest`, and `observed_at` are browser-local envelope
facts. Every other field in an observation is copied only when its named #58
variant supplies it.

`PreAdmissionProblemObservation` is classified only when the exact #58 Problem
semantics positively prove that the observed attempt created no Admission or
Receipt. Its payload reference is local storage for the received sanitized
Problem representation, not a Server refusal-record reference.
`UnresolvedTransportProblemObservation` preserves an exact safe Problem such
as a concurrent `command_in_progress` or a replay attempted after Client
Session invalidation; it makes no Admission/Receipt/settlement claim and leaves
the group `TransportOrAdmissionUnknown`.
`AcceptedObservation` proves only the fields in `Accepted`; it does not prove
an Author Command Admission identity or terminal state.
`ApplyAuthorEditAppliedObservation` maps to `AppliedReceiptSettled`.
`ApplyAuthorEditZeroAuthorityObservation` maps to
`ZeroAuthorityReceiptSettled`. `OtherEditorCommittedObservation` retains the
pre-correction Receipt/Activity shape and maps to
`OtherEditorReceiptSettled`.
`RequiresReconfirmationObservation` has no Receipt or settlement query.
`OutcomeUnknownProblemObservation` records a separate `StoryOSProblem`, makes
no Receipt-presence claim, and carries the exact non-null settlement query
supplied by #58. No observation fabricates issuance/expiry, a
client-addressable Admission/refusal/settlement record, or a field absent from
its protocol variant.

The missing-first-acknowledgement read has a separate append-only attempt and
observation identity. Each physical GET, and each POST that closes the key,
appends exactly one attempt; each valid
200 response appends exactly one immutable observation. A repeated GET may have
a new query correlation and observation while the reducer still creates only
one lifecycle effect. It does not reinterpret a command response observation:

```text
ApplyAuthorEditOutcomeQueryAttempt =
  {
    outcome_query_attempt_id
    journal_submission_group_id
    exact_transport_retry_capsule_id
    request_identity {
      // `getApplyAuthorEditOutcome`, or `closeAuthorEditKey` with its method,
      // its route, and its schema (ADR 0160).
      method: GET | POST
      route_template: /api/v1/projects/{project_id}/manuscript/author-edit-outcomes/{idempotency_key}[/close]
      request_schema
      idempotency_key
    }
    started_at
    outcome:
      InFlight
      | QueryUnavailable {
          observed_at
          evidence: delivery_unknown | safe_problem | invalid_envelope
          local_response_payload_ref | null
          exact_response_payload_digest | null
        }
      | ResponseObserved { outcome_query_observation_id }
  }

ApplyAuthorEditOutcomeQueryObservation =
  {
    outcome_query_observation_id
    outcome_query_attempt_id
    journal_submission_group_id
    exact_transport_retry_capsule_id
    local_response_payload_ref
    exact_response_payload_digest
    // The Journal record keeps this schema id and the field name below. The
    // nested response is the v2 or v3 response that the outcome Query (v1 or
    // v2) gave, with no Editor Session state (ADR 0106). The answer of a close
    // has the same outcome forms, so its observation keeps this schema id too.
    schema_id: storyos.query.apply-author-edit-outcome.response.v1
    query_correlation_id
    project_scope
    observed_at
    outcome:
      Committed { exact_apply_author_edit_response_v2 }
      | RejectedNoAdmission { reason: challenge_expired_unconsumed }
      | StillUnknown {
          observation:
            ChallengeIssued { expires_at }
            | AdmissionCommitted {
                command_id
                author_command_admission_id
                reconciliation_required: true
              }
        }
      | RequiresReconfirmation {
          command_id
          author_command_admission_id
          reconfirmation_reason:
            admission_expired
            | binding_changed
            | direct_edit_intent_unrecoverable
        }
  }

OutcomeQueryReducer =
  NoOutcomeObserved -> ChallengeIssued | AdmissionCommitted | Rejected | RequiresReconfirmation | Committed
  ChallengeIssued(exact same expires_at) -> ChallengeIssued | AdmissionCommitted | Rejected | RequiresReconfirmation | Committed
  AdmissionCommitted(same Command and Admission) -> AdmissionCommitted | RequiresReconfirmation | Committed(same identities)
  QueryUnavailable -> preserve strongest_valid_observation
  Rejected | Committed | RequiresReconfirmation -> terminal immutable
  late original POST acknowledgement + GET Committed -> one exact settlement
```

The complete query attempt and observation bind the frozen group, protected
capsule, query request, public response envelope, local response bytes, and
local observation time in one Journal transaction. `query_correlation_id` is
the query envelope identity. It is distinct from the nested original command
correlation inside a `Committed` response. The state reducer exact-deduplicates
the derived lifecycle effect but never discards either immutable channel
observation. The editor does not display saved, rejected, or settled and does
not release a dependent group until that complete Journal transaction commits.
A first durable terminal command-response or outcome-query channel supplies the
tagged `Committed.observation`; a later exact matching channel appends evidence
without replacing that terminal identity or creating another settlement.
A changed Project Scope, idempotency key, Command, Admission, Receipt, command
correlation, digest, or result relation fails closed as protocol/corruption
evidence and preserves the prior valid state.

`RejectedNoAdmission` enters
`TerminalResolved { OutcomeQueryRejected { outcome_query_observation_id } }`,
`OutcomeQueryRejectedNoAdmission { outcome_query_observation_id, reason,
observed_at }`, and
`OutcomeQueryRejectedVisible { outcome_query_observation_id,
local_rejected_surface_id, preserved_local_payload_ref }`. All three records
name the same exact query observation. This branch is not a Problem observation,
Receipt, Activity, or saved result. The closed group does not go again. Its text
goes in a new Author Edit, or to local recovery (section 2.2.1, ADR 0158).

The safe outcome Query does not consume the nonce or create a new Admission,
Command, nonce, or idempotency record. When it observes one clean open
Admission, the Server may complete the already-admitted `direct_editor_action`
or append terminal `RequiresReconfirmation`. That restricted same-Admission
recovery may invoke Core, create a Receipt or Activity, or change authority
for the original identity. A query transport failure, malformed response, or
canonical non-200 Problem remains unresolved and records only the exact local
evidence that is available. No `Rejected` or `StillUnknown` branch releases
the dependent queue, collects the capsule or payload, or silently succeeds.
Only `StillUnknown { ChallengeIssued }` and HTTP 404 permit a replay: the stored
request goes again, with its key (ADR 0159, ADR 0160). The 404 is no proof that the
save did not arrive. The transaction that writes the attempt first checks that the
group is still `Unsettled` and that its strongest observation is not
`AdmissionCommitted`. No other branch invokes or replays the
command.
This client-first bootstrap applies only to `ApplyAuthorEdit`. It does not add
the outcome route to another command lifecycle.

The client-observable versus Server-only audit is closed:

| Authoritative Server fact | Permitted browser-local evidence |
| --- | --- |
| `PreAdmissionRefusalRecord` identity and audit fields | no record reference; only the exact sanitized Problem observation and local correlation |
| Author Command Admission record, issuance time, and expiry | no universal local copy; Admission ID only when the exact received variant supplies it through `ApplyAuthorEditAppliedObservation`, `ApplyAuthorEditZeroAuthorityObservation`, `RequiresReconfirmationObservation`, `OutcomeUnknownProblemObservation`, or the outcome Query `AdmissionCommitted` observation; only `ChallengeIssued` supplies challenge expiry |
| Admission settlement record/reference | no local record reference; only the exact applied, zero-authority, other-editor committed, or `RequiresReconfirmationObservation` branch |
| outcome bootstrap and settlement Query | the named `getApplyAuthorEditOutcome` route uses only the original capsule key; any other settlement Query exists only when `Accepted` or `outcome_unknown` supplies it |
| idempotency and nonce record identities | no Server-record references; only frozen local key/digest plus the protected exact-retry capsule |
| typed Receipt | the exact Receipt supplied by a committed response |
| Project Activity position | only an owning Activity-backed tagged result; for `ApplyAuthorEdit` this is only `AuthoritativeApplied` |

The Server-side Admission, refusal, idempotency, nonce, and settlement records
remain authoritative and need not be client-addressable.

The legal positive state paths are:

```text
frozen group
  -> NoReconciliationNeeded { frozen_not_submitted }
  -> attempt Initial / NoReconciliationNeeded { active_attempt }

ApplyAuthorEdit initial attempt DeliveryUnknown
  -> OutcomeQueryUnresolved { NoOutcomeObserved }
  -> attempt getApplyAuthorEditOutcome using the same available capsule

outcome QueryUnavailable
  -> OutcomeQueryUnresolved { preserve strongest_valid_observation }

outcome StillUnknown ChallengeIssued | AdmissionCommitted
  -> OutcomeQueryUnresolved { advance only to the strongest valid observation }

outcome StillUnknown ChallengeIssued or HTTP 404, observed now
  -> attempt ExactTransportReplay using the same available capsule

outcome Rejected | Committed
  -> TerminalResolved through the exact outcome Query observation

other editor-command attempt DeliveryUnknown
  -> TransportOrAdmissionUnknown
  -> attempt ExactTransportReplay using the same available capsule

unresolved transport Problem
  -> TransportOrAdmissionUnknown

exact replay or initial response Accepted for a Release-1 editor command
  -> ProtocolIncompatibleAccepted {
       exact Accepted observation and settlement_query
     }

response OutcomeUnknown Problem
  -> KnownSettlementQuery { exact StoryOSProblem.settlement_query }

KnownSettlementQuery
  -> KnownSettlementQuery { repeated outcome_unknown }
     | ProtocolIncompatibleAccepted { unexpected Accepted }
     | TerminalResolved { Committed | RequiresReconfirmation }

positive no-Admission Problem proof for the original attempt
  -> ProvenNoAdmission
  -> TerminalResolved { PreAdmissionProblem }
     | attempt FreshChallengeAfterProvenNoAdmission /
       NoReconciliationNeeded {
         active_attempt { prior_no_admission_proof_observation_id }
       }

fresh-challenge attempt
  -> DeliveryUnknown | PreAdmissionProblem
     | ProtocolIncompatibleAccepted | Committed
     | RequiresReconfirmation

response Committed
  -> TerminalResolved { Committed }

response RequiresReconfirmation
  -> TerminalResolved { RequiresReconfirmation }
```

Each reconciliation transition is appended to the group's local state log;
the current state is the latest valid transition and earlier proof is never
rewritten or discarded.

`KnownSettlementQuery` always contains the query from its named
`OutcomeUnknownProblemObservation`; there is no nullable query state. Query
observation may later append an `ApplyAuthorEditAppliedObservation`,
`ApplyAuthorEditZeroAuthorityObservation`,
`OtherEditorCommittedObservation`, `RequiresReconfirmationObservation`, or
another `OutcomeUnknownProblemObservation`. A locally known `AcceptedObservation`
still makes no claim about Admission existence. For the Release-1 editor
commands owned here it instead enters `ProtocolIncompatibleAccepted`: the
browser preserves its exact operation/query evidence and all payload, pauses
the queue, and requires protocol resync or a compatible client/Server pair; it
does not assume any unspecified asynchronous terminal or follow that query as
an editor-command lifecycle. Any repeated query-bearing observation for the
same group must carry the same query; mismatch fails closed into resync rather
than selecting one.

The attempt-to-GC closure matrix is:

| Durable response observation | Reconciliation / settlement | Capsule and journal consequence |
| --- | --- | --- |
| unresolved transport Problem | `TransportOrAdmissionUnknown` / `Unsettled` | keep capsule and all payload; no GC |
| unexpected `Accepted` for a Release-1 editor command | `ProtocolIncompatibleAccepted` / `Unsettled` | response makes exact replay unnecessary, but the queue fails closed and payload remains GC-ineligible |
| `outcome_unknown` Problem | `KnownSettlementQuery` / `Unsettled` | no Receipt claim; payload remains GC-ineligible |
| positive no-Admission Problem, fresh challenge still permitted | `ProvenNoAdmission` / `Unsettled` | collect the old capsule, retain all payload, and commit the new capsule before resend |
| terminal pre-admission Problem, including after fresh-challenge resend | `TerminalResolved { PreAdmissionProblem }` / `PreAdmissionRefused` | collect the attempt capsule; journal GC still requires refusal-surface convergence and an exact complete successor |
| outcome Query unavailable or `StillUnknown` | `OutcomeQueryUnresolved` / `Unsettled` | keep capsule and all payload; preserve the strongest valid observation; no GC |
| outcome Query `RejectedNoAdmission` | `TerminalResolved { OutcomeQueryRejected }` / `OutcomeQueryRejectedNoAdmission` | collect the attempt capsule only after the exact query observation is durable; journal GC waits for `OutcomeQueryRejectedVisible`, an exact successor, and dependency closure |
| applied `ApplyAuthorEdit` v2 or v3 response, including from the outcome Query, exact replay, or fresh-challenge resend | `TerminalResolved { Committed }` / `AppliedReceiptSettled` | collect the attempt capsule; journal GC waits for applied Activity/Snapshot convergence and successor proof |
| zero-authority `ApplyAuthorEdit` v2 or v3 response, including from the outcome Query, exact replay, or fresh-challenge resend | `TerminalResolved { Committed }` / `ZeroAuthorityReceiptSettled` | collect the attempt capsule; never wait for or fabricate Activity; journal GC still requires the result-visible branch and an exact successor proof |
| other editor `Committed` response | `TerminalResolved { Committed }` / `OtherEditorReceiptSettled` | retain its Receipt/Activity convergence and successor rules |
| `RequiresReconfirmation`, including after a supplied settlement query | `TerminalResolved { RequiresReconfirmation }` / matching terminal settlement | collect the attempt capsule; journal GC waits for the visible terminal surface and section 11's exact successor rule |

The original capsule is collected only after a replayable response observation,
an outcome Query `Committed` or `RejectedNoAdmission` observation, or positive
no-Admission proof for the original attempt is durable. A crash
before capsule commit sends nothing. A crash after capsule commit but before
send leaves an unused replayable capsule. A crash after send but before
response durability leaves the preceding durable state. After reload, crash,
process restart, or continued current-process recovery, an `ApplyAuthorEdit`
`DeliveryUnknown` state with an available exact capsule and still-valid Client
Session permits only the protected outcome Query before any command replay.
Section 10 consumes this same rule; it selects `ExactTransportReplay` for
`ApplyAuthorEdit` only after that Query answers `StillUnknown { ChallengeIssued }`
or HTTP 404 (ADR 0159, ADR 0160). Other command classes retain their exact replay rule.
Server or PostgreSQL process interruption does not create a different first
browser action. Durable Server facts remain owned by the PostgreSQL Project
Storage, Isolation, and Migration Contract. The browser follows the same
DeliveryUnknown or durable-observation matrix.
Missing/corrupt capsule, invalid or expired Client Session binding, or
unverifiable request equality remains in the applicable inspectable unknown
state; it never permits a new challenge, changed request, or blind repeat.

Here, replayable response evidence means an exact durable `Accepted`,
`Committed`, `RequiresReconfirmation`, `outcome_unknown` Problem with its
query, terminal pre-admission Problem observation, or outcome Query
`Committed` or `RejectedNoAdmission`. An outcome Query `StillUnknown` or
`UnresolvedTransportProblemObservation` is not sufficient and keeps the
capsule `Available`.

An exact replay is the same logical submission, not a new command invocation.
If the nonce was already consumed, #58 permits it only to resolve the same
record, key, and digest to its in-progress or immutable prior response and it
can never create a second Admission. If the original send never consumed the
nonce, normal admission may process that one original submission once. If the
protocol instead positively proves that the original attempt created no
Admission, the same still-unadmitted frozen group may obtain a fresh
challenge. That is a new physical attempt, not recovery invocation of an
admitted command.
For a capsule whose attempt was never appended or started, the journal's
atomic persist-before-attempt order itself is positive proof that nothing was
sent; this is the only local no-Admission proof that does not require a Server
response.

Every typed Core result reaches one explicit Receipt settlement branch.
`AppliedReceiptSettled` is the Activity-backed `ApplyAuthorEdit` branch.
`ZeroAuthorityReceiptSettled` covers `ProposalRevised`,
`NoEffect`, `Conflicted`, and `Refused` without a Project Activity member.
`ProposalRevised` is a successful candidate edit: it creates one Proposal
Revision and one Forward Author Action, but no Authoritative Commit or
Project Activity. It is neither `NoEffect` nor Acceptance. Settlement, result
visibility, applied convergence, attention, and payload retention remain
separate axes and never override one another.

Release 1 has no Refused Edit Draft
([ADR 0073](../adr/0073-remove-the-refused-edit-draft-and-the-inline-proposal.md)).
The Local Edit Journal has no reader of a stored record or group of that path
([ADR 0099](../adr/0099-remove-the-compatibility-with-earlier-local-edit-journal-versions.md)). A record with a `draft_retry` source or a
`replace_structured_selection` primitive fails the Journal validation.

For Block Proposal candidate input, the frozen Journal group retains the exact
Proposal, Operation, current Proposal Revision, and manuscript Block target.
Its `ApplyAuthorEdit` request includes that target and the complete observed
chapter Proposal Head set. An ordinary Block edit has no Proposal target.
The journal, protected outcome query, and reload path must keep that distinction
through settlement; a stale candidate target never becomes an ordinary edit.

This correction is a contract-only hard cut, not an IndexedDB migration. At the
locked baseline, the Web journal writes `receipt_settled` only after it validates
`AuthoritativeApplied` and its Activity position; it cannot persist zero authority
or reinterpret an old record. A later runtime must version or migrate that record
and map it to `AppliedReceiptSettled` only when exact applied Receipt and Activity
fields prove the branch; every other old shape fails closed. This correction changes no IndexedDB version or persisted runtime value.

## 4. Completed intent and pre-Admission coalescing

One `CompletedIntentRecord` is the conservative direct-edit unit. Distinct
records retain distinct `AuthorEditUnit.normalized_primitives` and
`selection_snapshot` values and enter a group in local-intent order; their
semantic payloads are not required to be equal.

Composition completion, paste, cut, drop, each of `SplitBlock`, `JoinBlocks`,
`MoveBlock`, and `RetypeBlock`, and every explicit editor command are
**group flush boundaries** for input that does not wait behind a group.
The boundary record is isolated from records on both sides: the earlier group
freezes before it, and it freezes no later than its own completion. Every
explicit editor command is one `ExplicitEditorCommandRecord` and one
single-record submission group.
Ordinary typing, deletion, and selection replacement encoded as
`ReplaceSelection` may coalesce under the shared-binding rules below; a
`ReplaceSelection` produced by composition completion, paste, cut, or drop
still honors that input-origin flush boundary.
Input that waits behind an unsettled group goes on in one run, with no regard to
a pause or to its origin, up to the limits of one Author Edit. A step of local
undo and other input with a boundary between them have two runs (ADR 0159).

Before Admission issuance, adjacent completed `direct_editor_action` intents
may be coalesced only while:

- every admission-preparation input named by Author Command Admission
  sections 3 and 5 is present and equal;
- every shared `ApplyAuthorEdit` binding—Project Scope, chapter, retry source,
  target, ownership observation, Authoritative and Proposal Head,
  reservation, editor-contract revision, and author-visible undo-group
  binding—is equal;
- none of the candidate records belongs to a frozen group; and
- the applicable idle, intent, operation, and payload bounds remain proven.

Any difference or unverifiable fact freezes the earlier direct-edit group.
Coalescing chooses the ordered coverage of one `JournalSubmissionGroup`; it
never mutates or combines the immutable source intent records. One group-level
idempotency key applies only to the final combined request, and its physical
attempt commits the matching short-lived protected retry capsule, so no
per-intent idempotency identity can conflict. Coalescing never
alters local undo grouping, crosses a partition, includes an explicit command,
or applies to `explicit_editor_command`.

The #70-owned prerelease policy
selects the replaceable Release 1 window and ceilings. The current
`storyos.editor-contract.release-1.v3` retains that legacy policy and the request
digest binding. The retained v2 Journal read-only recovery boundary is
specified in the [Refused Edit Input profile](refused-edit-input-release-1-profile.md).
The selection is conservative prerelease policy, not a permanent
or real-user-validated product default.

The positive long-session case is therefore reachable: 240 consecutive typing
intents with distinct ordered `AuthorEditUnit` payloads/selections but equal
shared bindings may form one bounded group under the selected prerelease policy.
Changing any shared binding or
encountering composition completion, paste, cut, drop, `SplitBlock`,
`JoinBlocks`, `MoveBlock`, `RetypeBlock`, or an explicit command freezes the
group immediately, except for input that waits behind an unsettled group.

After the final body is frozen, the Server recomputes its canonical digest,
validates all bindings, claims idempotency, consumes the nonce record, and
issues and attaches one Admission. The group body, digest, ordered coverage,
and payload are immutable after that point. Later typing creates another
intent record and can never enter the admitted group.

## 5. Pending projection, chapter switching, and queueing

### 5.1 Pending Edit Projection

The Pending Edit Projection is rebuilt from one authorized durable Server
Snapshot plus retained journal payloads for the selected chapter. It is
immediate and non-authoritative. It never changes an Authoritative or Proposal
Head and never hides which bytes remain local.

The author-facing save state is derived:

| State | Exact meaning |
| --- | --- |
| `saving` | complete intent/command is durably journaled, but settlement or its applicable convergence branch remains pending |
| `saved` | an installed authorized Server base has no unsettled journal work and needs no attention, including a newly installed base with no local records, `AuthoritativeApplied` that has converged through its exact Activity/Snapshot position, or `NoEffect` that has resolved against the already-installed exact durable base without advancing that base |
| `needs_attention` | a zero-authority `Refused` or `Conflicted` result or an outcome Query rejection until the tab opens again (section 2.2.1; the page shows `saving` in this time), a converged reconfirmation or other typed result requires an author decision, or current evidence cannot safely reconstruct the surface |

The status line below the manuscript shows this state by the rule of
[UI standards](../design/ui-standards.md) ("Manuscript"): `saved` has no text,
`saving` shows 保存中 only when the state stays `saving` for 5 s with no
applied save, and `needs_attention` shows 需要处理. The attribute
`data-save-state` of the line always has the state.

`Accepted` HTTP acknowledgement, an exact replay that remains in progress, a
Receipt without its applicable result visibility or convergence proof, and an
Event without matching settlement remain `saving` or `needs_attention`; none
is `saved`. A zero-authority Receipt never waits for a nonexistent Activity.

Selection, Decorations, NodeViews, editor history, cursor position, and a
local DOM change that has not entered the Journal are presentation state. The exact `AuthorEditUnit.selection_snapshot` and
undo-group binding retained by an intent record are command/recovery evidence,
but restoring them does not make DOM state durable truth. A
`PreAdmissionRefusalConverged`, `OutcomeQueryRejectedVisible`, or
`ReconfirmationConverged` group can be fully converged while `AuthorAttention`
remains `Required`; it is never relabelled `saved` merely to express
convergence.

The Protected Web Client has one owner of the Pending Edit Projection: the
Editor Session writing controller of
[ADR 0046](../adr/0046-give-the-pending-edit-projection-one-owner-in-the-editor-session-writing-controller.md).
Only the controller installs a projection. A projection read that started
before the newest captured input never installs.

### 5.2 Chapter switching

Before changing the selected chapter, the client atomically completes the
current semantic intent and its journal transaction or refuses the switch with
an explicit local-recovery state. It never “commits pending browser state” to
authority.

Each chapter projection is rebuilt from its own Snapshot/Head facts plus the
applicable partition's intent records and groups targeting that chapter. The
Project retains one Project-local sequence allocator; switching chapters does
not create another partition, reorder the queue, merge groups across chapters,
or imply Core settlement. Returning to a chapter
restores its exact pending or attention surfaces from journal and durable
Server facts.

A tab shows the selected chapter at once as an Arriving
Chapter, from a copy in the memory of the tab, while the switch above runs with
no change
([ADR 0105](../adr/0105-let-the-author-type-in-a-selected-chapter-before-the-chapter-switch-settles-and-hold-that-input-in-the-tab.md)).
Arrival Input is outside the journal and outside the Pending Edit Projection.
It becomes normal input only at the hand-over to the Editor Session writing
controller, after the switch settled and the base Revision is the Revision of
the copy. In each other case no part of it goes to the controller, and the tab
shows it to the author as text that is not saved.

### 5.3 Submission scheduler

Each open partition owns one serialized author-command queue ordered
by each frozen group's first covered `local_intent_sequence`. It contains
direct-edit groups and every single-record explicit-command group. Release 1
begins submission of a later queued command only after the earlier command
reaches a terminal Admission settlement and the current Heads needed by the
later command have been revalidated. An earlier
`OutcomeQueryUnresolved`, `outcome_unknown`, gap, or required
resync pauses this queue. A terminal pre-admission refusal releases no
dependent group until its current bindings are explicitly rebuilt.

The queues of two Editor Sessions do not wait for each other. The Revision
and head compares of section 2.2 decide which of their commands apply.

The wait for the answer of a request does not delay the Journal append of a
captured input. While the request of a frozen group is in flight, during a
Challenge wait, and during an unknown outcome, input enters the Journal at once
as records that follow the frozen group (section 3.2). The wait does not hold the
queue. The frozen group and its idempotency key do not change. Each later run
freezes only after the group before it settles, so the groups submit in strict
intent order. Input in a Proposal candidate follows the same rule. When the
group of the candidate settles as `proposal_revised`, its records go to the
Server against the new Proposal Revision. After a conflict, a refusal, or no
Admission, the records stay in the Journal and are not sent, and the tab opens
again with their text in local recovery (ADR 0158).

Each Journal step of a submission (the freeze, the commit of the transport send,
the record of an unknown outcome, each settlement, and the projection reads) and
each append run in one order, so an append finds the Journal as it read it.
From a settlement write to the end of the submission, no append runs, so the
next append finds the state that the settlement gives: attention, an earlier
base, or a new Proposal Revision. After a persistence failure, a group whose
request did not go out stays in the Journal and is not sent; a request that went
out ends its settlement. A flush resolves when each input that was captured
before it is settled, needs attention, or has an outcome that is still unknown.
The input bound of 240 units counts only the input that is not in the Journal.
At the bound the editor stops input, the submissions go on, and the editor takes
input again when all of it is in the Journal. The size trigger counts the
unsettled records, and it does not count the group of a submission, from its
start to the install of its result (ADR 0159). A request of a submission with no
answer leaves the group unsettled, and the controller tries again after a pause
that doubles from 250 ms to 5 s. A save that settles, or the browser event
`online`, puts the pause back. While
the Journal append of a captured input did not end, the tab asks before it
unloads.

This serial browser admission order prevents dependent edits from overtaking
one another but is not Project authority order. An `ApplyAuthorEdit`
`Refused`, `Conflicted`, or `NoEffect` result allocates no Author Action or
Project Activity. Project authority remains ordered only by Core Heads, Author
Action Sequence, and Project Activity that an owning result actually creates.

## 6. Admission, acknowledgement, and reconciliation

### 6.1 Closed phase matrix

| Boundary | Proven fact | Client projection and next action |
| --- | --- | --- |
| capsule durable, before physical send | exact replay material exists; no delivery or Server fact | append the initial attempt and send once |
| `ApplyAuthorEdit` attempt `DeliveryUnknown`, capsule available, Client Session binding still exact | no claim whether Admission or Receipt exists | enter `OutcomeQueryUnresolved { NoOutcomeObserved }`; call the protected outcome Query first with the stored key; do not replay the command before its answer |
| `ApplyAuthorEdit` attempt `DeliveryUnknown`, capsule missing/corrupt or Client Session invalid/expired | no safe outcome read and no claim whether Admission or Receipt exists | remain `OutcomeQueryUnresolved { NoOutcomeObserved }`; block replay, fresh challenge, and dependent submission |
| another editor-command attempt `DeliveryUnknown`, exact capsule and Client Session still valid | no claim whether Admission or Receipt exists | retain `TransportOrAdmissionUnknown` and that command class's byte-identical exact-replay rule |
| outcome Query transport failure, malformed response, or canonical non-200 Problem | no new command-outcome evidence | append `QueryUnavailable`; preserve the strongest valid observation and remain `Unsettled`; after HTTP 404, send the stored request again with the same key (ADR 0160) |
| outcome Query `StillUnknown { ChallengeIssued }` | exact original challenge remains durable at the returned expiry; no Admission or rejection proof | retain `OutcomeQueryUnresolved`; accept only the same `expires_at`; keep queue, capsule, and payload blocked; send the stored request again with the same key (ADR 0159) |
| outcome Query `StillUnknown { AdmissionCommitted }` | exact Command and Admission exist and reconciliation remains required; no Receipt or Activity is named | advance the strongest observation to the exact admitted identity; keep queue, capsule, and payload blocked; never invoke or replay; repeat only the protected GET |
| outcome Query `RequiresReconfirmation` | terminal Admission settlement with no Receipt or Core effect | enter the exact no-Receipt terminal settlement; show the closed reason; never invoke the old command |
| outcome Query `Rejected { challenge_expired_unconsumed }` | positive proof that this identity created no Admission, Receipt, Activity, or authority | enter the exact query-rejected terminal reconciliation and settlement; do not fabricate a Problem, and do not send the closed group again; its text goes in a new Author Edit, or to local recovery (ADR 0158) |
| outcome Query `Committed` | exact nested `ApplyAuthorEditResponse` v2 or v3, with no Editor Session state | use the existing applied Receipt-plus-Activity or zero-authority Receipt-only settlement; exact-deduplicate any late POST acknowledgement |
| pre-admission Problem | exact safe `PreAdmissionProblemObservation`; no Admission or Receipt for the proven attempt | retain complete payload; either terminally show the typed refusal or, only when the exact Problem permits and the frozen request remains equal, enter `ProvenNoAdmission` before a fresh challenge |
| unexpected HTTP `Accepted` for a Release-1 editor command | exact asynchronous operation reference and settlement query; no browser-visible Admission identity or terminal fact | enter `ProtocolIncompatibleAccepted`; preserve payload, pause the queue, and fail closed for protocol resync/compatible deployment without claiming query convergence |
| HTTP `applyAuthorEdit` v2 or v3 `AuthoritativeApplied` | terminal `AppliedReceiptSettled`, exact typed Receipt, and applied-only Activity position | append `ApplyAuthorEditAppliedObservation`; wait for applied author-facing Activity/Snapshot convergence if not already observed |
| HTTP `applyAuthorEdit` v2 or v3 `ProposalRevised`, `NoEffect`, `Conflicted`, or `Refused` | terminal `ZeroAuthorityReceiptSettled` and exact typed Receipt; no Activity exists for this result | append `ApplyAuthorEditZeroAuthorityObservation`; make the exact result visible without advancing checkpoint, Activity watermark, authoritative projection, or active base |
| other editor HTTP `Committed` | terminal `OtherEditorReceiptSettled`, exact typed Receipt, and its existing Activity position | retain its Activity/Snapshot convergence contract |
| HTTP `RequiresReconfirmation` | terminal Admission settlement with no Receipt or Core effect | show the exact reconfirmation reason and the preserved local text in the local recovery panel; a later author confirmation creates a new command and Admission |
| post-admission `outcome_unknown` Problem | exact Admission identity and settlement query from that Problem; no claim about Receipt presence | enter `KnownSettlementQuery`; forbid blind retry or a new command derived from the uncertain one |
| Project Activity before an Activity-backed HTTP result | committed Event position, not necessarily the client's matching acknowledgement observation | retain/deduplicate the Event; for missing `ApplyAuthorEdit` acknowledgement use the protected outcome Query, otherwise use an actually supplied settlement query or the owning command's permitted recovery action; converge only after the exact Receipt/result is known |
| Activity-backed HTTP result before projection reaches `project_activity_position` | applied Receipt settlement known, author-facing projection not yet converged | retain payload and wait/replay/query until Event processing or a Snapshot proves a position at or beyond the settlement |

`Accepted` never carries or implies a typed Receipt and is not an Admission
terminal state; it also does not prove an Admission identity. A qualifying
pre-admission Problem proves Receipt and Admission absence only for the
attempt it positively classifies. Post-admission uncertainty never proves
Receipt absence.

Release 1 closes the acknowledgement route for every editor command consumed
by this contract:

| Editor command class | Owning execution shape | Permitted first terminal/nonterminal response |
| --- | --- | --- |
| `ApplyAuthorEdit` | complete owning short transaction | `Committed`, `RequiresReconfirmation`, or pre/post-admission `StoryOSProblem`; never `Accepted` |
| explicit editor decisions, including Proposal, undo, and reversal controls | complete owning short transaction | `Committed`, `RequiresReconfirmation`, or pre/post-admission `StoryOSProblem`; never `Accepted` |

This is the protocol's existing rule that work able to settle in its owning
short transaction uses `Committed`; long work is modeled as an asynchronous
operation before Author Command Admission. The general #58 `Accepted` variant
remains nonterminal for command kinds that legitimately own asynchronous work,
but receiving it for one of these Release-1 editor commands is a protocol
incompatibility, not a promise that the editor can obtain a defined terminal
state from its query.

### 6.2 Reconciliation matrix

When the first `ApplyAuthorEdit` acknowledgement is wholly absent, section 3.5's
protected `getApplyAuthorEditOutcome` read runs first from the original capsule;
the browser never sends the command again before that read. After the answer
`StillUnknown { ChallengeIssued }` or HTTP 404, it sends the stored request again
with the same key (ADR 0159, ADR 0160). This contract
consumes the existing #58 route and adds no public route. For other command
classes, the existing exact-replay and supplied-settlement-query rules remain
unchanged. When an `outcome_unknown` Problem actually supplies a settlement
query, reconciliation uses that exact query. An unexpected
`Accepted` preserves its exact query only as protocol-incompatibility evidence;
the Release-1 editor lifecycle does not follow it. Outside the named
`ApplyAuthorEdit` outcome route and an exactly supplied settlement query, the
browser has no query and never invents one. Journal presence, cache, process
state, missing HTTP, or Event arrival is never an effect oracle.

| Authoritative finding | Required client behavior |
| --- | --- |
| exact replay for another command returns `PreAdmissionProblemObservation` that positively proves the original attempt created no Admission | enter `ProvenNoAdmission`; either terminally resolve that refusal or, only when its retry semantics and every frozen local fact allow, obtain a fresh challenge and append a fresh physical attempt |
| outcome Query returns `applyAuthorEdit` v2 or v3 `AuthoritativeApplied` | append the exact query observation and one `ApplyAuthorEditAppliedObservation` lifecycle effect, enter terminal `AppliedReceiptSettled`, wait for its exact Activity/Snapshot convergence, and never invoke again |
| outcome Query returns `applyAuthorEdit` v2 or v3 `ProposalRevised`, `NoEffect`, `Conflicted`, or `Refused` | append the exact query observation and one `ApplyAuthorEditZeroAuthorityObservation` lifecycle effect, enter terminal `ZeroAuthorityReceiptSettled`, make that exact Receipt result visible, with no Activity/checkpoint/projection/base advance, and never invoke again |
| outcome Query returns `Rejected { challenge_expired_unconsumed }` | append `RejectedNoAdmission`; enter `OutcomeQueryRejectedNoAdmission` and `OutcomeQueryRejectedVisible` through the same query observation identity; retain the author payload and never send this group again. The Server proved that the first request cannot apply, so its Chapter text goes in a new Author Edit when it can (section 2.2.1), and input in a candidate goes to local recovery |
| outcome Query returns `StillUnknown { ChallengeIssued }` | preserve `OutcomeQueryUnresolved`, exact same expiry, `Unsettled`, queue block, capsule, and payload; no success or rejection; send the stored request again with the same key (ADR 0159) |
| outcome Query returns `StillUnknown { AdmissionCommitted }` | preserve the exact Command and Admission as the strongest valid observation, remain `Unsettled`, and never invoke or replay the admitted command |
| outcome Query returns `RequiresReconfirmation` | append that exact observation, enter the terminal no-Receipt settlement, and never invoke the old command |
| outcome Query transport or Problem handling is unavailable | append only `QueryUnavailable`; preserve the strongest valid observation and remain unresolved |
| late original POST acknowledgement and outcome Query `Committed` both arrive | require the same Scope, key, digest, Command, Admission, Receipt, nested command correlation, and result; append both channel observations but create one settlement and one author-facing effect |
| exact replay or settlement Query returns another editor `Committed` result | append `OtherEditorCommittedObservation`, enter `OtherEditorReceiptSettled`, retain its existing Activity/Snapshot convergence contract, and never invoke again |
| settlement Query returns `RequiresReconfirmation` | append that exact observation, enter the terminal no-Receipt settlement, and never invoke the old command |
| another command's exact replay or supplied Query remains `outcome_unknown` | retain `TransportOrAdmissionUnknown` or `KnownSettlementQuery` as applicable; block blind invocation and dependent submissions |
| exact replay or Query unexpectedly returns `Accepted` for a Release-1 editor command | enter `ProtocolIncompatibleAccepted`; retain all evidence/payload and fail closed without assuming or polling an unspecified terminal |
| authoritative Server recovery finds validated no Receipt for an already admitted command | the Server applies #68's same-Admission rule; the browser neither reconstructs Server records nor supplies an Admission lifetime, and observes only the eventual #58 response |

The explicit-command original-submission/recovery boundary is:

| Boundary | Permitted action | Logical identity |
| --- | --- | --- |
| before the initial send | send the already-confirmed frozen command once after capsule durability | original explicit submission |
| `ApplyAuthorEdit` delivery unknown with exact capsule | call `getApplyAuthorEditOutcome` with the original key before any command replay | read-only observation of the original identity; not a command or Admission |
| another editor command delivery unknown with exact capsule | exact transport replay through the same route | same original key/body/digest/decision; not a second command or Admission |
| positive proof that the attempt created no Admission | at most one fresh-challenge physical attempt when every frozen fact remains equal | same original key/body/digest/decision; completion of the original submission |
| Admission exists and no Receipt is yet proven | no automatic Core invocation for an explicit command; settle or observe `RequiresReconfirmation` | original Admission closes without Receipt |
| author visibly reconfirms after `RequiresReconfirmation` | form and submit a new command | new key, nonce, Command, and Admission |

The Server-side automatic branch requires equality of Project Scope, protected Client
Session binding/generation, client/security contracts, Editor Session,
action class, request contract, final digest/profile and covered
fields, targets/Heads/Revisions, idempotency and nonce records, complete
`ApplyAuthorEdit` intent/selections/retry source/ownership/reservations,
editor contract, undo group, and complete persisted Admission `command_payload`.
Equality of a subset is failure.

A visible reconfirmation creates a new idempotency key, anti-forgery challenge,
Command, Admission, and eventual Receipt. Once an Admission exists,
Acceptance, rejection, withdrawal, Author Undo, and
other explicit commands are never automatically invoked by no-Receipt
recovery; they settle `RequiresReconfirmation`. Before Admission, exact
transport replay, or one fresh-challenge attempt after positive no-Admission
proof, may only complete the same already-confirmed logical submission. It
retains the same frozen body, digest, key, action and decision and cannot
become a second explicit command or Admission.

## 7. Branch-shaped result visibility, Activity convergence, Snapshot, and resync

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

1. preserves every retained journal payload and current reconciliation record;
2. requests an authorized bounded canonical Snapshot with its Project Activity
   position and replay generation;
3. discards browser checkpoints whose complete Head/digest/contract key does
   not match;
4. replays only an available exact-transport capsule or follows a
   `KnownSettlementQuery` actually supplied by an `outcome_unknown` Problem;
5. rebuilds each visible chapter from the Snapshot plus still-valid local
   intent records/groups; and
6. resumes strictly after the Snapshot position.

A Snapshot is a durable Server reading boundary, not a browser materialization
or authority copy. Resync never silently skips a gap, translates a cursor by
guessing, discards an unsettled payload, or turns local order into Project
order.

Convergence is positive and branches by settlement kind:

| Settlement | Required convergence proof |
| --- | --- |
| `AppliedReceiptSettled` | the exact `ApplyAuthorEditAppliedObservation`, `DomainReceiptRef`, and applied-only canonical `project_activity_position`; processed Project Activity or a Snapshot must prove projection at or beyond that same position; the resulting authoritative Head and Commit are reflected before `AppliedReceiptConverged` |
| `ZeroAuthorityReceiptSettled` | the exact `ApplyAuthorEditZeroAuthorityObservation`, `DomainReceiptRef`, and `ProposalRevised | NoEffect | Conflicted | Refused` effect are visible as `ZeroAuthorityReceiptVisible`; no Project Activity position, checkpoint advance, authoritative projection advance, or active-base roll-forward exists or is fabricated |
| `OtherEditorReceiptSettled` | the exact `OtherEditorCommittedObservation`, `ReceiptRef`, and canonical `project_activity_position`; processed Project Activity or a Snapshot proves projection at or beyond it, preserving the pre-correction convergence rule |
| `PreAdmissionRefused` | the exact `PreAdmissionProblemObservation`, typed refusal surface, and complete preserved local payload are visible; no Activity position or resulting Head is required or fabricated |
| `RequiresReconfirmation` | the exact `RequiresReconfirmationObservation`, reason, and applicable retained local payload plus reconfirmation controls are visible; no Receipt, Core effect, Activity position, or resulting Head is required or fabricated |

Applied manuscript convergence additionally requires no unresolved earlier
Activity gap. Zero-authority result visibility neither clears nor creates an
unrelated Activity gap. A no-Receipt refusal/reconfirmation surface may
converge while an unrelated manuscript projection remains in resync, but it
cannot label that manuscript surface `saved`. `AuthorAttention`
is evaluated separately: a visible zero-authority conflict or refusal, or a
converged reconfirmation, normally remains `Required`.

## 8. Core result and control projection

### 8.1 `ApplyAuthorEdit` result matrix

The client projects the exact Receipt result; it never infers a Proposal
Acceptance from an authoritative result or from the absence of a candidate.

| Core result | Author-facing surface after settlement | Controls and journal consequence |
| --- | --- | --- |
| `AuthoritativeApplied` | resulting authoritative Head and Commit become `saved` only after `AppliedReceiptConverged` and complete active-base installation | no recovery controls; retain journal payload until GC successor proof |
| `ProposalRevised` | `ZeroAuthorityReceiptVisible` shows the exact new Proposal Revision and Forward Author Action identities; authoritative prose stays unchanged | no Authoritative Commit, Project Activity, checkpoint, authoritative projection, or active-base advance; retain payload until the exact result is visible and successor proof holds |
| `NoEffect` | `ZeroAuthorityReceiptVisible`; the already-installed durable base and exact current surface may remain `saved` only when they independently prove the no-op | no Activity, checkpoint, projection, or base advance; retain until the unchanged durable Revision is an exact digest-equal successor |
| `Conflicted` | `stale_authoritative_head`: the tab catches up on the current Chapter with no sentence (section 2.2.1). Another reason: `ZeroAuthorityReceiptVisible`; the complete text is in local recovery, and the tab goes on at the current Chapter in a new Editor Session (ADR 0158) | no Activity, checkpoint, projection, or base advance; retain payload and revalidate Heads before dependent submission |
| `Refused` | `ZeroAuthorityReceiptVisible`; the complete text is in local recovery, and the tab goes on at the current Chapter in a new Editor Session (ADR 0158) | no Activity, checkpoint, projection, or base advance; retain payload until an explicit safe successor exists |

This response-v2 table does not redefine Proposal, Draft, or recovery command
results. `ProposalConflict` and `ProposalRecoveryConflict` remain conditions on
a preserved Proposal surface. Neither is a Draft Artifact. A healthy local
journal retaining complete conflicted text is never converted into a Host
Artifact.

### 8.2 Editor decision matrix

| Command/result | Controls after convergence |
| --- | --- |
| exact retry of any settled command | same Receipt, Heads, Proposal, lifecycle events, and Author Action identities; never duplicate a surface or control |

Copy is read-only and creates no Receipt. A clipboard copy is not a durable
successor for journal GC.

### 8.3 Proposal, condition, and Draft control consumer matrix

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

All state-changing controls create one durable
`ExplicitEditorCommandRecord`/group. Copy remains read-only.

The result consumer is likewise closed:

| Settled explicit command/result | Exact projected surface and stale-control removal |
| --- | --- |
| `AcceptProposal.Applied` | project the exact Commit, applied Operation resolutions, Heads, and remaining Proposal axes; remove controls for applied Operations and derive any remaining controls only from the returned current state |
| `AcceptProposal.Invalid` | project current Proposal with validation `invalid`; remove accept until a new current Revision validates |
| `AcceptProposal.Conflicted` | project its exact `ProposalConflict`; expose accept/reject/copy as the `ProposalConflict` row above |
| `AcceptProposal.Refused` | project the exact returned current target; expose only controls permitted by that current state and never imply Acceptance. After a Core refusal, the status line of the open Proposal shows the refusal text until the next decision or a new Proposal Revision. For `missing_target`, the text tells that the target paragraph is not in the Chapter and that Reject closes the Proposal. For `chapter_too_large`, the text tells that the Chapter is too long and that the candidate stays, and it shows before an earlier recovery state of the Proposal. getProposal does not return the Core refusal, so the text stays through a reload only from the Local Edit Journal of the same browser profile and journal partition. |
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
storage. When the list read fails or the list is `truncated`, the client does
not know all Proposal heads, and the Proposal decision controls stay
unavailable.

Text input does not wait for the list read. Only the Proposal decision
controls wait for a complete list. Only a Proposal that the Local Edit Journal
records can hold a local Acceptance. Thus a Proposal that a later list read
adds does not stop text input.

### 8.4 Undo and reversal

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

## 9. Local recovery

No route, request field, upload, or Host Artifact preserves recovered
author-edit bytes. The settlement of a terminal `RequiresReconfirmation`
creates no Artifact, no Core edit invocation, and no Author Action.

The unsent author text stays in the browser: a Local Edit Journal record or
group, in-memory text, copyable text, clipboard content, a checkpoint, or a
pending projection. None of these is an Artifact. The local recovery panel shows
the text, and the author can copy it.

The ingress matrix is closed:

| Recovery source | Release-1 result |
| --- | --- |
| admitted `ApplyAuthorEdit` body reaches terminal `RequiresReconfirmation` | the browser keeps its complete local copy beside the reconfirmation controls; no Host Artifact |
| frozen/unsubmitted journal group, pre-admission refusal, or delivery/Admission uncertainty | local journal/capsule only; no Host Artifact ingress |
| journal schema/persistence recovery or explicit local preservation | local-only; no command carries those bytes |
| DOM, clipboard, or surviving in-memory text | copyable local material only; no Artifact |

A complete local journal group may still enter the ordinary
author-confirmed/current-binding `ApplyAuthorEdit` flow. That is a normal edit
attempt with a new Admission.

## 10. Reload and crash recovery matrix

| Last durable boundary | Reload/recovery result |
| --- | --- |
| before intent-record transaction commit | no durable record; any surviving in-memory text is copyable local payload, not saved or a Draft |
| intent record committed, before group freeze/Admission | rebuild complete intent; the open partition may freeze a new group after all bindings revalidate |
| group frozen, before capsule transaction commit | no send was permitted; obtain a challenge when the command is not `ApplyAuthorEdit`, commit the capsule, and append the initial attempt |
| capsule committed, no attempt appended or send started | local atomic order positively proves no delivery/Admission; if the challenge remains valid append/send the initial attempt, otherwise collect the unused capsule and obtain a fresh challenge for the same frozen group |
| send may have occurred, crash before response observation commits, `ApplyAuthorEdit`, capsule available, Client Session binding still exact | reopen the exact capsule; enter `OutcomeQueryUnresolved { NoOutcomeObserved }` if not already there; call `getApplyAuthorEditOutcome` first with the stored key; do not replay the command before its answer |
| send may have occurred, crash before response observation commits, another editor command, exact capsule and Client Session still valid | reopen the exact capsule and append only `ExactTransportReplay` through the original command route |
| `ApplyAuthorEdit` delivery unknown and Client Session binding is invalid/expired or capsule/request equality is unverifiable | remain `OutcomeQueryUnresolved { NoOutcomeObserved }`; block replay, fresh challenge, and dependent submission |
| another editor-command delivery unknown and Client Session binding is invalid/expired or capsule/request equality is unverifiable | remain `TransportOrAdmissionUnknown`; no exact replay, fresh challenge, changed request, or blind repeat |
| exact replay positively proves no Admission | enter `ProvenNoAdmission`; either converge the pre-admission refusal or, only when its exact retry semantics permit, commit a fresh-challenge capsule and append a new physical attempt |
| unexpected `Accepted` observation recorded for a Release-1 editor command | enter `ProtocolIncompatibleAccepted`; retain its exact operation/query evidence and payload, pause the queue, and require protocol resync/compatible deployment without inferring Admission or query convergence |
| `outcome_unknown` Problem recorded | `KnownSettlementQuery` from the exact Problem; no Receipt-presence claim and no blind invocation |
| validated no-Receipt after Admission | follow only section 6.2's direct-edit equality or `RequiresReconfirmation` branch |
| applied Core result committed before HTTP or Activity observation | exact Receipt, applied effect, Activity relation, and Heads survive; replay them and converge without another invocation |
| zero-authority Core result committed before HTTP observation | exact Receipt and zero-authority effect survive with no Activity relation; replay them into `ZeroAuthorityReceiptVisible` without another invocation or any checkpoint/projection/base advance |
| Activity-backed Receipt observed before matching Activity | retain payload and replay/query from the required Activity position |
| Activity observed before its Activity-backed HTTP result | retain/deduplicate Event; for missing `ApplyAuthorEdit` acknowledgement use the protected outcome Query; otherwise use an actually supplied `outcome_unknown` query, wait for HTTP, or use the available exact replay capsule; Event arrival alone does not settle the local group |
| pre-admission refusal or `RequiresReconfirmation` observed | converge through the applicable no-Receipt branch without requiring Activity/Heads; retain author attention and payload |
| applied convergence or zero-authority result visibility proven before payload collection | group becomes GC-eligible only if section 11's exact successor proof also holds |
| payload collected before reload | reconstruct from the recorded durable successor and retained collection fence; never from missing bytes |
| reload while another Editor Session of the Project is open | the editor accepts input as soon as it shows the Chapter; no other Editor Session makes it read-only (ADR 0107) |
| reload of a stored Editor Session with an earlier base and unsent Author Edit text | a new Editor Session shows the current Chapter with the text of the tab on it (section 2.2.1) |
| reload after Set Current Chapter of a catch-up and before the copy | the load uses the base of the Journal and catches up on the current Revision (section 2.2.1) |
| load of a new tab with no stored Editor Session, and partitions of closed tabs with open work | the load takes over the partition of this client (seen mark, the revisions of this client, its base on the Current Chapter of the Project read of the load) with the newest record, as a reload of that tab: it opens its Session. A take-over sends no Set Current Chapter. The text of each other partition with Author Edit work, also of a partition on another Chapter, goes to local recovery one time, and the client sends none of it (ADR 0122) |
| the take-over does not end ready at a step from the lock to `sessionStorage`, or the page stops it | a new tab is never worse than with no take-over: the lock ends, and the same load reads the Project again and opens it as a load with no take-over does, because the Server makes the new Session on its Current Chapter, which another tab can have changed. After an end of a step of the taken Session that the next load repeats (the answer 404 `resource_unavailable`, a check of an answer or of the Journal), the text goes to local recovery with the mark `scanned`, except for a partition that the client cannot read; after a catch-up copy (`endSessionCopy`), no rows are written, because the copy partition stays a candidate. Each other end is transient (another HTTP answer, no HTTP answer, a `DOMException`, an unknown error, a stop, a failed read of the Current Chapter, a Session that tells another Chapter): it writes nothing, that tab shows none of the text, and the next new tab takes the partition over again. A load asks for one creation Challenge, and a second one only when a catch-up of the taken Session used the first |
| another page has the chosen Session, or its request for the lock is first, or the partition has a mark or no open work when the load has the lock | the load takes nothing of that partition and opens a new Session |
| load of a new tab while another open tab has the Editor Session of a partition | the load reads and writes nothing of that partition |
| reload of a tab while the scan of a new tab holds the lock of its Session | the reload waits for the end of the scan; then, as in the next row |
| reload of a tab after a scan of a new tab, as for a tab that the browser discarded | with the lock and before each decision of the open, the load removes the mark and the rows of the scan; the open then does what it does with no scan, also a catch-up |
| two pages of one stored Session (after "Duplicate tab") reload while a scan holds its lock | one page waits and opens the Session; the other opens a new Session at once |
| a copy to a new Session stops before the mark `left` | the stored Session has no mark, so the reload copies again; the stopped copy keeps the mark `copying` |
| a copy to a new Session stops after the mark `left` and before `sessionStorage` has the new Session | the reload goes on in the new Session when it has no mark, the mark `scanned`, or its own mark `left` (the reload follows it), and its lock is free; it removes the mark and the rows of that scan first. A new Session with another mark, or whose lock is not free, gives a load with no stored Session |

The scan of a load with no stored Editor Session reads the partitions, their
marks, and the version 5 Sessions one time each. It takes the lock of each
candidate Session in the mode `shared` with `ifAvailable`, reads the marks
again, and examines each partition that has no mark. It marks `scanned` each
examined partition whose rows it can read, except each partition of this client
(with the seen mark and the revisions of this client) with open work. It
chooses the one with the newest record, then the highest partition id, and
marks the others. A load with a stored Session or a version 5 Session takes
over nothing, and those partitions stay with no mark. The take-over ends the
`shared` locks, takes the lock as a stored Session does, and reads the marks
and the open work again.
Two scans can examine one partition at the same time; the write transaction
reads the mark first, so only one writes the rows. A load of a stored Session
never waits behind the request of another page for that lock: it waits only for
scans. With that lock, and before each decision of the open, the load removes
the mark `scanned` of the partition of this client for its Session and the rows
of that scan, and keeps the rows of the version 5 upgrade and of the partitions
of other revisions. The lock
of a new Session comes before its partition row. The retained row of a partition
that an earlier client copied to a new Session shows text that the manuscript
already has. A retained partition keeps no text of a Chapter other than its base
Chapter. Without Web Locks, the client retains nothing.

Server or PostgreSQL process interruption uses this same section 10 matrix. It
does not create a different first browser action.

## 11. Deterministic journal garbage collection

### 11.1 Eligibility

Secret capsule collection is separate from journal-payload collection. An
`Available` capsule is retained while exact replay may still be required and
is collected only under section 3.5's closed positive reasons. Its attempt
identity, frozen request digest, and collection reason remain; its nonce and
exact header bytes do not.

Journal intent payload bytes, group payload coverage, and patch/checkpoint
dependencies are eligible for collection only when all of these are proven:

1. the group has terminal `AppliedReceiptSettled`,
   `ZeroAuthorityReceiptSettled`, `OtherEditorReceiptSettled`,
   `RequiresReconfirmation`, `PreAdmissionRefused`, or
   `OutcomeQueryRejectedNoAdmission` evidence as applicable and
   `GroupReconciliation.TerminalResolved` names the exact matching protocol
   or query observation; `OutcomeQueryUnresolved`, `TransportOrAdmissionUnknown`, `KnownSettlementQuery`,
   `ProtocolIncompatibleAccepted`, `ProvenNoAdmission`, and `Unsettled` are
   ineligible;
2. the author-facing surface has resolved through the applicable branch:
   applied results include their required Activity/Snapshot position;
   zero-authority results include `ZeroAuthorityReceiptVisible` and no Activity,
   checkpoint, projection, or base advance; other editor results follow their
   owner; and pre-admission refusal, outcome Query rejection, and
   `RequiresReconfirmation` include their exact no-Receipt surface and impose
   no fabricated Activity/Head requirement;
3. the complete payload has an exact durable successor that is independently
   readable and digest-verified, or another retained complete journal
   materialization still covers it; and
4. no unsettled group, intent record, checkpoint, retry, undo candidate,
   reconciliation record, or visible recovery surface depends on the bytes;
   and
5. the collector revalidates the exact owning partition disposition. `Open`
   must still match the exact Editor Session binding, and `Closed` must retain
   one exact closed reason plus the corresponding closed Client/Editor/Project
   binding evidence. A closed partition is never required to open again.

Exact durable successors include the resulting Authoritative or Proposal
Revision, or another
typed retained Core payload that contains the complete intent. A
zero-authority Receipt alone is not a successor. `NoEffect` may use the exact
digest-equal current durable Revision. A conflict, refusal, or
`RequiresReconfirmation` with only one local complete copy is never eligible.
Local-only journal or in-memory payload is never a durable successor
(section 9).
Clipboard copy, DOM text, cached response, Event payload, and an author-visible
label are not durable successors.

### 11.2 Collection transaction and retained fence

Collection is a batched IndexedDB transaction. It:

1. revalidates terminal settlement, reconciliation, convergence, successor
   digest, exact partition disposition, and
   dependency closure;
2. marks the exact groups, intent records, and patch/checkpoint ranges
   `Eligible`;
3. writes one immutable local `collection_fence` containing group/record/range
   identities, payload digests, successor references, exact protocol
   observation identities and fields, the branch-shaped convergence evidence,
   and reason;
4. deletes only the covered payload bytes and now-unreferenced checkpoint or
   patch material; and
5. marks those ranges `Collected`.

The compact group and intent identities, command digest/idempotency binding,
attempt log, typed Receipt or refusal/reconfirmation observations,
reconciliation states, successor references, projection convergence, and
collection fence remain inspectable under their owning retention contracts.
Browser evidence retains an Admission identity only when the exact received
variant supplied it through `ApplyAuthorEditAppliedObservation`,
`ApplyAuthorEditZeroAuthorityObservation`, `RequiresReconfirmationObservation`,
`OutcomeUnknownProblemObservation`, or the outcome Query `AdmissionCommitted`
observation. GC never
silently erases evidence needed to reject an exact duplicate, explain a
result, or reconstruct why payload collection was safe.

A crash before the collection transaction commits leaves all payloads
retained. A crash after commit exposes the complete fence and no partial
dependency deletion. Collection cadence and storage/latency envelopes remain
owned by the measurement and retention contracts.

## 12. Deterministic verification obligations

Browser integration and the deterministic oracle cover:

- supported Chinese and English IME, native paste/cut/drop, deletion,
  selection replacement, structural edits, and author-visible local undo;
- atomic Project-local sequence, partition, intent-record, group, and
  checkpoint durability before submission and complete reconstruction after
  every local fault cut;
- non-overlapping complete group coverage; group-level idempotency/body/digest;
  protected short-lived exact-retry capsule handling; outcome Query key-in-path
  proof; exactly one record per explicit-command group;
  and no per-intent request identity;
- 240 distinct ordered typing intents coalescing under equal shared bindings;
  coalescible ordinary typing/deletion/selection `ReplaceSelection`; every
  composition/paste/cut/drop/`SplitBlock`/`JoinBlocks`/`MoveBlock`/
  `RetypeBlock`/explicit-command group flush boundary for input that does not
  wait; one run for input that waits; and no post-Admission merge;
- exact Protected Web Client, Client Session, Editor Session,
  Project Scope, request, digest, Head, nonce/idempotency,
  capsule, and challenge-expiry substitutions;
- pre-admission refusal, unexpected `Accepted`, `Committed`,
  `RequiresReconfirmation`, post-admission `outcome_unknown`, validated
  no-Receipt recovery, and exact retry;
- the closed `PreAdmissionProblemObservation`,
  `UnresolvedTransportProblemObservation`, `AcceptedObservation`,
  `ApplyAuthorEditAppliedObservation`,
  `ApplyAuthorEditZeroAuthorityObservation`,
  `OtherEditorCommittedObservation`,
  `RequiresReconfirmationObservation`, and
  `OutcomeUnknownProblemObservation` field matrix, including no invented
  Admission identity/query/lifetime and no Receipt on Accepted,
  reconfirmation, or outcome-unknown;
- the closed `ApplyAuthorEditOutcomeQueryAttempt`,
  `ApplyAuthorEditOutcomeQueryObservation`, `OutcomeQueryUnresolved`,
  `OutcomeQueryRejectedNoAdmission`, and `OutcomeQueryRejectedVisible` shapes;
  complete group/capsule/request/envelope/response-byte identity; all three
  public outcomes; `QueryUnavailable` strongest-state preservation; same-expiry
  and same-Admission progress; terminal immutability; and cross-channel exact
  deduplication;
- the Release-1 editor acknowledgement-route matrix: `ApplyAuthorEdit`
  and explicit editor decisions settle in their
  owning short transaction, while unexpected `Accepted` enters
  `ProtocolIncompatibleAccepted` without assumed query convergence;
- applied HTTP-before-Activity, Activity-before-applied-HTTP, zero-authority
  Receipt-only settlement, acknowledgement loss, duplicates, older-cursor
  overlap, gaps, replay-floor misses, Snapshot/resync, and branch-shaped result
  visibility or projection convergence;
- crash cuts before/after journal commit, capsule commit, physical send,
  response-observation durability, capsule collection, first Core invocation,
  Core commit, Activity, convergence, GC eligibility, and collection;
- initial, outcome-Query, exact-replay, and proven-no-Admission fresh-challenge
  physical attempts; the at-most-one fresh-challenge bound; invalid/expired
  Client Session fail-closed behavior; the `ApplyAuthorEdit` GET-first path from
  delivery unknown to committed, rejected, or inspectable unknown, including
  after reload, crash, or process restart; and no second command invocation;
- chapter switching with pending records/groups and one queue for each open
  partition;
- two Editor Sessions of one Project that both write: Author Edits that name
  the current Revision apply in their order, an Author Edit that names an
  earlier Revision gets `stale_authoritative_head`, and a command of one
  Editor Session moves only the base of that Editor Session;
- closed `DomainReceiptRef`; canonical Project Activity allocation only when
  the owning tagged result permits it—`ApplyAuthorEdit` permits it only for
  `AuthoritativeApplied`—and preservation without automatic Draft
  fabrication;
- every `ApplyAuthorEdit`, explicit decision, exact retry, undo,
  reversal, and stale-control row in section 8;
- positive classification of Admission/refusal/reconciliation evidence,
  Receipts, Proposal conditions, local payload, projections, and authority;
- the Release-1 local recovery ingress matrix: no source creates a Host
  Artifact, and journal and in-memory sources remain local-only; and
- applied Activity-backed convergence, zero-authority Receipt-only result
  visibility, and no-Receipt refusal/reconfirmation convergence, including
  proof that `ApplyAuthorEdit` `ProposalRevised`, `NoEffect`,
  `Conflicted`, and `Refused` have no
  fabricated Activity/checkpoint/projection/base advance;
- GC refusal for unknown, unsettled, unconverged, dependency-bearing, or
  only-complete-copy payloads, plus atomic batched collection and retained
  evidence fences; and
  `OutcomeQueryUnresolved/TransportOrAdmissionUnknown/KnownSettlementQuery/
  ProvenNoAdmission -> TerminalResolved -> eligible` reconciliation across both
  open and closed partitions, while unresolved states and
  `ProtocolIncompatibleAccepted` remain fail-closed and ineligible.

Passing evidence uses the virtual clock, explicit interleaving schedule,
contract fault points, Multi-Scope adversarial world, and replayable
Verification Evidence Bundle owned by the deterministic verification
contract. Empirical latency, throughput, and storage observations remain
advisory until their numerical values are accepted by the appropriate owner.

## 13. Normative invariants

1. Each open Editor Session of an exact Project can obtain an Admission for
   each writer command. No Editor Session is read-only because another Editor
   Session exists (ADR 0107).
2. Every completed direct-edit intent and explicit editor command has one
   immutable partition-bound record before submission and remains exactly
   reconstructable until safe collection.
3. Local order, Project Activity order, Author Action order, and Heads are
   distinct typed orders and never substitute for one another.
4. One frozen submission group owns ordered non-overlapping complete record
   coverage plus one action class, request contract, idempotency key, final
   body/digest, transport-attempt, settlement, and reconciliation lifecycle.
   The nonce exists durably only inside its short-lived protected exact-retry
   capsule and is never browser authority or general journal evidence.
5. The Web Client never generates or supplies an
   `AuthorCommandAdmissionId`; the Server issues and attaches it only after
   the final request and digest are fixed.
6. Coalescing is pre-Admission, bounded, shared-binding-equality-only, and
   direct-edit-only. It preserves distinct ordered Author Edit Units and never
   crosses composition, paste, cut, drop, `SplitBlock`, `JoinBlocks`,
   `MoveBlock`, `RetypeBlock`, partition, or explicit-command group flush
   boundaries; ordinary typing/deletion/selection `ReplaceSelection` remains
   coalescible when every shared binding is equal.
7. HTTP `Accepted` is nonterminal. Only `Committed` with a typed Receipt or
   `RequiresReconfirmation` closes an Admission, and `Accepted` itself proves
   no browser-visible Admission identity. Release-1 editor commands settle in
   an owning short transaction, so their unexpected `Accepted` response fails
   closed as `ProtocolIncompatibleAccepted`.
8. Post-admission uncertainty claims neither Receipt presence nor absence,
   forbids blind retry, and uses the named protected `getApplyAuthorEditOutcome`
   route only for the original `ApplyAuthorEdit` key. Any other
   settlement query exists only when the exact received `outcome_unknown`
   Problem supplied it. An unexpected editor
   `Accepted` query is retained as incompatibility evidence, not followed as a
   defined editor terminal path.
9. Automatic recovery invocation requires validated no-Receipt evidence, the
   same unexpired direct edit, and equality of every Admission, Core, and
   journal binding.
10. Pending projection, Snapshot, journal, cache, DOM, and network state never
   become authority or a settlement oracle.
11. `ApplyAuthorEdit` convergence is tagged by result. Only
    `AuthoritativeApplied` retains a canonical `project_activity_position` and
    uses processed Activity or a Snapshot at or beyond it.
    `ProposalRevised`, `NoEffect`, `Conflicted`, and `Refused` use
    `ZeroAuthorityReceiptVisible` with no Activity, checkpoint, authoritative
    projection, or active-base advance. Pre-admission refusal and
    `RequiresReconfirmation` converge through their exact no-Receipt surfaces
    without fabricated Activity or resulting Heads.
12. Every Core result, explicit decision, undo, and reversal projects
    only its exact permitted controls, and no result fabricates Proposal
    Acceptance.
13. A command of an Editor Session moves only the base Snapshot of that
    Editor Session. A Delete Chapter that leaves a Current Chapter moves the
    base of each Editor Session on the removed Chapter to that Chapter, and
    no other base. Each other deletion moves no base.
14. Browser-only journal and in-memory bytes have no Release-1 Host
    ingress.
15. Journal payload collection requires terminal settlement, the applicable
    applied convergence or zero-authority result-visible proof, an exact durable
    complete successor, and no remaining dependency; a zero-authority Receipt
    alone is not a successor, and unknown, unsettled, or only-complete-copy
    payloads remain retained.
16. `ApplyAuthorEdit` delivery uncertainty permits only the protected outcome
    Query before any command replay, including after reload, crash, or process
    restart. Other editor commands retain exact
    transport replay through their original command route. A missing capsule or
    invalid/expired Client Session remains in the applicable inspectable unknown
    state; it never creates a second Admission or blindly re-invokes an admitted
    explicit command.
17. Journal GC requires `TerminalResolved` with its exact
    pre-admission, Committed, outcome Query rejected, or reconfirmation
    observation. A closed partition may collect after exact successor and
    disposition proof without pretending that it is open.

### Local terminal recovery and manual re-entry

A terminal `RequiresReconfirmation` group needs author attention. Stop automatic
submission. Keep its exact settlement, original identity, complete records, and
payload chains. A pending or unknown outcome cannot use this action.

The author can select **Keep local recovery content and continue with the current
server manuscript**. This action removes the unapplied source from the active
editor projection. It does not mark that source saved, replay it, rebase it, or
create a Host Artifact. Show the full source text, its manuscript or candidate
origin, and the closed reason before and after the action. Keep Copy available.
Reopen the current server Project and Editor Session, and remount the editor.
Manual re-entry then uses the normal fresh-intent and command path.

IndexedDB `metadata` stores one independent record per source group at
`local_retained_recovery:<journal_partition_id>:<journal_submission_group_id>`.
Format version 1 binds the original group, records, complete chains, text, and
blocks to `retained_for_manual_reentry`. Missing records mean no author action;
unsupported or inconsistent records cannot unlock the source. Commit the record
with strict durability and an unchanged partition, base, group, and intent set.
Preserve the original records. This format adds no database store or version
upgrade. Readers must retain unknown-version records without treating them as
permission to continue.

A retained source is excluded from the active pending projection and new chain
selection. It remains available across reload and later Editor Sessions through
a bounded, paged local recovery list. It is not a collection fence or Receipt and
must not authorize payload GC. A later edit cannot reuse its chain, old command,
key, or Admission. The old source remains available when the new edit settles.

#### Stage 3 delivery scope, 2026-10-02

The author approved local terminal recovery and explicit manual re-entry in
Issue [266](https://github.com/FrankQDWang/StoryOS/issues/266). This delivery note
does not change the seven-state
prototype. The delivered refusal and conflict states and the separate local
recovery flow retain their own evidence under Issue
[391](https://github.com/FrankQDWang/StoryOS/issues/391).
