import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";

import { openCandidatesKey } from "./candidate-input-rule.ts";
import { contiguousUtf16Replace, paragraphsEqual, readManuscriptParagraphs, type ManuscriptParagraph }
  from "./manuscript-doc.ts";
import type { BlockProposalInspect }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { ownerOf, positionOf, type Place, type Selected } from "./kept-caret.ts";
import { nextPlace } from "./press-order.ts";
import { focusIsFree } from "./tree-change.ts";
import { UndoPresses } from "./undo-presses.ts";
import { type ActEnd, isCommand, openWorks, type QueueEntry, type QueueState, shownTitle, undosOf } from "./author-queue.ts";
import { changesNoText, type TreeChange } from "./tree-acts.ts";
import { type AppliedReplacement, appliedReplacement, type DecidedChange } from "./undone-decision.ts";
import { manuscriptContentWithCandidates } from "./manuscript-tiptap-adapter.ts";

type Blocks = readonly ManuscriptParagraph[];

/** A longer pause between two inputs ends a run of typing, as in `prosemirror-history`. */
const UNDO_STEP_PAUSE_MS = 500;
/** The clock of the pauses, in milliseconds. A test can put its own `now` here. */
export const undoClock = { now: () => performance.now() };

export type HistoryMove = "undo" | "redo";
/** One input of the author, from the editor to its save. The save gives it its place among the actions of the Server. */
export interface InputMark {
  /** The input is an undo or a redo of the page, or the save with no change before an Author Undo. */
  readonly move?: HistoryMove | "cancel";
  /** The save with no change takes back only saves that are later than this act of the Server. */
  readonly above?: bigint | undefined;
  /** The place of the text among the texts of the page, before the letters from after the press (`TextHold`). */
  readonly at?: number | undefined;
}

/** The text of the candidate `owner` as one Block. */
export const candidateText = (owner: string, text: string): ManuscriptParagraph[] => [{ manuscript_block_id: owner, text }];

/** One edit of the author. The text of a candidate is one Block with the identity of the candidate. */
export interface HistoryEdit {
  readonly candidate: boolean;
  readonly before: Blocks;
  readonly after: Blocks;
  readonly selectedBefore: Selected;
  readonly selectedAfter: Selected;
  /** An input that a run of typing can have: a letter, a deletion, or a composition. */
  readonly run: boolean;
}
/** The adjacent Blocks after the Block `anchor` that one step changed. */
export interface HistoryStep extends HistoryEdit {
  readonly anchor: string | undefined;
  /** Its place among the acts of the author (`press-order.ts`). A redone decision moves it (`redoFollows`). */
  place: number;
}

/**
 * An open Author Action that only Author Undo takes back (ADR 0151): a command of the tree, an Acceptance, a Rejection, a
 * Withdrawal, or the save of a letter in a candidate that has no card.
 */
export interface ServerAct {
  readonly action: bigint;
  /** The place of its press among the acts of the author (`press-order.ts`). */
  readonly place: number;
  /** An act with no Chapter belongs to each one: a command of the tree. */
  readonly chapterId?: string | undefined;
  /** What ⌘Z of a command of the tree shows. */
  readonly back?: TreeChange | undefined;
  /** The undo of the command can open another Chapter (`leavesOf`). */
  readonly leaves?: string | true | undefined;
  /** The Chapter that the undo then opens. */
  readonly opens?: string | undefined;
  /** 全部替换 (`UndoEntry.ofReplace`). */
  readonly ofReplace?: boolean | undefined;
  /** It changed no text and no card of a candidate, so its Undo shows nothing in the manuscript: 不换 on a replacement of the assistant. */
  readonly noText?: boolean | undefined;
  /** What it changed in the Chapters that the page did not show. */
  readonly replaced?: AppliedReplacement | undefined;
  /** The Chapter that the command deleted. */
  readonly deleted?: string | undefined;
  /** The names of a decision (`decisionNames`). */
  readonly decision?: readonly string[] | undefined;
}
/** True for a command of the tree whose undo keeps the text of `chapterId` on the page. */
export const staysIn = ({ chapterId: of, leaves }: Pick<ServerAct, "chapterId" | "leaves">, chapterId: string): boolean =>
  of === undefined && leaves !== true && leaves !== chapterId;

/** The place of an act, and its Chapter. */
export interface ActPlace { readonly place: number; readonly chapterId: string }

/** The open Server acts of the page, in one list. An act has its place in it until the Author Undo Frontier is below it. */
export class ServerActs {
  #acts: readonly ServerAct[] = [];
  /** The place of the latest press of such an act. */
  begun = 0;
  #last = 0;
  readonly #listeners = new Set<() => void>();

  /** The place of the latest act of the author, also an input. */
  get last(): number { return this.#last; }
  set last(place: number) {
    this.#last = place;
    for (const listener of [...this.#listeners]) listener();
  }
  /** Tells each new `last`. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  add(act: ServerAct): void {
    if (this.of(act.action) === undefined) this.#acts = [...this.#acts, act];
  }
  /** Adds an applied command of the tree. */
  addCommand({ act, place, back }: QueueEntry, { action, replaced }: Extract<ActEnd, { kind: "applied" }>, leaves: ServerAct["leaves"], opens?: string): void {
    if (action !== null) this.add({ action: BigInt(action), place, back, leaves, opens, ofReplace: act.kind === "replace", noText: changesNoText(act),
      replaced: act.kind === "replace" && replaced?.kind === "authoritative_applied" ? appliedReplacement(act, replaced) : undefined,
      deleted: act.kind === "delete" ? act.target : undefined });
  }
  of(action: bigint | undefined): ServerAct | undefined { return this.#acts.find((act) => act.action === action); }
  at(place: number): ServerAct | undefined { return this.#acts.find((act) => act.place === place); }

  /** The acts of the other Chapters than `chapterId`. */
  elsewhere(chapterId: string): ActPlace[] {
    return this.#acts.flatMap(({ place, chapterId: of }) => of === undefined || of === chapterId ? [] : [{ place, chapterId: of }]);
  }
  /** The acts that no Author Undo of `taken` takes back. */
  besides(taken: ReadonlySet<bigint | undefined>): readonly ServerAct[] { return this.#acts.filter(({ action }) => !taken.has(action)); }

  /** The act with the latest action. */
  get latestOpen(): ServerAct | undefined {
    return this.#acts.reduce<ServerAct | undefined>((latest, act) => latest === undefined || act.action > latest.action ? act : latest, undefined);
  }

  /** The latest press before `before` of `chapterId` or of each Chapter. `taken` has the acts whose Author Undo waits or runs. */
  latest(chapterId: string, taken: ReadonlySet<bigint | undefined>, before: number): ServerAct | undefined {
    return this.besides(taken).filter((act) => act.place < before && (act.chapterId === undefined || act.chapterId === chapterId))
      .sort((left, right) => left.place - right.place || (left.action < right.action ? -1 : 1)).at(-1);
  }

  /** The Server takes nothing back past `action`, so it and each act before it leave. */
  noWayPast(action: bigint): void { this.#acts = this.#acts.filter((act) => act.action > action); }

  /** Another tab moved the Author Undo Frontier from `action` to `frontier`. */
  movedTo(frontier: string | null | undefined, action: bigint): void {
    this.frontierIs(frontier);
    if (BigInt(frontier ?? 0) > action) this.noWayPast(action);
  }

  /** The answer of an Author Undo gives the Author Undo Frontier. Each command waits for an Undo that is out, so each later act is closed. */
  frontierIs(frontier: string | null | undefined): void {
    const open = BigInt(frontier ?? 0);
    this.#acts = this.#acts.filter(({ action }) => action <= open);
  }
}

const sameSelection = (left: Selected, right: Selected) => JSON.stringify(left) === JSON.stringify(right);

export function changedBlocks(before: Blocks, after: Blocks): Pick<HistoryStep, "anchor" | "before" | "after"> {
  let start = 0;
  while (start < before.length && start < after.length && paragraphsEqual([before[start]!], [after[start]!])) start += 1;
  let end = 0;
  while (start + end < before.length && start + end < after.length
    && paragraphsEqual([before.at(-1 - end)!], [after.at(-1 - end)!])) end += 1;
  return { anchor: before[start - 1]?.manuscript_block_id, before: before.slice(start, before.length - end),
    after: after.slice(start, after.length - end) };
}

/** The end of the change from `from` to `to`: an ordinary editor puts the caret there after an undo. */
export function changedEnd(from: Blocks, to: Blocks): Place | undefined {
  const { anchor, before, after } = changedBlocks(from, to);
  const last = after.at(-1);
  if (last === undefined) {
    const owner = anchor ?? to[0]?.manuscript_block_id;
    return owner === undefined ? undefined : { owner, offset: anchor === undefined ? 0 : Infinity };
  }
  const had = before.find((block) => block.manuscript_block_id === last.manuscript_block_id);
  const change = had === undefined ? undefined : contiguousUtf16Replace(had.text, last.text);
  return { owner: last.manuscript_block_id,
    offset: change === undefined ? last.text.length : change.from + change.text.length };
}

/** The index of `changed` in `blocks` after the Block `anchor`, or -1. */
export function indexIn(blocks: Blocks, anchor: string | undefined, changed: Blocks): number {
  const indexOf = (id: string) => blocks.findIndex((block) => block.manuscript_block_id === id);
  const at = changed[0] !== undefined ? indexOf(changed[0].manuscript_block_id)
    : anchor === undefined ? 0 : indexOf(anchor) + 1 || -1;
  return at >= 0 && paragraphsEqual(blocks.slice(at, at + changed.length), changed) ? at : -1;
}

/** `blocks` with `to` in the place of the Blocks `from` at `at`, or `undefined` when a Block is then there two times. */
export function replaced(blocks: Blocks, at: number, from: Blocks, to: Blocks): ManuscriptParagraph[] | undefined {
  if (at < 0) return undefined;
  const rest = [...blocks.slice(0, at), ...blocks.slice(at + from.length)];
  if (to.some((block) => rest.some((item) => item.manuscript_block_id === block.manuscript_block_id))) return undefined;
  return [...blocks.slice(0, at), ...to, ...blocks.slice(at + from.length)];
}

const otherMove = (move: HistoryMove): HistoryMove => move === "undo" ? "redo" : "undo";

/** The undo and redo steps of one Chapter. They live in the memory of the page. */
export class ChapterEditHistory {
  /** The next step of a list is its last one: the latest act for an undo, and the act that went back last for a redo. */
  #steps: Record<HistoryMove, readonly HistoryStep[]> = { undo: [], redo: [] };
  #runs = false;
  /** The names of the decisions that ⌘Z took back, and that the author did not do again, since the last end of the redo. */
  #undone = new Set<string>();
  /** The Blocks that each decision made, by its names. The Server gives them new identities when the author does it again. */
  readonly #made = new Map<string, readonly string[]>();
  /** The end of the latest input. */
  #endedAt = 0;
  readonly #acts: ServerActs;
  readonly #chapterId: string;
  readonly #savesIn: ChapterHistory["savesIn"];

  constructor(acts = new ServerActs(), chapterId = "", savesIn: ChapterHistory["savesIn"] = () => new OpenSaves()) {
    this.#acts = acts;
    this.#chapterId = chapterId;
    this.#savesIn = savesIn;
  }

  /** Only the Server takes the letters of a candidate with no card back (ADR 0157). */
  toServer(step: HistoryStep): void {
    for (const action of this.#savesIn(step.after[0]!.manuscript_block_id).takeAfter(step.before)) {
      this.#acts.add({ action: BigInt(action), place: step.place, chapterId: this.#chapterId });
    }
    this.drop(step);
  }

  /**
   * The answer of the Server gave `action` to a decision of this Chapter, or no action when nothing changed. `text` has the
   * Blocks of an Acceptance.
   */
  decided(action: string | null, place: number, decision: readonly string[] = [], text?: DecidedChange["text"]): void {
    if (action != null) this.#acts.add({ action: BigInt(action), place, chapterId: this.#chapterId, decision });
    for (const name of decision) this.#undone.delete(name);
    if (text === undefined) return;
    const had = new Set(text.before.map((block) => block.manuscript_block_id));
    const made = text.after.map((block) => block.manuscript_block_id).filter((id) => !had.has(id));
    const earlier = this.#made.get(decision.join());
    if (earlier?.length === made.length) this.#rename(new Map(earlier.map((id, at) => [id, made[at]!])));
    this.#made.set(decision.join(), made);
  }

  /** Gives the steps the new identities of their Blocks. A redo that waits is in the list of the undo, with the same step. */
  #rename(ids: ReadonlyMap<string, string>): void {
    const named = (id: string) => ids.get(id) ?? id;
    const blocks = (list: Blocks) => list.map((block) => ({ ...block, manuscript_block_id: named(block.manuscript_block_id) }));
    const selected = (selection: Selected) => selection && { anchor: { ...selection.anchor, owner: named(selection.anchor.owner) },
      head: { ...selection.head, owner: named(selection.head.owner) } };
    for (const step of [...this.#steps.undo, ...this.#steps.redo]) {
      Object.assign(step, { anchor: step.anchor && named(step.anchor), before: blocks(step.before), after: blocks(step.after),
        selectedBefore: selected(step.selectedBefore), selectedAfter: selected(step.selectedAfter) });
    }
  }

  /** The step that ⌘Z takes back with no other act after it, for a view that shows no act of the Server. */
  latest(): HistoryStep | undefined {
    const step = this.next("undo");
    return step !== undefined && step.place > this.#acts.begun ? step : undefined;
  }

  /**
   * A run of typing with no other act and no pause between its inputs is one step, for each input method. A composition
   * is one input from `startedAt` to now, so its length is no pause.
   */
  record(edit: HistoryEdit, startedAt = undoClock.now()): void {
    const last = this.next("undo");
    const paused = startedAt - this.#endedAt > UNDO_STEP_PAUSE_MS;
    this.#endedAt = undoClock.now();
    const joins = this.#runs && !paused && edit.run && last !== undefined && last.candidate === edit.candidate
      && sameSelection(last.selectedAfter, edit.selectedBefore);
    const start = joins ? replaced(edit.before, indexIn(edit.before, last.anchor, last.after), last.after, last.before)
      : undefined;
    this.endRedo();
    this.#acts.last = nextPlace();
    if (start !== undefined) this.drop(last!);
    // A letter and its deletion in one run leave no step, and they end the run.
    this.#runs = edit.run && (start === undefined || !paragraphsEqual(start, edit.after));
    if (start === undefined || !paragraphsEqual(start, edit.after)) {
      this.#put("undo", { ...edit, ...changedBlocks(start ?? edit.before, edit.after), place: this.#acts.last,
        ...start === undefined ? {} : { selectedBefore: last!.selectedBefore } });
    }
  }

  endRun(): void { this.#runs = false; }
  endRedo(): void {
    this.#steps = { ...this.#steps, redo: [] };
    this.#undone.clear();
  }
  /** ⌘Z takes a decision back. ⇧⌘Z does not do it again, so its text can be away until the author does. */
  undoes(decision: readonly string[]): void { for (const name of decision) this.#undone.add(name); }
  /** A press of the author for `decision`: the redo of one that ⌘Z took back, or an act that ends the redo. */
  redoes(decision: readonly string[]): void {
    if (decision.length === 0 || !decision.every((name) => this.#undone.has(name))) this.endRedo();
  }
  /** True when a step that is away can come back, because a decision that ⌘Z took back can. */
  get waitsForDecision(): boolean { return this.#undone.size > 0; }
  /** The author did a decision again, so each step of the redo comes after it. */
  redoFollows(): void { for (const step of [...this.#steps.redo].reverse()) step.place = nextPlace(); }

  next(move: HistoryMove): HistoryStep | undefined { return this.steps(move).at(-1); }
  steps(move: HistoryMove): readonly HistoryStep[] { return this.#steps[move]; }

  /** A press of `move` took `step`, so the opposite key has it now, at the place of its input. */
  took(move: HistoryMove, step: HistoryStep): void {
    this.drop(step);
    this.#put(otherMove(move), step);
  }

  /**
   * The page shows `merged` in the place of `shown`, because another browser saved `saved` (ADR 0107). The latest step
   * of a paragraph that has the changes of the two takes all changes of this page there back, and nothing of the other.
   */
  merged(saved: Blocks, shown: Blocks, merged: Blocks): void {
    for (const to of merged) {
      const is = (block: ManuscriptParagraph) => block.manuscript_block_id === to.manuscript_block_id;
      const [from, had] = [saved.find(is), shown.find(is)];
      if (from === undefined || had === undefined || paragraphsEqual([from], [to]) || paragraphsEqual([had], [to])) continue;
      const step = this.#steps.undo.filter(({ candidate, before, after }) => !candidate
        && [before, after].every((blocks) => blocks.length === 1 && is(blocks[0]!))).at(-1);
      if (step === undefined) continue;
      this.drop(step);
      const [selectedBefore, selectedAfter] = [changedEnd([to], [from]), changedEnd([from], [to])]
        .map((place) => place && { anchor: place, head: place });
      this.#put("undo", { ...step, before: [from], after: [to], selectedBefore, selectedAfter });
    }
  }

  /** Takes a step off its list, because the page does not have its text now. */
  drop(step: HistoryStep): void {
    this.#runs = false;
    const without = (steps: readonly HistoryStep[]) => steps.filter((each) => each !== step);
    this.#steps = { undo: without(this.#steps.undo), redo: without(this.#steps.redo) };
  }

  #put(move: HistoryMove, step: HistoryStep): void {
    const direction = move === "undo" ? 1 : -1;
    this.#steps = { ...this.#steps, [move]: [...this.#steps[move], step].sort((left, right) => direction * (left.place - right.place)) };
  }
}

/**
 * The open saves of one text that the page knows, each with the text after it (ADR 0150): the text of a
 * Chapter, or of a candidate. A save that takes earlier saves back takes them off the list. An entry with no action is
 * a text that another command gave.
 */
export class OpenSaves {
  #saves: { readonly action?: string; readonly blocks: Blocks }[] = [];

  #states = (text: Blocks) => this.#saves.map(({ blocks }) => paragraphsEqual(blocks, text));

  /** Puts the text of the Server on top. When the list has it, an Author Undo took the later saves back. */
  at(base: Blocks): this {
    const known = this.#states(base).lastIndexOf(true);
    if (known === -1) this.#saves.push({ blocks: base });
    else this.#saves.length = known + 1;
    return this;
  }

  /**
   * The first save that a save with the text `blocks` takes back: the one after the latest state with this text below
   * the present one.
   */
  after(blocks: Blocks): string | undefined {
    const at = this.#states(blocks).slice(0, -1).lastIndexOf(true);
    return at === -1 ? undefined : this.#saves[at + 1]!.action;
  }

  /**
   * The first of the saves after the act `above` that together change nothing: letters and their deletions. The text
   * from before it is `blocks`, and it is the earliest such save.
   */
  cancels(blocks: Blocks, above: bigint | undefined): string | undefined {
    const at = this.#states(blocks).slice(0, -1).findIndex((same, index) => same && this.#saves.slice(index + 1)
      .every(({ action }) => action !== undefined && (above === undefined || BigInt(action) > above)));
    return at === -1 ? undefined : this.#saves[at + 1]!.action;
  }

  get actions(): string[] { return this.#saves.flatMap(({ action }) => action ?? []); }
  /** Takes the saves after the latest state with the text `blocks` off the list. */
  takeAfter(blocks: Blocks): string[] {
    const from = this.#states(blocks).lastIndexOf(true) + 1;
    const taken = this.#saves.slice(from).flatMap(({ action }) => action ?? []);
    this.#saves = this.#saves.slice(0, from);
    return taken;
  }

  settled(action: string, blocks: Blocks, takenBack: string | undefined): void {
    const from = takenBack === undefined ? -1 : this.#saves.findIndex((save) => save.action === takenBack);
    if (from === -1) this.#saves.push({ action, blocks });
    else this.#saves.length = from;
  }
}

export interface ChapterHistory {
  readonly edits: ChapterEditHistory;
  readonly saves: OpenSaves;
  /** The open saves of the candidate `owner` (`proposalId:operationId`). */
  readonly savesIn: (owner: string) => OpenSaves;
  readonly acts: ServerActs;
  /** The next act that ⌘Z takes back in each other Chapter, and each act of the Server there. */
  readonly elsewhere: () => ActPlace[];
  /** The Acceptances and the Rejections of this page, by their Author Action. */
  readonly decisions: Map<string, DecidedChange>;
}

/** The histories of the Chapters of one Project in this page. A reload starts with none. */
export function createChapterHistories(queue: () => Pick<QueueState, "confirmed" | "entries">) {
  const histories = new Map<string, ChapterHistory>();
  const acts = new ServerActs();
  /** True when ⌘Z has an act of this page to take back, in each Chapter that the tree shows. */
  const hasAct = (): boolean => {
    const state = queue();
    const undos = undosOf(state.entries);
    const shows = (chapterId: string | undefined) => chapterId === undefined || state.confirmed === undefined || shownTitle(state, chapterId) !== undefined;
    return openWorks(state.entries, undos).some((entry) => isCommand(entry) || shows(entry.act.chapterId))
      || acts.besides(new Set(undos.map(({ action }) => action))).some(({ chapterId }) => shows(chapterId))
      || [...histories].some(([id, { edits }]) => edits.next("undo") !== undefined && shows(id));
  };
  return {
    presses: new UndoPresses(hasAct),
    /** The Chapter of each Proposal that the author decided on. A retry can come in another Chapter. */
    proposalChapters: new Map<string, string>(),
    /** The cards that a decision leaves, for the next display only. It takes them when it shows this Chapter. */
    openCards: undefined as { readonly chapterId: string; readonly cards: DecidedChange["cards"]; readonly returned: DecidedChange["cards"];
      /** The reads of the Proposals of the cards. */
      readonly proposals: readonly BlockProposalInspect[] } | undefined,
    of(chapterId: string): ChapterHistory {
      let history = histories.get(chapterId);
      if (history === undefined) {
        const candidates = new Map<string, OpenSaves>();
        const savesIn = (owner: string) => {
          const saves = candidates.get(owner) ?? new OpenSaves();
          candidates.set(owner, saves);
          return saves;
        };
        const elsewhere = () => [...acts.elsewhere(chapterId), ...[...histories].flatMap(([id, { edits }]) => {
          const step = id === chapterId ? undefined : edits.next("undo");
          return step === undefined ? [] : [{ place: step.place, chapterId: id }];
        })];
        history = { edits: new ChapterEditHistory(acts, chapterId, savesIn), saves: new OpenSaves(), savesIn, acts, elsewhere,
          decisions: new Map() };
        histories.set(chapterId, history);
      }
      return history;
    },
    /** The changes of the decisions that the Server applied and no Author Undo took back, `proposalId:operationId`. */
    decided: (): string[] => [...histories.values()].flatMap(({ decisions }) => [...decisions.values()])
      .flatMap(({ cards }) => cards.map((card) => `${card.proposalId}:${card.operationId}`)),
    /**
     * Ends the record of each decision with a card of `ends`: the page does not know the result of its Author Undo.
     * A new version of an answer closes the cards of the version before it.
     */
    decisionsEnd(ends: (card: DecidedChange["cards"][number]) => boolean): void {
      for (const { decisions } of histories.values()) {
        for (const [action, { cards }] of decisions) {
          if (cards.some(ends)) decisions.delete(action);
        }
      }
    },
    /**
     * The press of ⌘Z, or of an act that only Author Undo takes back (`ofChapter`: a decision of that Chapter, or a command of
     * each one). It ends each run of typing, so no step has inputs from before and after it. An act also ends the redo, but not
     * a `decision` that ⌘Z took back: then the redo of the text after it stays (issue 2640).
     */
    begins(act?: { readonly ofChapter?: string | undefined; readonly decision?: readonly string[] | undefined }): void {
      for (const [id, { edits }] of histories) {
        edits.endRun();
        if (act !== undefined && (act.ofChapter ?? id) === id) edits.redoes(act.decision ?? []);
      }
      if (act !== undefined) acts.begun = acts.last = nextPlace();
    },
    acts,
  };
}
export type ChapterHistories = ReturnType<typeof createChapterHistories>;

/** The meta of a transaction that is an undo or a redo of the page: its `InputMark`. */
export const HISTORY_MOVE = "storyos.historyMove";

/**
 * The end of a step in the editor. `moved`: the page has its text. `refused`: the rules of an input refused it and gave the
 * reason. `hidden`: its candidate does not show. `away`: the page does not have the text that it was made on.
 */
export type StepEnd = "moved" | "refused" | "hidden" | "away";

const isOpen = (state: EditorState, owner: string) => (openCandidatesKey.getState(state) ?? [])
  .some((candidate) => `${candidate.proposalId}:${candidate.operationId}` === owner);
/** With no card, the saves of a candidate step are acts of the Server. */
export const hasCard = (state: EditorState, { after }: HistoryStep) => isOpen(state, after[0]?.manuscript_block_id ?? "");

/** The place of the step in the text, `undefined` when its text is not there, or `hidden` in a candidate that does not show. */
function placeOf(state: EditorState, move: HistoryMove, step: HistoryStep) {
  const [from, to, selected] = move === "undo" ? [step.after, step.before, step.selectedBefore]
    : [step.before, step.after, step.selectedAfter];
  let shown: Blocks = [];
  if (step.candidate) {
    state.doc.forEach((node) => {
      if (node.type.name === "blockProposal" && ownerOf(node) === from[0]!.manuscript_block_id
        && node.attrs.waits === null) {
        shown = candidateText(ownerOf(node), node.textContent);
      }
    });
    // An open candidate that the page does not show now keeps its steps.
    if (shown.length === 0 && isOpen(state, from[0]!.manuscript_block_id)) return "hidden";
  } else shown = readManuscriptParagraphs(state.doc) ?? [];
  const next = replaced(shown, indexIn(shown, step.anchor, from), from, to);
  return next === undefined ? undefined : { from, to, selected, next };
}

/** True when the page does not have the text of the step, so no press can move it. */
export const isAway = (state: EditorState, move: HistoryMove, step: HistoryStep) => placeOf(state, move, step) === undefined;

/**
 * Gives `step` to the editor as an input of the author, so the rules of an input apply to it. It takes the focus, but not from
 * a place that the author went to after the press, whose focus was at `pressed`. `at` is its place among the texts.
 */
export function applyStep(editor: Editor, move: HistoryMove, step: HistoryStep,
  pressed: Element | null, at?: number): StepEnd {
  const { state } = editor;
  const place = placeOf(state, move, step);
  if (place === undefined || place === "hidden") return place ?? "away";
  const { from, to, selected, next } = place;
  const mark: InputMark = { move, at };
  const transaction = state.tr.setMeta(HISTORY_MOVE, mark);
  const [had, has] = [from[0], to[0]];
  const one = from.length === 1 && to.length === 1;
  if (one && paragraphsEqual([{ ...had!, text: "" }], [{ ...has!, text: "" }])) {
    const change = contiguousUtf16Replace(had!.text, has!.text)!;
    const start = positionOf(state.doc, { owner: has!.manuscript_block_id, offset: 0 })!;
    transaction.insertText(change.text, start + change.from, start + change.to);
  } else {
    transaction.replaceWith(0, state.doc.content.size, manuscriptContentWithCandidates(state.doc, next));
    // An Arriving Chapter takes a change of the first line, and no cut (ADR 0168).
    const firstLineOnly = one && had!.text === has!.text && (had!.block_kind ?? "paragraph") === (has!.block_kind ?? "paragraph");
    transaction.setMeta("storyos.origin", firstLineOnly ? "set_first_line" : "cut");
  }
  const changed = to.at(-1);
  const end = changed === undefined ? { owner: step.anchor ?? next[0]?.manuscript_block_id ?? "", offset: Infinity }
    : { owner: changed.manuscript_block_id, offset: changed.text.length };
  const inChange = selected !== undefined && (to.length === 0
    || to.some((block) => block.manuscript_block_id === selected.head.owner));
  const [endAt, anchorAt, headAt] = [end, inChange ? selected.anchor : end, inChange ? selected.head : end]
    .map((place) => positionOf(transaction.doc, place));
  const [anchor, head] = [anchorAt ?? endAt, headAt ?? endAt];
  if (anchor !== undefined && head !== undefined) {
    transaction.setSelection(TextSelection.create(transaction.doc, anchor, head));
  }
  editor.view.dispatch(transaction.scrollIntoView());
  if (editor.state === state) return "refused";
  const focused = document.activeElement;
  if (focusIsFree() || focused === pressed || editor.view.dom.contains(focused)) editor.view.focus();
  return "moved";
}
