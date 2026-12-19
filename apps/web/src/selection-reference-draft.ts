import { useSyncExternalStore } from "react";
import type { Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { ProjectScope, SelectionReference }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { readManuscriptParagraphs } from "./manuscript-doc.ts";
import {
  candidateRange, candidateTextReference, chapterLabel, chapterTextReference, findCandidate,
  formatReferenceLabel, mapReferenceRange, mergeReferences, rangeInCandidate, referenceLabel, referenceRange,
  SELECTION_REFERENCE_LIMIT, type CandidateTarget,
  type CandidateTextReference, type ChapterOrder, type ChapterTextReference, type ReferenceLabel,
} from "./selection-reference.ts";
import { isProjectDeleted } from "./project-deleted.ts";

/** One reference that the author added to the next message, with its label. */
export type DraftReference = {
  key: string;
  reference: SelectionReference;
  /** The target of a candidate reference, which becomes a Chapter text reference when the author accepts it. */
  candidate?: CandidateTarget;
  label: ReferenceLabel;
  /** The range of a Chapter text reference moved with author edits that its base Revision does not have yet. */
  moved: boolean;
  /** The parts of an accepted candidate that the Server split into new Blocks, for a range after its first part. */
  split?: AcceptedSplit;
};

/** A point in one part of an accepted candidate. Part 0 is the target block, and each next part is a new block. */
type PartPoint = { part: number; offset: number };

/**
 * A reference to an accepted candidate whose range is after the first part. The draft does not know the new
 * blocks yet, so the reference becomes Chapter text when the editor shows the target block and the next blocks
 * with the texts of the parts.
 */
export type AcceptedSplit = {
  revisionId: string;
  /** The Chapter Revisions before the acceptance, which an editor can still show after it. */
  priorRevisionIds: string[];
  parts: string[];
  start: PartPoint;
  end: PartPoint;
};

/** The clipboard type of the references that a copy from the editor gives to the composer. */
export const REFERENCE_CLIPBOARD_TYPE = "application/x-storyos-selection-reference+json";

type Draft = { entries: DraftReference[]; run: SelectionReference[] };

const EMPTY: Draft = { entries: [], run: [] };
const listeners = new Set<() => void>();
const cache = new Map<string, Draft>();

export function selectionReferencesKey(scope: ProjectScope): string {
  return `selection_references:${scope.owner_user_id}:${scope.project_id}`;
}

function read(scope: ProjectScope): Draft {
  const key = selectionReferencesKey(scope);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  let draft = EMPTY;
  try {
    const value = JSON.parse(globalThis.sessionStorage?.getItem(key) ?? "null") as Draft | null;
    if (value !== null && Array.isArray(value.entries) && Array.isArray(value.run)) draft = value;
  } catch {
    draft = EMPTY;
  }
  cache.set(key, draft);
  return draft;
}

function write(scope: ProjectScope, draft: Draft): void {
  const key = selectionReferencesKey(scope);
  cache.set(key, draft);
  if (isProjectDeleted(scope.project_id)) return;
  try {
    globalThis.sessionStorage?.setItem(key, JSON.stringify(draft));
  } catch {
    // The draft stays in memory for this page.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The references of the next message and of the active AgentRun of one Project. */
export function useReferenceDraft(scope: ProjectScope | undefined): Draft {
  return useSyncExternalStore(subscribe, () => scope === undefined ? EMPTY : read(scope));
}

/** The references that the author added to the next message. */
export function draftEntries(scope: ProjectScope): DraftReference[] {
  return read(scope).entries;
}

/**
 * The references that a message sends. A reference that waits for the new blocks of an accepted candidate is not
 * sent: its candidate is decided, and the Host refuses a reference to it (ADR 0106).
 */
export function sentDraftEntries(entries: readonly DraftReference[]): DraftReference[] {
  return entries.filter((entry) => entry.split === undefined);
}

/**
 * True when at least one added reference is not in the draft yet. The next message must also hold the
 * added references with the references of the active AgentRun. A reference of the Run does not count again.
 */
export function draftCanAdd(draft: Draft, added: readonly SelectionReference[]): boolean {
  const entries = draft.entries.map((entry) => entry.reference);
  return mergeReferences(entries, added).length > entries.length
    && mergeReferences(mergeReferences(draft.run, entries), added).length <= SELECTION_REFERENCE_LIMIT;
}

/**
 * Adds the references that are not in the draft yet and returns their keys. When the draft cannot hold
 * all of them, it adds nothing. The keys of the added Chapter text references go into `tracked`. A
 * candidate reference is not in it, so after an acceptance the editor tracks it only from the accepted Revision.
 */
export function addDraftReferences(scope: ProjectScope, added: readonly Omit<DraftReference, "key">[],
  tracked?: Set<string>): string[] | undefined {
  const draft = read(scope);
  if (!draftCanAdd(draft, added.map((entry) => entry.reference))) return undefined;
  const entries = [...draft.entries];
  const keys: string[] = [];
  for (const entry of added) {
    if (mergeReferences(entries.map((item) => item.reference), [entry.reference]).length === entries.length) continue;
    const key = `${Date.now()}:${Math.random()}`;
    entries.push({ ...entry, key });
    keys.push(key);
    if (entry.reference.kind === "chapter_text") tracked?.add(key);
  }
  write(scope, { ...draft, entries });
  return keys;
}

/** True when the draft holds each of `added` already, or can hold the ones that it does not hold. */
export function draftCanHold(draft: Draft, added: readonly SelectionReference[]): boolean {
  const entries = draft.entries.map((entry) => entry.reference);
  return mergeReferences(entries, added).length === entries.length || draftCanAdd(draft, added);
}

/**
 * Adds the references of a message that goes to the Server. Gives the keys of the ones that were not in the draft
 * (`own`) and the keys of all of them (`keys`). Gives `undefined`, and adds nothing, when the draft cannot hold them.
 */
export function addSentReferences(scope: ProjectScope, added: readonly Omit<DraftReference, "key">[],
  tracked: Set<string>): { own: string[]; keys: string[] } | undefined {
  if (!draftCanHold(read(scope), added.map((entry) => entry.reference))) return undefined;
  const own = addDraftReferences(scope, added, tracked) ?? [];
  const entries = read(scope).entries;
  const keys = added.flatMap((entry) => {
    const held = entries.find((item) => mergeReferences([item.reference], [entry.reference]).length === 1);
    return held === undefined ? [] : [held.key];
  });
  return { own, keys };
}

/** Adds each reference that the draft can still hold, in order. */
export function addFittingReferences(scope: ProjectScope, added: readonly Omit<DraftReference, "key">[],
  tracked: Set<string>): void {
  for (const entry of added) addDraftReferences(scope, [entry], tracked);
}

// The candidates that a click on Accept, Reject, or Withdraw (`decision`), or a 重新生成 (`version`), took away while
// its answer waits (ADR 0123), for each draft: `cause|proposalId:operationId`, or `cause|proposalId:*` for each
// Operation. A candidate reference of such a candidate stays in the draft, and `awayTexts` keeps its text, with its
// Operation, for the return of the candidate.
export type HoldCause = "decision" | "version";
const heldCandidates = new Map<string, Set<string>>();
const awayTexts = new Map<string, { operation: string; text: string }>();

function held(scope: ProjectScope, reference: CandidateTextReference,
  causes: readonly HoldCause[] = ["decision", "version"]): boolean {
  const set = heldCandidates.get(selectionReferencesKey(scope));
  return causes.some((cause) => set?.has(`${cause}|${reference.proposal_id}:${reference.operation_id}`) === true
    || set?.has(`${cause}|${reference.proposal_id}:*`) === true);
}

/** Keeps the candidate references of these Operations while a click took their candidates away. */
export function holdCandidateReferences(scope: ProjectScope, proposalId: string,
  operationIds: readonly string[] | "*", cause: HoldCause): void {
  const key = selectionReferencesKey(scope);
  const set = heldCandidates.get(key) ?? new Set<string>();
  for (const id of operationIds === "*" ? ["*"] : operationIds) set.add(`${cause}|${proposalId}:${id}`);
  heldCandidates.set(key, set);
}

// The held candidates that a resolved answer closed, for each draft: `proposalId:operationId`, or `proposalId:*`. The
// memory of the closures of a Proposal ends with its last hold (#2417).
const closedCandidates = new Map<string, Set<string>>();

/**
 * Removes each candidate reference of `proposalId` that no cause holds and whose candidate a resolved answer closed,
 * as the removal of the candidate from the editor does. A reference that waits for the Chapter text (`split`) stays.
 */
function settleCandidates(scope: ProjectScope, proposalId: string): void {
  const key = selectionReferencesKey(scope);
  const closed = closedCandidates.get(key) ?? new Set<string>();
  const draft = read(scope);
  const gone = draft.entries.filter(({ reference, split }) => split === undefined
    && reference.kind === "proposal_candidate_text" && reference.proposal_id === proposalId && !held(scope, reference)
    && (closed.has(`${proposalId}:*`) || closed.has(`${proposalId}:${reference.operation_id}`)));
  if (![...heldCandidates.get(key) ?? []].some((item) => item.includes(`|${proposalId}:`))) {
    for (const item of [...closed]) if (item.startsWith(`${proposalId}:`)) closed.delete(item);
  }
  for (const entry of gone) awayTexts.delete(entry.key);
  if (gone.length > 0) write(scope, { ...draft, entries: draft.entries.filter((entry) => !gone.includes(entry)) });
}

/**
 * Ends the hold of one cause on the candidates of one Proposal. A resolved answer closes the candidates of the hold. A
 * reference to a closed candidate leaves the draft when its last hold ends. Else a reference waits for its candidate
 * to come back.
 */
export function releaseCandidateReferences(scope: ProjectScope, proposalId: string, resolved: boolean,
  cause: HoldCause): void {
  const key = selectionReferencesKey(scope);
  const set = heldCandidates.get(key);
  if (set === undefined) return;
  const ended = [...set].filter((item) => item.startsWith(`${cause}|${proposalId}:`));
  if (resolved) {
    const closed = closedCandidates.get(key) ?? new Set<string>();
    for (const item of ended) closed.add(item.slice(cause.length + 1));
    closedCandidates.set(key, closed);
  }
  for (const item of ended) set.delete(item);
  settleCandidates(scope, proposalId);
}

/**
 * Ends the hold of the accepted Operations of an applied Acceptance, after `acceptDraftCandidates` moved their
 * references to the Chapter text. The hold of the other Operations of the Proposal stays.
 */
export function releaseAcceptedCandidates(scope: ProjectScope, proposalId: string,
  operationIds: readonly string[]): void {
  const set = heldCandidates.get(selectionReferencesKey(scope));
  for (const id of operationIds) set?.delete(`decision|${proposalId}:${id}`);
  for (const [key, away] of awayTexts) {
    if (operationIds.some((id) => away.operation === `${proposalId}:${id}`)) awayTexts.delete(key);
  }
  settleCandidates(scope, proposalId);
}

export function removeDraftReference(scope: ProjectScope, key: string): void {
  const draft = read(scope);
  write(scope, { ...draft, entries: draft.entries.filter((entry) => entry.key !== key) });
}

/**
 * Removes the sent references by their keys after the Host received them. The history keeps their labels.
 * A reference that the author added while the send waited stays for the next message.
 */
export function clearDraftReferences(scope: ProjectScope, keys: readonly string[]): void {
  const draft = read(scope);
  const entries = draft.entries.filter((entry) => !keys.includes(entry.key));
  if (entries.length !== draft.entries.length) write(scope, { ...draft, entries });
}

/** Records the references of the active AgentRun, or none when no Run is active. */
export function setRunReferences(scope: ProjectScope, run: SelectionReference[]): void {
  const draft = read(scope);
  if (JSON.stringify(draft.run) !== JSON.stringify(run)) write(scope, { ...draft, run });
}

/**
 * Gives the draft labels the Chapter number and title of the tree. The references and their parts do not
 * change. The label of a Chapter that is not in the tree stays.
 */
export function relabelDraftReferences(scope: ProjectScope, tree: ChapterOrder): void {
  const draft = read(scope);
  const entries = draft.entries.map((entry) => {
    const chapter = chapterLabel(tree, entry.reference.chapter_id);
    return chapter === undefined || chapter === entry.label.chapter ? entry : { ...entry, label: { ...entry.label, chapter } };
  });
  if (entries.some((entry, index) => entry !== draft.entries[index])) write(scope, { ...draft, entries });
}

export function draftLabels(entries: readonly Pick<DraftReference, "label">[]): string[] {
  return entries.map((entry) => formatReferenceLabel(entry.label));
}

/**
 * Gives each reference of one Chapter that waits for the new blocks of an accepted candidate the blocks of the
 * editor document at `revisionId`. Only the document of the accepted Revision names the new blocks:
 * - The target block and the next blocks have the texts of the parts: the reference becomes Chapter text of them.
 * - Else the reference leaves the draft, because the accepted Revision does not have the parts.
 * - A document of the Revision before the acceptance changes nothing: the editor can show it before it loads the
 *   accepted Revision.
 * - A document of another Revision shows first: the reference leaves with no sentence, as for deleted text
 *   (ADR 0106).
 */
export function showAcceptedSplits(scope: ProjectScope, chapterId: string, revisionId: string,
  blocks: readonly { manuscript_block_id: string; text: string }[], tree: ChapterOrder | undefined): void {
  const draft = read(scope);
  const shownSplit = (entry: DraftReference, split: AcceptedSplit): DraftReference | undefined => {
    const target = entry.candidate === undefined ? -1
      : blocks.findIndex((block) => block.manuscript_block_id === entry.candidate!.blockId);
    const shown = target < 0 ? [] : blocks.slice(target, target + split.parts.length);
    if (shown.length !== split.parts.length || shown.some((block, index) => block.text !== split.parts[index])) {
      return undefined;
    }
    const point = ({ part, offset }: PartPoint) => ({ manuscript_block_id: shown[part]!.manuscript_block_id, offset });
    const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: chapterId,
      base_authoritative_revision_id: split.revisionId, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
      start: point(split.start), end: point(split.end) };
    const label = tree === undefined ? undefined : referenceLabel(tree, blocks, { reference });
    return { key: entry.key, moved: false, reference,
      label: label ?? { chapter: entry.label.chapter, part: entry.label.part } };
  };
  let changed = false;
  const entries: DraftReference[] = [];
  for (const entry of draft.entries) {
    const next = entry.reference.chapter_id !== chapterId || entry.split === undefined ? entry
      : entry.split.revisionId === revisionId ? shownSplit(entry, entry.split)
        : entry.split.priorRevisionIds.includes(revisionId) ? entry : undefined;
    changed ||= next !== entry;
    if (next !== undefined) entries.push(next);
  }
  if (changed) write(scope, { ...draft, entries });
}

/**
 * Moves the references of one Chapter with an editor change.
 * - A Chapter text reference moves only while the editor tracks it. A reference whose text is all deleted
 *   disappears. A change that the editor cannot map keeps the reference and stops its tracking. Its base
 *   Revision then stays, and the Host blocks it when the head moved.
 * - A candidate reference moves while the editor shows its candidate, and takes the newest Proposal
 *   Revision. It disappears when its text is deleted or when its candidate goes from the document, for
 *   example after a rejection or a withdrawal. While a click holds the candidate away, the reference stays.
 * - A reference that waits for the new blocks of an accepted candidate does not change (see `showAcceptedSplits`).
 */
export function trackDraftReferences(scope: ProjectScope, chapterId: string, tracked: Set<string>,
  transaction: Transaction, tree: ChapterOrder | undefined): void {
  const draft = read(scope);
  // A step that replaces all of the document, as a hydrate does, has no position mapping.
  const hydrate = transaction.steps.some((step, index) => step instanceof ReplaceStep
    && step.from === 0 && step.to === transaction.docs[index]!.content.size);
  const blocks = readManuscriptParagraphs(transaction.doc);
  if (blocks === undefined) return;
  const before = readManuscriptParagraphs(transaction.before);

  const chapterEntry = (entry: DraftReference, reference: ChapterTextReference): DraftReference | undefined => {
    if (!tracked.has(entry.key)) return entry;
    if (hydrate) {
      // A replaced document keeps the reference when each block of its range keeps its text and order.
      const slice = (list: typeof blocks) => {
        const first = list.findIndex((block) => block.manuscript_block_id === reference.start.manuscript_block_id);
        const last = list.findIndex((block) => block.manuscript_block_id === reference.end.manuscript_block_id);
        return first < 0 || last < first ? undefined : JSON.stringify(list.slice(first, last + 1)
          .map(({ manuscript_block_id, block_kind, text }) => [manuscript_block_id, block_kind, text]));
      };
      const kept = before !== undefined && slice(before) !== undefined && slice(before) === slice(blocks);
      if (!kept) tracked.delete(entry.key);
      // The replaced document can be a new Revision, so a kept reference waits for its rebase.
      return kept ? { ...entry, moved: true } : entry;
    }
    const range = referenceRange(transaction.before, reference);
    const mapped = range === undefined ? undefined : mapReferenceRange(range, transaction.mapping);
    if (range !== undefined && mapped === undefined) {
      tracked.delete(entry.key);
      return undefined;
    }
    const next = mapped === undefined ? undefined
      : chapterTextReference(transaction.doc, mapped, chapterId, reference.base_authoritative_revision_id);
    if (next === undefined) {
      tracked.delete(entry.key);
      return entry;
    }
    const label = tree === undefined ? undefined : referenceLabel(tree, blocks, { reference: next });
    return { ...entry, reference: next, label: label ?? entry.label, moved: true };
  };

  const candidateEntry = (entry: DraftReference, reference: CandidateTextReference): DraftReference | undefined => {
    const range = candidateRange(transaction.before, reference);
    // The editor did not show the candidate, for example before the Proposals of the Chapter load.
    if (range === undefined) return returned(entry, reference);
    let next: CandidateTextReference | undefined;
    if (hydrate) {
      // A replaced document keeps the reference while its candidate keeps the referenced text.
      const after = candidateRange(transaction.doc, reference);
      next = after === undefined || transaction.doc.textBetween(after.from, after.to)
        !== transaction.before.textBetween(range.from, range.to) ? undefined
        : candidateTextReference(transaction.doc, after, chapterId);
    } else {
      const mapped = mapReferenceRange(range, transaction.mapping);
      next = mapped === undefined ? undefined : candidateTextReference(transaction.doc, mapped, chapterId);
    }
    if (next === undefined && held(scope, reference)) {
      awayTexts.set(entry.key, { operation: `${reference.proposal_id}:${reference.operation_id}`,
        text: transaction.before.textBetween(range.from, range.to) });
      return entry;
    }
    if (next === undefined) return undefined;
    return JSON.stringify(next) === JSON.stringify(reference) ? entry : { ...entry, reference: next };
  };
  // In the transaction that shows a candidate again after a click took it away: the same referenced text moves the
  // reference to the shown Proposal Revision, and other text removes it.
  const returned = (entry: DraftReference, reference: CandidateTextReference): DraftReference | undefined => {
    const text = awayTexts.get(entry.key)?.text;
    const candidate = text === undefined ? undefined : findCandidate(transaction.doc, reference);
    if (text === undefined || candidate === undefined) return entry;
    awayTexts.delete(entry.key);
    // A candidate text that is shorter than the end of the reference has no range.
    const after = rangeInCandidate(candidate, reference);
    const next = after === undefined || transaction.doc.textBetween(after.from, after.to) !== text ? undefined
      : candidateTextReference(transaction.doc, after, chapterId);
    if (next === undefined) return undefined;
    return JSON.stringify(next) === JSON.stringify(reference) ? entry : { ...entry, reference: next };
  };

  let changed = false;
  const entries: DraftReference[] = [];
  for (const entry of draft.entries) {
    const next = entry.reference.chapter_id !== chapterId ? entry
      : entry.split !== undefined ? entry
        : entry.reference.kind === "chapter_text" ? chapterEntry(entry, entry.reference)
          : candidateEntry(entry, entry.reference);
    changed ||= next !== entry;
    if (next !== undefined) entries.push(next);
  }
  if (changed) write(scope, { ...draft, entries });
}

/** The Proposal of a read response, or undefined when the response is of another Project or another Proposal. */
export function proposalOfRead<P extends { proposal_id: string }>(
  response: { project_scope: ProjectScope; proposal: P } | undefined, scope: ProjectScope, proposalId: string,
): P | undefined {
  return response?.project_scope.owner_user_id === scope.owner_user_id
    && response.project_scope.project_id === scope.project_id && response.proposal.proposal_id === proposalId
    ? response.proposal : undefined;
}

/**
 * The candidate text of each accepted Operation, from a read of the accepted Proposal Revision. A read of another
 * Proposal Revision gives no text (`undefined`), because its candidates can differ from the accepted candidates.
 */
export function acceptedCandidateTexts(
  read: { revision_id: string; operations: readonly { operation_id: string; candidate_text: string }[] }
    | undefined,
  receipt: { proposal_revision_id: string; selected_operation_ids: readonly string[] },
): Map<string, string | undefined> {
  const exact = read?.revision_id === receipt.proposal_revision_id ? read : undefined;
  return new Map(receipt.selected_operation_ids.map((operationId) => [operationId,
    exact?.operations.find((operation) => operation.operation_id === operationId)?.candidate_text]));
}

/**
 * The parts of a candidate that the Server makes into blocks: the text between line feeds that is not empty
 * (ADR 0106). Each part has its start offset in the candidate.
 */
export function candidateParts(text: string): { start: number; text: string }[] {
  const parts: { start: number; text: string }[] = [];
  let start = 0;
  for (const part of text.split("\n")) {
    if (part.length > 0) parts.push({ start, text: part });
    start += part.length + 1;
  }
  return parts;
}

/**
 * Makes each reference to an accepted candidate a Chapter text reference at the Revision after the
 * acceptance. `candidates` gives the accepted candidate text of each Operation. The Server splits the
 * candidate at each line feed: the first part with text stays in the target block, and each next part is a new
 * block after it (ADR 0106).
 * - A reference in the first part becomes Chapter text at once, with the offsets of the part.
 * - A reference that ends after the first part waits for the new blocks (see `AcceptedSplit`).
 * - A start in a line feed moves to the next part, and an end in a line feed moves to the end of the part before
 *   it. A reference that then has no text leaves the draft.
 * - A reference to an accepted Operation with no known text (`undefined`), or a reference of another Proposal
 *   Revision than the Receipt, leaves the draft, because the draft cannot name its Chapter text.
 */
export function acceptDraftCandidates(scope: ProjectScope,
  receipt: { proposal_id: string; proposal_revision_id: string; prior_authoritative_revision_ids: readonly string[] },
  candidates: ReadonlyMap<string, string | undefined>, revisionId: string): void {
  const proposalId = receipt.proposal_id;
  const draft = read(scope);
  const accepted = (entry: DraftReference) => entry.reference.kind === "proposal_candidate_text"
    && entry.reference.proposal_id === proposalId && entry.candidate !== undefined
    && candidates.has(entry.reference.operation_id);
  if (!draft.entries.some(accepted)) return;
  const entries: DraftReference[] = [];
  for (const entry of draft.entries) {
    if (!accepted(entry) || entry.reference.kind !== "proposal_candidate_text" || entry.candidate === undefined) {
      entries.push(entry);
      continue;
    }
    const text = candidates.get(entry.reference.operation_id);
    // The offsets of a reference are offsets of its Proposal Revision. Only the accepted Revision has the text.
    if (text === undefined || entry.reference.revision_id !== receipt.proposal_revision_id) continue;
    const parts = candidateParts(text);
    const { start_offset: from, end_offset: to } = entry.reference;
    const startPart = parts.findIndex((part) => part.start + part.text.length > from);
    const endPart = parts.filter((part) => part.start < to).length - 1;
    if (startPart < 0 || endPart < startPart) continue;
    const start = { part: startPart, offset: Math.max(from - parts[startPart]!.start, 0) };
    const end = { part: endPart, offset: Math.min(to - parts[endPart]!.start, parts[endPart]!.text.length) };
    if (start.part === end.part && start.offset >= end.offset) continue;
    const label = { chapter: entry.label.chapter, part: entry.label.part };
    if (end.part > 0) {
      entries.push({ ...entry, split: { revisionId, priorRevisionIds: [...receipt.prior_authoritative_revision_ids],
        parts: parts.map((part) => part.text), start, end } });
      continue;
    }
    const point = (offset: number) => ({ manuscript_block_id: entry.candidate!.blockId, offset });
    entries.push({ key: entry.key, moved: false, label,
      reference: { kind: "chapter_text", chapter_id: entry.reference.chapter_id,
        base_authoritative_revision_id: revisionId, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
        start: point(start.offset), end: point(end.offset) } });
  }
  write(scope, { ...draft, entries });
}

/** Gives the moved references of one Chapter the saved Revision of the editor document. */
export function rebaseDraftReferences(scope: ProjectScope, chapterId: string, tracked: Set<string>,
  revisionId: string): void {
  const draft = read(scope);
  const rebased = (entry: DraftReference) => entry.reference.chapter_id === chapterId && entry.moved
    && tracked.has(entry.key);
  if (!draft.entries.some(rebased)) return;
  write(scope, { ...draft, entries: draft.entries.map((entry) => !rebased(entry)
    || entry.reference.kind !== "chapter_text" ? entry
    : { ...entry, moved: false, reference: { ...entry.reference, base_authoritative_revision_id: revisionId } }) });
}

/** The keys of the Chapter text references of one Chapter that the editor can track from its Revision. */
export function trackableDraftReferences(scope: ProjectScope, chapterId: string, revisionId: string): string[] {
  return read(scope).entries.filter((entry) => entry.reference.kind === "chapter_text"
    && entry.reference.chapter_id === chapterId && entry.reference.base_authoritative_revision_id === revisionId
    && !entry.moved).map((entry) => entry.key);
}

/**
 * The last copy from an editor: its tracked references, its document, and the current document of that
 * editor. The editor tracks a paste of that copy only while its document did not change after the copy.
 */
let lastCopy: { id: string; tracked: Set<string>; doc: unknown; current: () => unknown } | undefined;

/** The clipboard data of the references of an editor selection. */
export function copiedReferences(scope: ProjectScope, tracked: Set<string>,
  entries: readonly Omit<DraftReference, "key">[], current: () => unknown): string {
  lastCopy = { id: `${Date.now()}:${Math.random()}`, tracked, doc: current(), current };
  return JSON.stringify({ scope, copy: lastCopy.id, entries });
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const offset = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** The reference, the candidate target, and the label of one clipboard entry, or undefined when one is not valid. */
function clipboardEntry(value: unknown): Omit<DraftReference, "key"> | undefined {
  const entry = value as { reference?: Record<string, unknown>; candidate?: Record<string, unknown>;
    label?: Record<string, unknown>; moved?: unknown } | null;
  if (entry === null || typeof entry !== "object" || typeof entry.moved !== "boolean") return undefined;
  const { reference: ref, candidate, label } = entry;
  const part = label?.part as Record<string, unknown> | undefined;
  if (typeof ref !== "object" || ref === null || ref.coordinate_profile !== "storyos.editor.utf16-code-unit.v1"
    || !text(ref.chapter_id) || typeof label !== "object" || label === null || !text(label.chapter)
    || (label.candidate !== undefined && label.candidate !== true) || typeof part !== "object" || part === null
    || !(part.kind === "heading" ? text(part.text)
      : part.kind === "paragraphs" && offset(part.first) && offset(part.last) && part.first <= part.last)) {
    return undefined;
  }
  const point = (value: unknown) => {
    const item = value as Record<string, unknown> | null;
    return typeof item === "object" && item !== null && text(item.manuscript_block_id) && offset(item.offset)
      ? { manuscript_block_id: item.manuscript_block_id, offset: item.offset } : undefined;
  };
  let reference: SelectionReference;
  let target: CandidateTarget | undefined;
  if (ref.kind === "chapter_text") {
    const start = point(ref.start);
    const end = point(ref.end);
    if (!text(ref.base_authoritative_revision_id) || start === undefined || end === undefined
      || candidate !== undefined || label.candidate !== undefined) return undefined;
    reference = { kind: "chapter_text", chapter_id: ref.chapter_id, coordinate_profile: ref.coordinate_profile,
      base_authoritative_revision_id: ref.base_authoritative_revision_id, start, end };
  } else if (ref.kind === "proposal_candidate_text") {
    if (!text(ref.proposal_id) || !text(ref.operation_id) || !text(ref.revision_id) || !offset(ref.start_offset)
      || !offset(ref.end_offset) || ref.start_offset >= ref.end_offset || typeof candidate !== "object"
      || candidate === null || !text(candidate.blockId) || label.candidate !== true) return undefined;
    reference = { kind: "proposal_candidate_text", chapter_id: ref.chapter_id, proposal_id: ref.proposal_id,
      operation_id: ref.operation_id, revision_id: ref.revision_id, coordinate_profile: ref.coordinate_profile,
      start_offset: ref.start_offset, end_offset: ref.end_offset };
    target = { blockId: candidate.blockId };
  } else {
    return undefined;
  }
  const labelPart: ReferenceLabel["part"] = part.kind === "heading" ? { kind: "heading", text: part.text as string }
    : { kind: "paragraphs", first: part.first as number, last: part.last as number };
  return { reference, ...(target === undefined ? {} : { candidate: target }), moved: entry.moved,
    label: { chapter: label.chapter, part: labelPart, ...(label.candidate === true ? { candidate: true } : {}) } };
}

/**
 * Adds the references of a paste to the draft and returns true. Data of another Project, data that is
 * not valid, and references that the draft cannot hold add nothing, and the paste then gives plain text.
 * - The editor tracks a paste of its last copy while its document did not change after the copy.
 * - In other cases the ranges can be old. A Chapter text reference at its base Revision is then added
 *   without tracking, and the Host blocks it when the head moved. A moved reference and a
 *   candidate reference have no exact source, so the paste gives plain text.
 */
export function pasteReferences(scope: ProjectScope, data: string): boolean {
  let value: { scope?: ProjectScope; copy?: unknown; entries?: unknown } | null;
  try {
    value = JSON.parse(data) as typeof value;
  } catch {
    return false;
  }
  if (value === null || typeof value !== "object" || value.scope?.owner_user_id !== scope.owner_user_id
    || value.scope.project_id !== scope.project_id || !Array.isArray(value.entries)
    || value.entries.length === 0) return false;
  const entries = value.entries.map(clipboardEntry);
  if (entries.some((entry) => entry === undefined)) return false;
  const added = entries as Omit<DraftReference, "key">[];
  const current = lastCopy !== undefined && value.copy === lastCopy.id && lastCopy.current() === lastCopy.doc;
  if (!current && added.some((entry) => entry.moved || entry.reference.kind !== "chapter_text")) return false;
  return addDraftReferences(scope, added, current ? lastCopy!.tracked : undefined) !== undefined;
}
