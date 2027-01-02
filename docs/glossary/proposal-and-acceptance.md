# Glossary: Proposal, Acceptance, undo, and Receipt

This file is one design area of the [StoryOS glossary](../../GLOSSARY.md).

## Language

**Proposal**:
A Core Artifact containing inspectable, core-validatable domain changes together with their targets, base versions, and preconditions. It is the only Artifact kind that can become eligible for Acceptance, but Proposal identity alone never grants eligibility.
_Avoid_: Suggestion, direct write, executable extension

**Proposal Operation**:
A stable, independently resolvable domain change within a Proposal; dynamically calculated diff hunks are never operations. Historical applied or rejected incarnations remain frozen.
_Avoid_: Diff hunk, visual change marker

**Removal Operation**:
A Proposal Operation that removes its Chapter block. A `propose_edit` change with the exact empty candidate text makes it, also when the block has an open candidate. Its Acceptance removes the Block from the Chapter in the same Revision and Receipt; when no Block of the Chapter stays, the first Block stays with empty text. Author Undo of that Acceptance brings the Block back while the Chapter Head restores the Revision of the Acceptance; after another Head move it is unavailable ([ADR 0116](../adr/0116-let-a-proposal-operation-remove-its-block.md)).
_Avoid_: Delete hunk, empty replacement

**Proposal Growth**:
One `propose_edit` call that gives a new version of a referenced candidate of a pending `block_edit` Proposal in one new Proposal Revision and also changes Joinable Blocks. The same Revision adds one pending Operation for each changed Joinable Block. The Proposal then has the bundle policy `atomic`. A growth writes no Proposal Anchor and no Author Action, so Author Undo does not reverse it ([ADR 0071](../adr/0071-let-the-agent-grow-a-block-proposal-over-adjacent-chapter-blocks.md), [ADR 0091](../adr/0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md)). Steering on the same Run then changes the Chapter reference of each joined block into a reference to its new candidate. A joined block with a Removal Operation has no candidate, so its Chapter reference stays.
_Avoid_: Proposal merge, Proposal extension, second Proposal for one passage

**Joinable Block**:
A Chapter block next to the Proposal of the referenced candidates. All of these candidates belong to one Proposal. A Chapter text reference of the Run covers it, fully or in part, and no pending Proposal reserves it. It continues the adjacent run of all pending Operations of that Proposal with no gap, also after an earlier growth. The request marks each Joinable Block for the model, and only a Proposal Growth can add it to that Proposal. When a call changes it and no referenced candidate of that Proposal, or leaves a gap before it, it opens in a new Proposal ([ADR 0071](../adr/0071-let-the-agent-grow-a-block-proposal-over-adjacent-chapter-blocks.md)).
_Avoid_: Covered block, adjacent target, join candidate

**Proposal Generation**:
One durably identified Agent write of the new versions of one or more open candidates of one Proposal into one new Proposal Revision. The new text takes the place of each changed candidate, and the other candidates stay ([ADR 0117](../adr/0117-let-propose-edit-change-each-block-of-each-chapter-that-the-run-got.md)). A Proposal Growth also writes one, and so does a version of a turn that puts candidates back ([ADR 0139](../adr/0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)). A Proposal opens complete, and each Proposal Revision is `ready`. Release 1 has no streamed generation, no pause of a generation, and no command that continues or completes a generation ([ADR 0092](../adr/0092-remove-streamed-proposal-generation.md)).
_Avoid_: Network stream, resumable socket, mutable generator session

**Proposal State Axes**:
The orthogonal generation (`ready`), validation (`pending | valid | invalid | conflicted`), closure (`open | withdrawn | superseded`), and per-Operation resolution (`pending | applied | rejected`) facts of a Proposal. The generation axis has one value, because each Proposal Revision is complete ([ADR 0092](../adr/0092-remove-streamed-proposal-generation.md)). Completion, partial application, and Acceptance Eligibility are derived projections rather than additional states, while Retention State remains separate.
_Avoid_: Proposal status, accepted Proposal state, rejected Proposal state, stale state

**Proposal Transition**:
One exhaustive StoryOS Core command-and-event change to a Proposal State Axis under exact expected Revision and lifecycle preconditions. Unlisted transitions are invalid; content correction and Undo Acceptance append new Proposal Revisions rather than rewriting historical state.
_Avoid_: Status assignment, implicit transition, mutable historical resolution

**Proposal Anchor**:
A removed block-relative address of an Inline Proposal Operation. Before [ADR 0073](../adr/0073-remove-the-refused-edit-draft-and-the-inline-proposal.md), it bound a Manuscript Block, a base Authoritative Revision, a coordinate and boundary contract, a range, and a base-slice digest. Release 1 has no Proposal Anchor: no command writes or reads one, and the storage refuses an Anchor row.
_Avoid_: Absolute editor position, DOM range, Decoration identity, visible-text match

**Proposal Structural Reshaping**:
An author edit inside a pending Proposal Operation that splits, joins, moves, retypes, or changes the block span of its candidate content. Release 1 does not make it. The Server refuses a structural primitive on a Proposal target with HTTP 422 `command_target_refused` before Admission.
_Avoid_: Automatic anchor repair, rejected author input, silent Operation split

**Refused Edit Draft**:
A removed Draft Core Artifact kind. Before [ADR 0073](../adr/0073-remove-the-refused-edit-draft-and-the-inline-proposal.md), the refused `ApplyAuthorEdit` Core Transition created one when one author edit crossed Authoritative State and Proposal ownership. Release 1 has no Refused Edit Draft: no command creates, retries, expands, discards, or undoes one, and the storage refuses a Draft row.
_Avoid_: Toast-only rejection, partial application, failed Direct Author Action

**Composition Edit**:
A complete author input intent that one IME composition lifecycle bounds. StoryOS classifies it as a single edit only after the input method finishes, while Agent document writes stay fenced. A single-owner result commits atomically. On a selection that crosses owners, the editor restores the projection from the start of the composition. Then the confirmed text replaces only the First Owner Part.
_Avoid_: Per-event authoritative write, cancelled IME as correctness, interleaved Agent write

**Proposal Safe Mode**:
A per-editor-session fallback used when the environment cannot uphold lossless Proposal editing, ownership recovery, or unified undo. Authoritative manuscript editing remains available while direct candidate editing and other unproven Proposal interactions are disabled without weakening authority checks.
_Avoid_: Weakened authority mode, blocked manuscript editor, silent compatibility downgrade

**Proposal Recovery Conflict**:
The fail-closed condition on a preserved Proposal surface. In it, the durable Proposal Heads, digests, or editor checkpoint cannot prove one clear review projection. Agent replay and Acceptance stay disabled until an explicit reconciliation. No cache or network order can fill the uncertainty.
_Avoid_: Best-effort replay, hidden repair, ordinary validation pending, Draft Artifact

**Editor Support Profile**:
The explicit product promise for manuscript editing environments and author input languages. StoryOS currently supports desktop Chrome with Chinese and English author input; behavior observed in other browsers or input languages is exploratory evidence, not a release gate or an implied support promise.
_Avoid_: Upstream browser matrix as product scope, every available IME, accidental compatibility promise

**Proposal Editing Admission**:
The fail-closed decision that permits one editor session to use full Proposal editing only when it belongs to the Editor Support Profile, its exact editor-contract versions and prior compatibility evidence match, and its live capabilities pass non-destructive checks. Unsupported, unknown, stale, mismatched, or violated evidence selects Proposal Safe Mode rather than weakening an invariant.
_Avoid_: User-Agent allowlist, feature presence as proof, optimistic compatibility

**Proposal Bundle**:
A Proposal subtype whose stable Bundle-level Operations reference exact child Proposal Revisions, selected child Operation IDs, and dependencies without copying child payloads. It declares atomic or ordered-independent execution, and Bundles cannot be nested.
_Avoid_: Mixed-domain Proposal, nested workflow

**Acceptance Eligibility**:
The predicate requiring an exact Proposal Revision to be retained, ready, open, and selected only over pending Operations. The validation `invalid`, an invalid Acceptance condition, or a Proposal Recovery Conflict removes eligibility. A base behind the Chapter Head does not remove it, because the Acceptance is then a Replacing Acceptance ([ADR 0064](../adr/0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)). Proposal identity, creator confidence, or a historical Validation Receipt cannot grant eligibility alone.
_Avoid_: Acceptable type, trusted Proposal

**Proposal Invalidity**:
The condition in which an exact Proposal Revision violates its own schema, Operation contract, or domain invariants even against its declared base. Invalidity belongs to the Proposal content rather than later target drift.
_Avoid_: Proposal Conflict, creator error message, low confidence

**Proposal Conflict**:
The Core-produced `conflicted` condition on the validation axis of a well-formed Proposal Revision, separate from the Receipt or Event that finds it. It occurs when the target Block does not have, at the Chapter Head, the text that the model read last in the Run or in an earlier Run whose response the Run continues, or when another pending Proposal reserves it. A change of another Block, or of the place or the form of the target Block, does not cause it ([ADR 0173](../adr/0173-let-a-run-follow-the-text-that-the-author-changes.md)). A candidate edit validates against its own base. StoryOS never changes the old Revision or rebases it in place. It does not stop a Replacing Acceptance ([ADR 0064](../adr/0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)).
_Avoid_: Proposal Invalidity, stale warning, automatic merge, silent anchor repair

**Proposal Rejection**:
An author's non-destructive decision not to apply selected pending Proposal Operations. No command of its own opens a rejected Operation again ([ADR 0098](../adr/0098-remove-the-three-proposal-recovery-commands-that-no-client-sends.md)). Author Undo of the Rejection opens it in a new Proposal Revision ([ADR 0157](../adr/0157-take-a-rejection-back-in-a-new-proposal-revision.md)).
_Avoid_: Withdrawal, deletion

**Replacement Suggestion**:
A replacement of words in the whole manuscript that the assistant proposes with one `propose_replacement` call ([ADR 0170](../adr/0170-keep-the-replacement-suggestion-of-the-assistant-as-its-stored-call.md)). It has one or more pairs of an old text and a new text. A pair that can mean something else also has a result for each of its places: change, keep, or not sure. It changes nothing and reserves no Block. The author replaces with Replace All Matches, refuses it, or chooses the side of one place.
_Avoid_: Proposal, bulk Proposal, find and replace

**Proposal Withdrawal**:
A non-destructive removal of a Proposal from active review by the author. Withdrawal is not represented as an author rejection. Author Undo of a Withdrawal opens the Proposal again in a new Revision ([ADR 0098](../adr/0098-remove-the-three-proposal-recovery-commands-that-no-client-sends.md)).
_Avoid_: Rejection, deletion

**Safe Compensation Head**:
The condition in which Author Undo can compensate an Applied Acceptance. The Acceptance is the current Author Undo Frontier, and no Undo compensated it. The Head Lineage Revision of the current Head of each affected target is the resulting Authoritative Revision that its Receipt records. The payload digest of the Head matches that Revision, and the prior evidence stays usable ([ADR 0067](../adr/0067-prove-the-target-of-author-undo-through-the-compensation-lineage-of-the-chapter-head.md)). Any other Head requires a Reversal Proposal or an unavailable outcome, not range-level inference.
_Avoid_: Non-overlapping guess, inverse patch on a later Head, storage rollback

**Undo Acceptance**:
The typed Core handler reached only through `UndoLatestAuthorAction` when the exact Author Undo Frontier is an Acceptance. It appends compensating Authoritative Revisions only against a Safe Compensation Head and, when retained source content and a safe Proposal lineage allow it, a new Proposal Revision containing the previously applied content against the compensated base. Proposal lineage drift may derive a new Proposal but never blocks otherwise safe authoritative compensation; target Head drift instead requires a Reversal Proposal or unavailable outcome. A derived Proposal or a Reversal Proposal is placed on the Block of its first Operation, and an Operation of the source Proposal that it does not copy is not its predecessor. It receives no second Admission or independently retryable command identity.
_Avoid_: Second undo command, history deletion, editor-only undo

**Acceptance Reapplication**:
An author redo of a successfully undone Acceptance is a new Acceptance attempt against the exact reopened Proposal Revision under current Acceptance Eligibility. It uses new command identity, Commit, and Receipt records, never restores the prior attempt, and becomes unavailable after relevant state drift.
_Avoid_: Redo Acceptance, Receipt replay, status rollback

**Author Action**:
The immutable `AuthorActionRef` Operational Record that the transaction of one successfully committed author-owned Core Transition creates. It binds its Author Action Sequence, its canonical Revision, Receipt, or Commit, and its `Forward | Compensation` disposition. A successful author-authored Proposal Revision receives one Author Action, also without an Authoritative Commit. Admission, refused, conflicted, invalid, and no-effect evidence create none. Project creation and Project setting changes are not author-owned Core Transitions, and they create none.
_Avoid_: Author Command Admission, physical-human gesture, browser history item, attempted command

**Author Action Sequence**:
The Project Scope-local continuous order assigned once to every successfully committed author-owned Core Transition, spanning authoritative changes, Proposal edits, resolutions, lifecycle decisions, and successful compensations. Automatic producer and validation transitions do not become author actions merely because they are visible or causally follow an Author Command Admission. The sequence binds the Transition's canonical Revision, Receipt, or Commit plus either a typed Forward disposition or a Compensation disposition naming its source, the earliest action that it takes back; exact retries reuse it, while refused and no-effect attempts receive none.
_Avoid_: UUID order, wall-clock order, mutable action ledger, editor-history index

**Author Undo Frontier**:
The latest open Author Action Sequence. A Forward action is open while no committed Compensation takes it back. A change of the Current Chapter is never open ([ADR 0152](../adr/0152-leave-a-chapter-switch-out-of-the-undo-order.md)). A Compensation names one Forward action, its source, and at most one Compensation names the same source. The Compensation of an Author Undo takes back its source, and the Compensation of a save takes back each open action from its source on ([ADR 0150](../adr/0150-let-a-save-name-the-author-actions-that-it-takes-back.md)). Compensation entries remain in Author Action order for audit but are never themselves undo candidates, while a Reversal Proposal is a new Forward action and does not compensate its source.
_Avoid_: Maximum Author Action Sequence, compensation of a compensation, redo cursor

**Author Undo Order**:
A single newest-first order over uncompensated Forward author-owned actions, both authoritative changes and editable Proposal content changes. The Author Undo Frontier is its exact current candidate. An unsafe Frontier stops undo and requires its explicit reversal or unavailable disposition, and StoryOS never skips it to undo older work. After each successful Undo, the next older uncompensated Forward action is the Frontier. Thus the author can undo a chain of actions one at a time until a Barrier ([ADR 0067](../adr/0067-prove-the-target-of-author-undo-through-the-compensation-lineage-of-the-chapter-head.md)).
The page keeps its own Page Undo Steps before the Frontier ([ADR 0151](../adr/0151-undo-and-redo-the-text-in-the-page-at-the-key.md)).
_Avoid_: Silent history skip

**Page Undo Step**:
One change of the author to the text of a Chapter or of a candidate that the page can take back and do again at the key: a run of typing with no pause of more than 500 ms, or one paste, cut, drop, Enter, or paragraph command. The page keeps the steps of each Chapter in memory until a reload, in one order with the actions that only Author Undo takes back. The result goes to the Server as an Author Edit ([ADR 0151](../adr/0151-undo-and-redo-the-text-in-the-page-at-the-key.md)).
_Avoid_: Author Undo, durable redo, editor history as truth

**Head Lineage Revision**:
The Revision that the current Head of a Chapter restores. Start at the Head. When a Compensation wrote the Revision, go to the prior Revision of the source Forward Commit of that Compensation, and continue. Author Undo of a Direct Author Action or an Acceptance proves its target with it ([ADR 0067](../adr/0067-prove-the-target-of-author-undo-through-the-compensation-lineage-of-the-chapter-head.md)). For the head of a Proposal, see Proposal Head Lineage Revision.
_Avoid_: Text equality, content match, restored Head identity

**Proposal Head Lineage Revision**:
A Revision that the current head of a Proposal restores, and the head itself. When a recorded Proposal Compensation appended one, the prior Revision of the compensated Forward action is also one. The Undo Receipt payload of the Compensation records the appended Revision and its parent. When the Compensation of an Acceptance reopened the Proposal with one, the Undo Acceptance Receipt records it, and the accepted Revision is also one. When the Compensation of a Rejection appended one, its parent is also one. Author Undo of a candidate edit or an author withdrawal compensates when its target is one of them ([ADR 0067](../adr/0067-prove-the-target-of-author-undo-through-the-compensation-lineage-of-the-chapter-head.md)).
_Avoid_: Candidate text equality, Proposal head identity, Chapter Head Lineage Revision

**Author Undo Disposition**:
The declared Author Undo result of one Forward author-owned command kind and applied result: an exact Compensation of its effect, or a Barrier. A Barrier Frontier stops Author Undo with no Compensation, and Author Undo never skips it, so earlier Forward actions also stay uncompensated. Every Forward command kind declares its disposition. The one of a change of the Current Chapter is only for a stored Compensation, because that change is never the Frontier.
_Avoid_: Undo support flag, best-effort inverse, compensation selected by Receipt shape

**Author Undo**:
An explicit-editor-command Author Command Admission that requests reversal of the exact Author Undo Frontier through its registered typed Core handler and records one immutable routing Receipt. A successful compensation appends its own Author Action Sequence entry naming that source, but is never a later undo target. Author Undo never skips a Barrier, applies a generic inverse patch, depends on editor history as truth, or creates a durable generic redo. The page asks for it only for an act of the author on this page since its load, when no Page Undo Step is later. For an Acceptance or a Rejection of this page it shows the result at the key. It never asks for it for the action of a save that a Page Undo Step made ([ADR 0151](../adr/0151-undo-and-redo-the-text-in-the-page-at-the-key.md)) or for an action of another Chapter ([ADR 0152](../adr/0152-leave-a-chapter-switch-out-of-the-undo-order.md)).
_Avoid_: Page Undo Step, arbitrary history rollback, universal inverse, redo stack

**Reversal Proposal**:
A Proposal that expresses the inverse of an earlier Acceptance against current Authoritative State when a direct Undo Acceptance would conflict with later changes. It requires ordinary inspection and Acceptance.
_Avoid_: Forced rollback, silent undo

**Acceptance**:
An explicit-editor-command Author Command Admission that applies a nonempty selection of pending Operations from an exact eligible Proposal Revision and current Validation Receipt through a StoryOS-owned domain handler. Domain Proposal selections are atomic, while Proposal Bundles obey their explicit atomic or ordered-independent policy.
_Avoid_: Promotion, status flip, overwrite

**Acceptance Attempt**:
The first Core execution of one schema-valid, authorized Acceptance command after idempotency resolution. Core validates again all current eligibility, targets, preconditions, and domain effects before commit. Every Attempt produces one immutable Acceptance Receipt, while an exact retry only returns that Receipt and is not another Attempt.
_Avoid_: Acceptance retry, button click, Receipt lookup

**Acceptance Result**:
The exhaustive settlement of one Acceptance Attempt as Applied, Invalid, Conflicted, or Refused. Applied records its target resolution, and Refused includes a missing target Block. Only an Acceptance Receipt from before [ADR 0064](../adr/0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md) records Conflicted. Only Applied changes Authoritative State and resolves selected Operations as applied. Infrastructure uncertainty is not a Result, and the idempotency key of the command reconciles it.
_Avoid_: Success boolean, exception text, accepted Proposal state, unknown as failure

**Replacing Acceptance**:
An applied Acceptance of a Proposal Revision whose base is behind the Chapter Head. The candidate replaces the current text of each selected target, and a selected Removal Operation removes its target. Thus author text that changed in that target after the Proposal base is replaced, and an Author Undo that compensates the Acceptance restores it. The Acceptance Receipt records the Chapter Head that the Acceptance applied to and its target resolution `block_replacement`. When a target Block is not on the Chapter Head, the Acceptance is refused with `missing_target` ([ADR 0064](../adr/0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)).
_Avoid_: Rebase, merge, Replan, silent anchor repair

**Receipt**:
An immutable Operational Record that only StoryOS Core produces for one validation or domain-command attempt. It has one exact typed Receipt identity and exactly one `AuthorCommandAdmission | AgentRunDecision` producer cause. Its exhaustive result names every allocated Authoritative Revision, Proposal Revision, Commit, Author Action, Draft Artifact, or Proposal condition. An exact retry returns the same identities, and the Domain, Validation, Acceptance, Undo Acceptance, and Author Undo Receipt identities stay distinct. No Receipt has an Artifact revision, derivation, retention, Acceptance, or authority lifecycle.
_Avoid_: Generic receipt ID, Artifact, log text, producer assertion

**Acceptance Receipt**:
The durable outcome of one Acceptance attempt. It identifies the command digest, the idempotency key, the exact Proposal Revision, and the selected operations. It also identifies the prior and resulting Authoritative Revisions, zero or more Authoritative Commits, the child Receipts, and the result. An applied Acceptance Receipt also records the Chapter Head that it applied to and its target resolution. Bundle progress may be derived across linked attempt Receipts.
_Avoid_: Success message, accepted Artifact

**Domain Receipt**:
The typed Receipt kind for a Core domain-command attempt whose owning result contract does not define a more specific Validation, Acceptance, Undo Acceptance, or Author Undo Receipt identity. It records success, refusal, redirection, conflict, and no-effect outcomes without serving as a generic fallback for another Receipt kind.
_Avoid_: Generic Receipt, Validation Receipt, Acceptance Receipt, unknown-receipt fallback

**Undo Acceptance Receipt**:
The immutable, idempotent typed Receipt produced by an Undo Acceptance attempt, identifying the original Acceptance Receipt, command digest, and one outcome: compensated with a Commit, reversal required with a Reversal Proposal, or unavailable with a reason.
_Avoid_: Compensation Receipt, undo message

**Validation Receipt**:
The immutable result of StoryOS Core validating an exact Proposal Revision against its own base, domain invariants, and preconditions. It stays true for those historical inputs. A new Proposal Revision needs a new Validation Receipt. A target change after the base does not make the Receipt inapplicable: Acceptance resolves the current target separately ([ADR 0064](../adr/0064-accept-a-proposal-on-an-earlier-base-by-replacing-its-target-text.md)).
_Avoid_: Model confidence, creator-approved flag
