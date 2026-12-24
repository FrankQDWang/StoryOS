# Author Command Admission

- Status: current
- Canonical issue: [Specify Author Command Admission](https://github.com/FrankQDWang/StoryOS/issues/68)
- Canonical glossary: [GLOSSARY.md](../../GLOSSARY.md)
- Trust boundary: [StoryOS Service, Client, and External Trust Boundaries Threat Model](storyos-service-client-external-trust-boundaries-threat-model.md)
- Public protocol: [Versioned Command, Query, Artifact, and Event Protocol](versioned-command-query-artifact-event-protocol.md)
- Core state machine: [Manuscript Revision and Proposal State Machine](manuscript-revision-proposal-state-machine.md)
- Web editor continuity: [Web Editor Session, Synchronization, and Recovery Semantics](web-editor-session-synchronization-and-recovery-semantics.md)
- Evidence classification owner: [Define the Authoritative-State and Artifact Domain Vocabulary](https://github.com/FrankQDWang/StoryOS/issues/44)
- Decision: [ADR 0013](../adr/0013-trust-the-storyos-web-client-for-author-command-admission.md)

## 1. Purpose and owner

This specification is the sole owner of StoryOS author-command admission. It
defines the durable identity, exact bindings, action class, replay fence,
lifetime, lifecycle evidence, and terminal settlement required before StoryOS
Core may evaluate one author-owned command.

The Manuscript state machine owns command meaning and atomic domain outcomes.
The Web Editor Session contract owns browser-local continuity. The public
protocol owns wire representation. Those contracts consume the admission
defined here.

The domain-vocabulary owner classifies admission issuance, refusal,
reconciliation, and settlement evidence as Operational Records rather than
Artifacts or creative Authoritative State. This specification defines their
admission-specific shape without reopening that cross-domain classification.

## 2. Release 1 trust boundary

Release 1 includes the deployed StoryOS Web Client in the trusted computing
boundary. StoryOS protects that client with controlled deployment, exact
application assets, restrictive browser security policy, authenticated Client
Session Bindings, allowed Host and first-party Origin checks, and
anti-forgery validation.

The StoryOS Server creates an `AuthorCommandAdmissionId` only after it has
derived the authenticated User, validated the exact Project Scope and target,
and bound the request to one canonical command digest. The resulting claim is:

> The trusted StoryOS Web Client submitted this exact digest-covered command,
> for this authenticated User and Project Scope, through this explicit author
> action class, and the StoryOS Server admitted that one command for Core
> evaluation.

This claim does not attest one physical human gesture, browser-event
cardinality, user presence, user verification, or a trusted display of command
semantics. A stronger claim requires a separately trusted confirmation surface
that StoryOS has not selected or simulated for Release 1.

## 3. Exact admission bindings

`AuthorCommandAdmissionId` is the only Release 1 author-command admission
identity. It identifies one immutable issuance record and cannot be supplied by
the Web Client, reused for another command, or replaced by an asserted
physical-human intent identity, an Approval, a Capability Grant, a session
role, or browser-input evidence.

One `AuthorCommandAdmission` binds all of these fields:

- `author_command_admission_id: AuthorCommandAdmissionId`;
- the Server-assigned `command_id`;
- the Server-derived `requester_user_id` and exact
  `ProjectScope { owner_user_id, project_id }`, whose User identities must be
  equal;
- `scope_kind: existing_project | prospective_create_project`;
- the exact opaque Client Session Binding record identity and
  `session_generation`;
- the accepted `client_contract_revision` and `security_policy_revision`;
- `editor_session_id` when the command is editor-bound, otherwise an explicit
  not-applicable value;
- one closed `author_action_class`;
- `api_major`, method, `route_template`, `command_schema`, and exact
  `command_kind`;
- the canonical `command_digest` and `digest_profile`;
- every target identity and expected Head or Revision covered by that digest;
- the pre-domain idempotency-record reference and `idempotency_key`;
- the consumed one-use anti-forgery nonce-record reference, never the nonce
  value; and
- Server-clock `issued_at` and `expires_at`, with
  `issued_at < expires_at`.

The admission transaction atomically claims that exact idempotency record,
consumes its bound nonce, assigns the Command and Admission identities, and
appends the issuance record. A crash before this transaction commits leaves no
admission, nonce consumption, Command, Core effect, or acknowledgement. All
issuance fields are immutable after commit.

The shared challenge-consumption seam runs only inside this caller-owned
PostgreSQL transaction. It never commits before the Admission and protected
command writes. A failed validation, handler error, or rollback therefore
leaves the challenge unconsumed and the pre-domain idempotency record pending.
Later command tickets add their own writes to this transaction; the challenge
ticket supplies only the compare-and-consume seam and does not create an
Admission, Command, Receipt, or authoritative effect.

Expiry limits when a pending admission may begin its first Core invocation; it
may begin only while Server time satisfies
`issued_at <= now < expires_at`. Expiry never erases the admission, frees its
key or nonce, invalidates a committed Receipt, or changes terminal settlement.
An exact retry after expiry continues to resolve retained idempotency and
settlement evidence without executing another Author Action.

`CreateProject` is the only command admitted before its Project row exists.
The Server allocates a prospective `ProjectId` under the authenticated User's
idempotency record and challenge, then binds the admission to that exact
prospective `ProjectScope`. Core either creates that same scoped Project or
settles without creation. The client never chooses an owner or reuses the
prospective Scope for another command.

The closed Release 1 action classes are:

| Action class | Author-facing source | Examples |
| --- | --- | --- |
| `direct_editor_action` | immediate direct manipulation in the manuscript editor | typing, paste, delete, deterministic structural edit |
| `explicit_editor_command` | an explicit editor control over fully displayed current state | Proposal accept/reject/withdraw, Author Undo |
| `explicit_project_command` | an explicit project control over fully displayed current scope | export, project settings, Project Deletion, an Author Undo in a Project with no Chapter ([ADR 0155](../adr/0155-undo-a-command-of-the-tree-in-a-project-with-no-chapter.md)) |
| `agent_run_start` | an explicit author control that starts an AgentRun over fully displayed current scope | `createAgentRun` |
| `agent_run_control` | an explicit author control over one fully displayed current AgentRun | `pauseAgentRun`, `cancelAgentRun`, `steerAgentRun` |

The two AgentRun classes admit author commands that start or control a Run.
They do not admit the work of the Run. Agent, Tool, MCP, extension, Worker,
Provider, replay, and recovery producers use their own typed causes. They do
not receive an `AuthorCommandAdmissionId`.

Project Deletion has the class `explicit_project_command`, but it creates no
`AuthorCommandAdmission` and no Receipt.
[Section 7.1.1 of the protocol](versioned-command-query-artifact-event-protocol.md#711-command-settlement-and-proposaldraft-coverage)
owns this exception.

## 4. Lifecycle and terminal settlement

An admission has one append-only lifecycle:

```text
pending -> ReceiptSettled
pending -> RequiresReconfirmation
pending -> outcome_unknown
outcome_unknown -> outcome_unknown
outcome_unknown -> ReceiptSettled
outcome_unknown -> RequiresReconfirmation
```

`pending` means issuance committed and no terminal settlement exists. The
`outcome_unknown` transitions are reported conditions; storage appends only
the terminal settlement.
`outcome_unknown` is a durable, author-visible, nonterminal recovery condition
used only when StoryOS cannot yet prove whether the admitted Core transition
committed. The settlement Query reports it for a `pending` admission that it
cannot yet settle. No separate row records it:
the durable admission row without terminal settlement holds the condition. The
Query reports the last provable boundary and the `reconciliation_required`
disposition. It is never
success, refusal, or permission to invoke, and it may remain visible until
authoritative storage can be validated.

Reconciliation reads the evidence of the same admission. It first reads the
exact idempotency record and typed Receipt under the bound Project Scope; it
never uses browser, process, network, timestamp, missing-response, or cache
state as an oracle. Reconciliation can report the same observation many times
and writes no observation. It appends only the terminal settlement. It cannot
create another admission or Author Action.

Exactly one terminal settlement may be appended:

```text
AuthorCommandAdmissionSettlement =
  ReceiptSettled {
    receipt_ref,
    activity_relation:
      ActivityBacked { project_activity_position }
      | ReceiptOnly,
    settled_at
  }
  | RequiresReconfirmation {
      reconfirmation_reason:
        explicit_command_recovery
        | admission_expired
        | binding_changed
        | direct_edit_intent_unrecoverable,
      settled_at
    }
```

`ReceiptSettled` is linked atomically with the Core Transition that creates the
typed Receipt. The Receipt owns the exhaustive domain result, including
committed change, refusal, invalidity, conflict, and no effect. Its owning typed
result also selects the closed `activity_relation` branch. `ActivityBacked`
records the exact position only when that result creates Project Activity;
`ReceiptOnly` positively records that the result creates none. This branch is
never a nullable field, sentinel position, or fabricated Activity. A lost HTTP
acknowledgement cannot create a gap between that Receipt and admission
settlement.

The current `ApplyAuthorEdit` mapping is closed:

| Typed Receipt result | Admission Activity relation |
| --- | --- |
| `AuthoritativeApplied` | `ActivityBacked { project_activity_position }`; exactly one Receipt-backed Project Activity relation |
| `ProposalRevised` | `ReceiptOnly`; one typed Receipt, one Proposal Revision, one Forward Author Action, no Authoritative Commit, and zero Project Activity |
| `NoEffect`, `Conflicted`, or `Refused` | `ReceiptOnly`; one typed Receipt and zero Project Activity |

`RequiresReconfirmation` proves that this admission will create no Core effect.
It carries no Receipt, cannot later become `ReceiptSettled`, and cannot be
reopened. A later visible author confirmation creates a new idempotency record,
nonce, Command, Admission, and eventual Receipt.

## 5. First invocation and recovery rules

Before a first Core invocation, the Server revalidates exact equality of every
binding that can drift: requester User and Project Scope, Client Session
Binding and generation, accepted client-contract and security-policy
revisions, applicable Editor Session, action class,
request contract, canonical digest/profile and every digest-covered field,
targets, expected Heads or Revisions, idempotency record and key, and
nonce-consumption record.

The only automatic recovery invocation is an unsettled
`direct_editor_action` whose same admission is unexpired, whose every binding
still matches, and whose complete persisted Admission `command_payload`
remains recoverable. It invokes the exact already-admitted command under the
same Command, Admission, idempotency, and nonce-consumption evidence. It does not
mint or upgrade authority and is not a new Author Action. The Local Edit
Journal is not Server proof of recoverability.

After validated storage proves that no Receipt exists, recovery must append
`RequiresReconfirmation` instead of invoking Core when:

- the admission expired before recovery invocation;
- the action class is `explicit_editor_command` or
  `explicit_project_command`;
- any binding is changed, stale, missing, or unverifiable; or
- the complete direct-edit intent cannot be proven from the persisted Admission
  `command_payload`.

Visible reconfirmation keeps the complete unsent direct-edit text only in the
browser Local Edit Journal, and the local recovery panel shows it. The old Admission stays terminal. A later
author-confirmed edit is a new command with a new Admission. The Web Editor
Session owner defines journal, projection, local recovery presentation,
and local garbage collection; it cannot weaken these invocation
rules.

## 6. Admission flow

1. The Web Client forms one semantic command from the current visible editor
   or project state.
2. It submits through its browser-held session handle and supplies the Editor
   Session when applicable, action class, Project target,
   expected Heads, idempotency key, anti-forgery challenge, and exact typed
   command.
3. The Server resolves the Client Session Binding, derives User and Project
   Scope, validates client and security policy identities, recomputes the
   canonical digest, and validates the nonce, idempotency record, target,
   expected Heads, and action class.
4. The Server commits one `AuthorCommandAdmission`, revalidates the invocation
   boundary, and invokes the owning Core command with its identity.
5. Core appends one typed Receipt and atomically links it through
   `ReceiptSettled`, or recovery appends `RequiresReconfirmation` without Core
   execution.
6. Exact duplicates and retries resolve the same pending state or terminal
   settlement. A distinct or reconfirmed command receives a distinct
   idempotency key, nonce, Command, Admission, and Receipt.

Admission permits Core evaluation of one command. Core still determines
authority ownership, Proposal routing, conflict, refusal, no-effect, and
committed domain outcome.

## 7. Positive failure, duplicate, and recovery evidence

- **Pre-admission refusal.** Invalid or unauthorized input creates no
  `AuthorCommandAdmissionId`, Command, nonce consumption, Receipt, or Core
  effect. StoryOS retains a durable, bounded, sanitized refusal record with
  correlation, reached validation boundary, safe typed reason, applicable
  server-derived User and in-Scope Project reference, contract/profile
  identities, and audit time. It retains no rejected body, nonce, session
  handle, foreign identity, or existence-bearing detail.
- **Domain refusal.** Once Core begins the valid first attempt, refusal,
  invalidity, conflict, and no effect are positive typed Receipt results and
  settle the admission as `ReceiptSettled`.
- **Duplicate.** The same scoped command kind, idempotency key, and digest
  resolves one pre-domain idempotency record and at most one admission. A
  concurrent duplicate observes `command_in_progress`; an exact retry observes
  the same lifecycle or terminal settlement. A changed digest conflicts
  without another admission or effect.
- **Expiry.** Expiry is an immutable observed fact. It does not turn a known
  key, nonce, admission, or command into a reusable identity. An expired
  pending admission settles as `RequiresReconfirmation`.
- **Crash and acknowledgement loss.** Before admission commit there is no
  admission effect. After admission commit and before terminal settlement,
  recovery observes the same pending admission and follows section 5. After
  `ReceiptSettled`, exact retry or the settlement Query returns the same
  acknowledgement and Receipt without another Core invocation.
- **OutcomeUnknown.** A timeout, inaccessible authoritative store, process
  death, or missing acknowledgement cannot prove failure or effect absence.
  StoryOS reports `outcome_unknown`, blocks blind invocation, and reconciles
  only from ordinary authoritative evidence.
- **Reconciliation.** Receipt found settles `ReceiptSettled`; validated storage
  plus no Receipt follows the direct-versus-explicit rules in section 5.
  Unverifiable evidence remains `outcome_unknown` or terminally requires
  reconfirmation when non-execution is proven. Reconciliation never silently
  repeats an Author Action.
- **Browser continuity.** A pending edit remains author-visible through the Web
  Editor Session contract until settlement and projection convergence. After
  `RequiresReconfirmation`, its text stays only in the browser Local Edit
  Journal and its local recovery panel.

## 8. Verification

Deterministic verification covers:

- exact existing and prospective User and Project Scope derivation;
- allowed Host and first-party Origin plus exact Client Session Binding and
  generation;
- exact client-contract and security-policy revisions;
- request contract, action class, digest/profile, target, expected-Head,
  nonce-record, idempotency-record, and Editor Session binding;
- issued/expiry boundary behavior under a controlled Server clock;
- direct and explicit action classes;
- duplicate, reordered, expired, stale-session, stale-policy, stale-contract,
  and stale-Head requests;
- crash cuts before and after admission, before first Core invocation, during
  Core, after terminal settlement, and before acknowledgement, including the
  direct-versus-explicit and changed-binding branches;
- sanitized non-oracular pre-admission refusal evidence and zero unauthorized
  effect;
- durable `outcome_unknown`, read-only reconciliation evidence, and no blind
  invocation;
- exactly one terminal settlement per admission; and
- for each Core-settled command, one-to-one linkage among Admission, Command, and typed Receipt;
- one-to-one linkage between each `ActivityBacked` typed Receipt and its Project Activity; and
- zero Project Activity for each `ReceiptOnly` settlement.

Passing evidence reports the exact admitted claim and durable settlement. It
never substitutes browser event cardinality, a session role, an Approval, a
Capability Grant, or an Agent/Tool cause for `AuthorCommandAdmission`.
