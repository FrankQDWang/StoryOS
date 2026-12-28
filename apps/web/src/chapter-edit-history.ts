import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";

import { openCandidatesKey } from "./candidate-input-rule.ts";
import { contiguousUtf16Replace, paragraphsEqual, readManuscriptParagraphs, type ManuscriptParagraph }
  from "./manuscript-doc.ts";
import type { BlockProposalInspect, UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { HeldPresses } from "./held-presses.ts";
import { focusIsFree } from "./tree-change.ts";
import type { DecidedChange } from "./undone-decision.ts";
import { manuscriptContentWithCandidates } from "./manuscript-tiptap-adapter.ts";
import type { CardAtClick } from "./waiting-cards.ts";

type Blocks = readonly ManuscriptParagraph[];
/** A place in a Block, or in the text of a candidate, whose `owner` is `proposalId:operationId`. */
type Place = { readonly owner: string; readonly offset: number };
export type Selected = { readonly anchor: Place; readonly head: Place } | undefined;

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
  /** The latest action that the page knew when the save went out. */
  after?: bigint;
  /** The Author Action of the save. */
  action?: bigint;
}

/** The text of the candidate `owner` as one Block. */
export const candidateText = (owner: string, text: string): ManuscriptParagraph[] => [{ manuscript_block_id: owner, text }];

/** One edit of the author. The text of a candidate is one Block with the identity of the candidate. */
export interface HistoryEdit {
  readonly mark: InputMark;
  readonly candidate: boolean;
  readonly before: Blocks;
  readonly after: Blocks;
  readonly selectedBefore: Selected;
  readonly selectedAfter: Selected;
  /** An input that a run of typing can have: a letter, a deletion, or a composition. */
  readonly run: boolean;
}
/** The adjacent Blocks after the Block `anchor` that one step changed. */
export interface HistoryStep extends HistoryEdit { readonly anchor: string | undefined }

interface ServerAct {
  readonly action: bigint;
  readonly chapterId: string | undefined;
  readonly letter: boolean;
  readonly leaves: string | true | undefined;
}

/**
 * The Author Actions that only Author Undo takes back, by their Author Action Sequence (ADR 0151): a command of the
 * tree, an Acceptance, a Rejection, or a Withdrawal. One list for the page, and it has an action until the Frontier is below it.
 */
export class ServerActs {
  #acts: ServerAct[] = [];
  #known = 0n;
  /** The act that the page shows as taken back while its Author Undo runs. It is no next act then. */
  shownBack: bigint | undefined;

  /**
   * An act with no `chapterId` belongs to each Chapter. A `letter` is the save of a letter in a candidate that has no card.
   * The undo of a command of the tree with `leaves` can open another Chapter: from that Chapter, or from each one.
   */
  add(action: bigint, chapterId?: string, letter = false, leaves?: string | true): void {
    this.see(action);
    if (!this.#acts.some((act) => act.action === action)) this.#acts.push({ action, chapterId, letter, leaves });
  }

  isLetter(action: bigint | undefined): boolean { return this.#acts.some((act) => act.letter && act.action === action); }
  /** True for a command of the tree. */
  isOfTree(action: bigint | undefined): boolean {
    return this.#acts.some((act) => act.chapterId === undefined && act.action === action);
  }
  /** True for a command of the tree whose undo keeps the text of `chapterId` on the page. */
  staysIn(action: bigint | undefined, chapterId: string | undefined): boolean {
    return this.#acts.some((act) => act.chapterId === undefined && act.action === action && act.leaves !== true
      && (act.leaves === undefined || act.leaves !== chapterId));
  }
  dropLetters(): void { this.#acts = this.#acts.filter((act) => !act.letter); }

  /** The latest action that the page knows. */
  get known(): bigint { return this.#known; }
  see(action: bigint): void { if (action > this.#known) this.#known = action; }

  /** True when another Chapter than `chapterId` has an act after `action`. */
  laterElsewhere(action: bigint, chapterId: string): boolean {
    return this.#acts.some((act) => act.action > action && act.chapterId !== undefined && act.chapterId !== chapterId);
  }

  /** The latest act of the list, with its Chapter. A command of the tree has none. */
  get latestOpen(): { readonly action: bigint; readonly chapterId: string | undefined } | undefined {
    return this.#acts.reduce<ServerAct | undefined>((latest, act) =>
      latest === undefined || act.action > latest.action ? act : latest, undefined);
  }

  /** `taken` has the acts of the presses that the page shows and did not send. */
  latest(chapterId: string | undefined, taken?: ReadonlySet<bigint>): bigint | undefined {
    return this.#acts.reduce<bigint | undefined>((latest, { action, chapterId: of }) =>
      action !== this.shownBack && taken?.has(action) !== true && (of === undefined || of === chapterId) && (latest === undefined || action > latest) ? action : latest, undefined);
  }

  /** No Author Undo goes back past `action`, so it and each act before it leave. */
  noWayPast(action: bigint): void { this.#acts = this.#acts.filter((act) => act.action > action); }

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
export function changedEnd(from: Blocks, to: Blocks): { blockId: string; offset: number } | undefined {
  const { anchor, before, after } = changedBlocks(from, to);
  const last = after.at(-1);
  if (last === undefined) {
    const blockId = anchor ?? to[0]?.manuscript_block_id;
    return blockId === undefined ? undefined : { blockId, offset: anchor === undefined ? 0 : Infinity };
  }
  const had = before.find((block) => block.manuscript_block_id === last.manuscript_block_id);
  const change = had === undefined ? undefined : contiguousUtf16Replace(had.text, last.text);
  return { blockId: last.manuscript_block_id,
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

/** The undo and redo steps of one Chapter. They live in the memory of the page. */
export class ChapterEditHistory {
  #undo: HistoryStep[] = [];
  #redo: HistoryStep[] = [];
  #runs = false;
  /** The end of the latest input. */
  #endedAt = 0;
  readonly #acts: ServerActs;
  readonly chapterId: string | undefined;
  readonly #savesIn: ChapterHistory["savesIn"];
  readonly waiting: HeldPresses;

  constructor(acts = new ServerActs(), chapterId?: string, savesIn: ChapterHistory["savesIn"] = () => new OpenSaves(),
    waiting = new HeldPresses()) {
    this.#acts = acts;
    this.chapterId = chapterId;
    this.waiting = waiting;
    this.#savesIn = savesIn;
  }

  /** The saves of the candidate of `step`. */
  savesOf({ candidate, after }: HistoryStep): OpenSaves | undefined {
    return candidate ? this.#savesIn(after[0]!.manuscript_block_id) : undefined;
  }
  /** Only the Server takes the letters of a candidate with no card back, as after a reload (ADR 0157). */
  toServer(step: HistoryStep): void {
    for (const action of this.savesOf(step)?.take() ?? []) this.#acts.add(BigInt(action), this.chapterId, true);
  }

  /** The answer of the Server gave `action` to a decision of this Chapter, or no action when nothing changed. */
  decided(action: string | null): void {
    if (action == null) return;
    this.#acts.add(BigInt(action), this.chapterId);
    this.endRedo();
  }

  /**
   * The act of the Server that ⌘Z takes back before the next step. An act with an unknown place counts too: the save
   * of the step is on its way.
   */
  act(): bigint | undefined { return this.actBefore(this.#undo.at(-1)); }
  /** True when that act is a command of the tree, which ⌘Z takes back from each Chapter. */
  nextIsOfTree(): boolean { return this.#acts.isOfTree(this.act()); }
  actBefore(step: HistoryStep | undefined, taken?: ReadonlySet<bigint>): bigint | undefined {
    const act = this.#acts.latest(this.chapterId, taken);
    const mark = step?.mark;
    if (act === undefined || mark === undefined) return act;
    const { action, after } = mark;
    return action !== undefined ? action > act ? undefined : act : after === undefined || after >= act ? undefined : act;
  }

  /**
   * A run of typing with no other act and no pause between its inputs is one step, for each input method. A composition
   * is one input from `startedAt` to now, so its length is no pause. While a command runs, the Server can take it between
   * two saves, so a step then has the inputs of one save.
   */
  record(edit: HistoryEdit, commandRuns = false, startedAt = undoClock.now()): void {
    const last = this.#undo.at(-1);
    const paused = startedAt - this.#endedAt > UNDO_STEP_PAUSE_MS;
    this.#endedAt = undoClock.now();
    const joins = this.#runs && !paused && edit.run && last !== undefined && last.candidate === edit.candidate
      && !(commandRuns && last.mark.after !== undefined)
      && sameSelection(last.selectedAfter, edit.selectedBefore);
    const start = joins ? replaced(edit.before, indexIn(edit.before, last.anchor, last.after), last.after, last.before)
      : undefined;
    this.#redo = [];
    if (start !== undefined) this.#undo.pop();
    // A letter and its deletion in one run leave no step, and they end the run.
    this.#runs = edit.run && (start === undefined || !paragraphsEqual(start, edit.after));
    if (start === undefined || !paragraphsEqual(start, edit.after)) {
      this.#undo.push({ ...edit, ...changedBlocks(start ?? edit.before, edit.after),
        ...start === undefined ? {} : { selectedBefore: last!.selectedBefore } });
    }
  }

  endRun(): void { this.#runs = false; }
  endRedo(): void { this.#redo = []; }

  next(move: HistoryMove): HistoryStep | undefined { return this.steps(move).at(-1); }
  /** The steps of `move`. The next one is the last. */
  steps(move: HistoryMove): readonly HistoryStep[] { return move === "undo" ? this.#undo : this.#redo; }

  moved(move: HistoryMove, step: HistoryStep): void {
    this.drop(move);
    (move === "undo" ? this.#redo : this.#undo).push(step);
  }

  /** Takes the next step off the list, because the page does not have its text now. */
  drop(move: HistoryMove): void {
    this.#runs = false;
    (move === "undo" ? this.#undo : this.#redo).pop();
  }
}

/**
 * The open saves of one text that the page knows, each with the text after it (ADR 0150, ADR 0154): the text of a
 * Chapter, or of a candidate. A save that takes earlier saves back takes them off the list. An entry with no action is
 * a text that another command gave.
 */
export class OpenSaves {
  #saves: { readonly action?: string; readonly frontier?: string | null | undefined; readonly blocks: Blocks }[] = [];

  #states = (text: Blocks) => this.#saves.map(({ blocks }) => paragraphsEqual(blocks, text));

  /** Puts the text of the Server on top, with the Author Undo Frontier of a text that no save of the page made. When the list has it, an Author Undo took the later saves back. */
  at(base: Blocks, frontier?: string | null): this {
    const known = this.#states(base).lastIndexOf(true);
    if (known === -1) this.#saves.push({ blocks: base, frontier });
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

  /** The place of the state before the saves of `cancels`, or -1. */
  #cancelsFrom(blocks: Blocks, above: bigint | undefined): number {
    return this.#states(blocks).slice(0, -1).findIndex((same, index) => same && this.#saves.slice(index + 1)
      .every(({ action }) => action !== undefined && (above === undefined || BigInt(action) > above)));
  }

  /** The Author Undo Frontier after the save that takes back what `cancels` names, or undefined with nothing to take back. */
  frontier(blocks: Blocks): string | null | undefined {
    const save = this.#saves[this.#cancelsFrom(blocks, undefined)];
    return save?.action ?? save?.frontier;
  }

  /**
   * The first of the saves after the act `above` that together change nothing: letters and their deletions. The text
   * from before it is `blocks`, and it is the earliest such save.
   */
  cancels(blocks: Blocks, above: bigint | undefined): string | undefined {
    const at = this.#cancelsFrom(blocks, above);
    return at === -1 ? undefined : this.#saves[at + 1]!.action;
  }

  /** True when a save after the act `above` is open. */
  opensAfter(above: bigint): boolean { return this.actions.some((action) => BigInt(action) > above); }

  #first(count: number): OpenSaves {
    const saves = new OpenSaves();
    saves.#saves = this.#saves.slice(0, count);
    return saves;
  }
  /** The saves that stay open when the text is `blocks` again. */
  upTo(blocks: Blocks): OpenSaves {
    const known = this.#states(blocks).lastIndexOf(true);
    return this.#first(known === -1 ? this.#saves.length : known + 1);
  }
  /** The saves from before the act `above`. */
  before(above: bigint): OpenSaves {
    const at = this.#saves.findIndex(({ action }) => action !== undefined && BigInt(action) > above);
    return this.#first(at === -1 ? this.#saves.length : at);
  }

  get actions(): string[] { return this.#saves.flatMap(({ action }) => action ?? []); }
  take(): string[] {
    const { actions } = this;
    this.#saves = [];
    return actions;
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
  /** True when an open action after `action` is in another Chapter or in the text of a candidate. */
  readonly laterOutside: (action: bigint) => boolean;
  /**
   * The Author Actions of each Chapter that no Author Undo takes back, with the reason: each undo and redo of the page,
   * and each action that the Server refused to take back.
   */
  readonly noWayBack: Map<string, UndoLatestAuthorActionUnavailableReason>;
  /** The ones of `noWayBack` that a redo of the page made. In their Chapter, the page has the step to take them back. */
  readonly redone: Set<string>;
  /** The Acceptances and the Rejections of this page, by their Author Action. */
  readonly decisions: Map<string, DecidedChange>;
}

/** The histories of the Chapters of one Project in this page. A reload starts with none. */
export function createChapterHistories(waiting = new HeldPresses()) {
  const histories = new Map<string, ChapterHistory>();
  // The open saves of the candidates of each Chapter.
  const inCandidates = new Set<OpenSaves>();
  const noWayBack: ChapterHistory["noWayBack"] = new Map();
  const redone: ChapterHistory["redone"] = new Set();
  const acts = new ServerActs();
  return {
    waiting,
    /** The Chapter of each Proposal that the author decided on. A retry can come in another Chapter. */
    proposalChapters: new Map<string, string>(),
    /** The cards that a decision leaves, for the next display only. It takes them when it shows this Chapter (ADR 0153). */
    openCards: undefined as { readonly chapterId: string; readonly cards: DecidedChange["cards"];
      /** The reads of the Proposals of the cards. */
      readonly proposals: readonly BlockProposalInspect[] } | undefined,
    of(chapterId: string): ChapterHistory {
      let history = histories.get(chapterId);
      if (history === undefined) {
        const candidates = new Map<string, OpenSaves>();
        const savesIn = (owner: string) => {
          const saves = candidates.get(owner) ?? new OpenSaves();
          candidates.set(owner, saves);
          inCandidates.add(saves);
          return saves;
        };
        const laterOutside = (action: bigint) => acts.laterElsewhere(action, chapterId)
          || [...inCandidates].some((saves) => saves.opensAfter(action))
          || [...histories].some(([id, { saves }]) => id !== chapterId && saves.opensAfter(action));
        history = { edits: new ChapterEditHistory(acts, chapterId, savesIn, waiting), saves: new OpenSaves(), savesIn, acts, laterOutside,
          noWayBack, redone, decisions: new Map() };
        histories.set(chapterId, history);
      }
      return history;
    },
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
    /** A click of a command ends each run of typing, so no step has inputs from before and after that command. */
    endRuns(): void {
      for (const { edits } of histories.values()) edits.endRun();
    },
    /**
     * The answer of the Server gave `action` to a command of the tree, or no action when nothing changed. `leaves` is the
     * new Chapter, or true for the delete of the open one.
     */
    treeChanged(action: string | null, leaves?: string | true): void {
      if (action === null) return;
      acts.add(BigInt(action), undefined, false, leaves);
      for (const { edits } of histories.values()) {
        edits.endRun();
        edits.endRedo();
      }
    },
  };
}
export type ChapterHistories = ReturnType<typeof createChapterHistories>;

const candidateOwner = (node: Node) => `${String(node.attrs.proposalId)}:${String(node.attrs.operationId)}`;
const ownerOf = (node: Node) => node.type.name === "blockProposal" ? candidateOwner(node) : String(node.attrs.id);

export function selectedPlaces(doc: Node, selection: { readonly anchor: number; readonly head: number }): Selected {
  const place = (position: number): Place | undefined => {
    const at = doc.resolve(position);
    return at.depth === 0 ? undefined : { owner: ownerOf(at.parent), offset: at.parentOffset };
  };
  const [anchor, head] = [place(selection.anchor), place(selection.head)];
  return anchor === undefined || head === undefined ? undefined : { anchor, head };
}

function positionOf(doc: Node, { owner, offset }: Place): number | undefined {
  let found: number | undefined;
  doc.forEach((node, start) => {
    if (ownerOf(node) === owner) found = start + 1 + Math.min(offset, node.content.size);
  });
  return found;
}

/** The meta of a transaction that is an undo or a redo of the page: its `InputMark`. */
export const HISTORY_MOVE = "storyos.historyMove";

/**
 * Gives the next step to the editor as an input of the author, so the rules of an input apply to it. A refused input
 * keeps the step. A step applies only to the text that it was made on. Another tab, the Server, or a decision of its
 * candidate can change that text: then the step leaves, and the step before it is next. It leaves only when `rests` says
 * that the page shows the latest text, or the latest candidates, that it can have. Else the press ends there. A step in a
 * candidate with no card leaves too, and its saves are acts of the Server then. Gives false with no step left, and when an
 * act of the Server is before the next step. The step takes the focus, but not from a place that the author went to after
 * the press, whose focus was at `pressed`.
 */
export function moveHistory(editor: Editor, history: ChapterEditHistory, move: HistoryMove,
  rests: (step: HistoryStep) => boolean, pressed: Element | null): boolean {
  for (let step = history.next(move); step !== undefined; step = history.next(move)) {
    if (move === "undo" && history.act() !== undefined) return false;
    if (applyStep(editor, history, move, step, pressed) || !rests(step)) return true;
    if (move === "undo" && !hasCard(editor.state, step)) history.toServer(step);
    history.drop(move);
  }
  return false;
}

/**
 * What one press of the key of `move` takes: a step, an act of the Server, or `undefined` with nothing of this page. With
 * `waits`, the next step stays for a later press, and this press changes nothing.
 */
export function nextMove(state: EditorState, history: ChapterEditHistory, move: HistoryMove,
  rests: (step: HistoryStep) => boolean): "step" | "act" | "waits" | undefined {
  for (const step of [...history.steps(move)].reverse()) {
    if (move === "undo" && history.actBefore(step) !== undefined) return "act";
    const place = placeOf(state, move, step);
    if (place !== undefined) return place === "hidden" ? "waits" : "step";
    if (!rests(step)) return "waits";
    if (move === "undo" && !hasCard(state, step) && history.savesOf(step)?.actions.length) return "act";
  }
  return move === "undo" && history.actBefore(undefined) !== undefined ? "act" : undefined;
}

const isOpen = (state: EditorState, owner: string) => (openCandidatesKey.getState(state) ?? [])
  .some((candidate) => `${candidate.proposalId}:${candidate.operationId}` === owner);
const hasCard = (state: EditorState, { after }: HistoryStep) => isOpen(state, after[0]?.manuscript_block_id ?? "");

/** The place of the step in the text, `undefined` when its text is not there, or `hidden` in a candidate that does not show. */
function placeOf(state: EditorState, move: HistoryMove, step: HistoryStep) {
  const [from, to, selected] = move === "undo" ? [step.after, step.before, step.selectedBefore]
    : [step.before, step.after, step.selectedAfter];
  let shown: Blocks = [];
  if (step.candidate) {
    state.doc.forEach((node) => {
      if (node.type.name === "blockProposal" && ownerOf(node) === from[0]!.manuscript_block_id
        && (node.attrs.waits === null || (node.attrs.waits as CardAtClick).pressOnly === true)) {
        shown = candidateText(ownerOf(node), node.textContent);
      }
    });
    // An open candidate that the page does not show now keeps its steps.
    if (shown.length === 0 && isOpen(state, from[0]!.manuscript_block_id)) return "hidden";
  } else shown = readManuscriptParagraphs(state.doc) ?? [];
  const next = replaced(shown, indexIn(shown, step.anchor, from), from, to);
  return next === undefined ? undefined : { from, to, selected, next };
}

function applyStep(editor: Editor, history: ChapterEditHistory, move: HistoryMove, step: HistoryStep,
  pressed: Element | null): boolean {
  const { state } = editor;
  const place = placeOf(state, move, step);
  if (place === undefined || place === "hidden") return place !== undefined;
  const { from, to, selected, next } = place;
  const mark: InputMark = { move };
  const transaction = state.tr.setMeta(HISTORY_MOVE, mark);
  const [had, has] = [from[0], to[0]];
  const one = from.length === 1 && to.length === 1;
  if (one && paragraphsEqual([{ ...had!, text: "" }], [{ ...has!, text: "" }])) {
    const change = contiguousUtf16Replace(had!.text, has!.text)!;
    const start = positionOf(state.doc, { owner: has!.manuscript_block_id, offset: 0 })!;
    transaction.insertText(change.text, start + change.from, start + change.to);
  } else {
    transaction.replaceWith(0, state.doc.content.size, manuscriptContentWithCandidates(state.doc, next));
    // An Arriving Chapter takes a change of the first line, and no cut (ADR 0105).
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
  if (editor.state === state) return true;
  history.moved(move, { ...step, mark });
  const focused = document.activeElement;
  if (focusIsFree() || focused === pressed || editor.view.dom.contains(focused)) editor.view.focus();
  return true;
}
