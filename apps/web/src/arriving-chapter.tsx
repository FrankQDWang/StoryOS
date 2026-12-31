import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { type AuthorQueue, isCommand, isDecision, shownTitle, shownWith } from "./author-queue.ts";
import type { ArrivingView } from "./block-proposal-display.tsx";
import type { ChapterCopies } from "./chapter-copies.ts";
import { COMMAND_TRIES } from "./command-tries.ts";
import type { ChapterEditHistory, ChapterHistories } from "./chapter-edit-history.ts";
import { chooseJump } from "./chapter-open-focus.ts";
import type { EditorSessionWritingController } from "./editor-session-writing.ts";
import type { EditorSelection } from "./editor-types.ts";
import type { KeptCaret } from "./kept-caret.ts";
import { type ManuscriptParagraph, paragraphsEqual } from "./manuscript-doc.ts";
import type { HistoryControls } from "./manuscript-more.tsx";
import type { WorkEnd } from "./shown-work.ts";
import type { MadeEnd, UnsavedTexts } from "./text-owner.ts";
import { type CreateAct, hasChapter, isCreate } from "./tree-acts.ts";

export type CreateChapterAct = Extract<CreateAct, { kind: "create-chapter" }>;

/** The part of the Editor Session Writing Controller that the editor uses for input, and the input check. */
export interface ArrivalSink extends Pick<EditorSessionWritingController, "capture" | "setComposing" | "fail" | "canAcceptInput" | "showSaving"> {
  accepts(): boolean;
}

/** The press that shows an Arriving Chapter. */
export interface ArrivalPress {
  readonly chapterId: string;
  readonly title: string;
  /** Its text, when the page knows it without a copy. */
  readonly blocks?: readonly ManuscriptParagraph[] | undefined;
  /** The caret of a new Chapter, or none when the author went to a field. */
  readonly start?: EditorSelection | undefined;
  /** The copies of the page, for a Chapter that the Server has. */
  readonly copies?: ChapterCopies;
  /** The press is ⌘Z, whose result opens it. */
  readonly ofUndo?: boolean;
  /** The Chapter whose delete shows it. */
  readonly left?: string | undefined;
}
export function pressNewChapter(act: CreateChapterAct, toField: boolean): ArrivalPress {
  const start: EditorSelection | undefined = toField ? undefined : { anchor: 1, head: 1 };
  if (start !== undefined) chooseJump(start);
  // The text that the Server gives a new Chapter.
  return { chapterId: act.target, title: act.title, start, blocks: [{ manuscript_block_id: act.firstBlockId, text: "" }] };
}

/**
 * A Chapter that the author made or selected, on the page from the press to the open of its Editor Session (#2676). Its
 * letters go into the owner of the unsaved text at once, so the open sends them as each other text.
 */
export interface ArrivingChapter extends ArrivalSink {
  readonly chapterId: string;
  readonly title: string;
  readonly history: ChapterEditHistory;
  readonly start: EditorSelection | undefined;
  /** True for a Chapter that the author selected, and false for a new one. */
  readonly selected: boolean;
  readonly ofUndo: boolean;
  readonly left: string | undefined;
  /** What its editor gives, and the caret for its next editor. */
  readonly controls: { current: HistoryControls | null };
  readonly keptCaret: { current: KeptCaret | undefined };
  /** `undefined`: the page has no copy of it yet, so it shows the earlier text. */
  blocks(): readonly ManuscriptParagraph[] | undefined;
  /** Another value for each text of the Server. */
  textKey(): string;
  /** True when its text is not the one of the Server, during a composition, or while a decision on it waits for its open. */
  hasInput(): boolean;
  composing(): boolean;
  /** Counts a failed open that a decision waits for. False after the last try. */
  opensAgain(): boolean;
  /** Why it takes no more input: the page does not have the text of its editor. */
  failure(): string | undefined;
  /** The page shows it. The returned function ends that. */
  shows(): (end: MadeEnd) => void;
  subscribe(listener: () => void): () => void;
  version(): number;
}

function createArrivingChapter({ chapterId, title, start, blocks, copies, ofUndo = false, left }: ArrivalPress, texts: UnsavedTexts, histories: ChapterHistories,
  decides: () => boolean, overDeleted: boolean): ArrivingChapter {
  const history = histories.of(chapterId);
  let failedOpens = 0;
  let base = blocks;
  let baseCount = 0;
  let takes = copies === undefined;
  let composed: readonly ManuscriptParagraph[] | undefined;
  let composing = false;
  let failure: string | undefined;
  let version = 0;
  let work: ((end: WorkEnd) => void) | undefined;
  const listeners = new Set<() => void>();
  const controls: ArrivingChapter["controls"] = { current: null };
  const keptCaret: ArrivingChapter["keptCaret"] = { current: undefined };
  const text = () => texts.textOf(chapterId) ?? base;
  const hasLetters = () => base !== undefined && !paragraphsEqual(text()!, base);
  const changed = () => {
    if (hasLetters()) work ??= histories.presses.shownWork?.start();
    else {
      work?.("gone");
      work = undefined;
    }
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  /** Takes the copy of the page while there is no input. After the first input is possible, a new suggestion does not end it (ADR 0168). */
  const follows = () => {
    const copy = copies?.get(chapterId);
    if (copy === undefined) return;
    takes ||= copy.noOpenSuggestion;
    if (blocks !== undefined || composing || hasLetters() || base !== undefined && paragraphsEqual(copy.blocks, base)) return;
    const caret = controls.current?.caret?.();
    if (base !== undefined && caret?.focused === true) keptCaret.current = caret;
    base = copy.blocks;
    baseCount += 1;
  };
  follows();
  return {
    chapterId, title, history: history.edits, start, selected: copies !== undefined, ofUndo, left, controls, keptCaret,
    accepts: () => takes && failure === undefined,
    canAcceptInput: () => false,
    capture(edit, _origin, mark) {
      composed = undefined;
      if (texts.join(edit, { mark, into: chapterId }) === undefined) failure = "The page does not have the text of the Arriving Chapter";
      changed();
    },
    setComposing(value) {
      composing = value;
      if (value) return;
      composed = undefined;
      changed();
    },
    showSaving(shown) {
      composed = shown;
      changed();
    },
    fail(error) {
      failure = error instanceof Error ? error.message : "Manuscript editor failed";
      changed();
    },
    // The text of a deleted Chapter does not show below another title.
    blocks: () => composed ?? text() ?? (overDeleted ? [] : undefined),
    textKey: () => `arriving:${chapterId}:${String(baseCount)}`,
    hasInput: () => composing || hasLetters() || decides(),
    composing: () => composing,
    opensAgain() {
      failedOpens += 1;
      return failedOpens < COMMAND_TRIES;
    },
    failure: () => failure,
    shows() {
      const over = texts.makes({ chapterId, blocks: () => base, history });
      const stop = copies?.subscribe(() => {
        follows();
        changed();
      });
      return (end) => {
        stop?.();
        const isOpen = !over(end);
        work?.(isOpen ? "saved" : "not_saved");
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => version,
  };
}

const noChanges = () => () => {};
/** The decisions on a Chapter that wait for their turn. */
export const decisionsOn = (queue: AuthorQueue, id: string | undefined) =>
  queue.snapshot().entries.filter(isDecision).filter(({ act, phase }) => act.chapterId === id && phase === "waits");
const createOf = (entries: ReturnType<AuthorQueue["snapshot"]>["entries"], id: string) =>
  entries.some((entry) => isCommand(entry) && isCreate(entry.act) && entry.act.target === id);

/** The Arriving Chapter of the page. One for the two views of a Project, because a command can change the view during the wait. */
export interface Arrivals {
  readonly shown: ArrivingChapter | undefined;
  /** True when the Server has it and the page still wants it, so its Editor Session can open. */
  readonly opens: boolean;
  /** The same for a step that runs between two draws. */
  now(): ArrivingChapter | undefined;
  show(press: ArrivalPress): void;
  /** `deleted`: the Server does not have the Chapter now. */
  leave(end?: "left" | "deleted"): void;
}

/**
 * The Arriving Chapter shows until the page opens it or leaves it, until another tab edits the Project, or until the tree with
 * the acts of the author does not have it: the Server refused its create, or the author deleted it. Nothing ends it during a composition, because the browser would drop that text.
 * `part` names the editor part: the author can go back to the open Chapter while the page goes away from it.
 */
export function useArrivals({ queue, texts, histories, openChapterId, part, edits }: { queue: AuthorQueue; texts: UnsavedTexts | undefined;
  histories: ChapterHistories; openChapterId: string | undefined; part: string; edits: boolean }): Arrivals {
  const { confirmed, entries } = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const [press, setPress] = useState<{ chapter: ArrivingChapter; part: string }>();
  const given = press?.chapter;
  const left = useRef<{ chapter: ArrivingChapter; end: MadeEnd }>(undefined);
  /** The Arriving Chapter that the Server had. */
  const applied = useRef<string>(undefined);
  useSyncExternalStore(given?.subscribe ?? noChanges, () => given?.version());
  const wanted = given !== undefined && edits && left.current?.chapter !== given
    && confirmed !== undefined && hasChapter(shownWith(confirmed, entries), given.chapterId);
  const isOpen = given?.chapterId === openChapterId && press?.part !== part;
  const wentAway = given?.selected === true && !given.hasInput() && texts === undefined;
  const shown = !isOpen && !wentAway && (wanted || given?.composing() === true) ? given : undefined;
  if (shown !== given) setPress(undefined);
  const now = useRef(shown);
  now.current = shown;
  const endOf = (chapter: ArrivingChapter): MadeEnd => {
    if (left.current?.chapter === chapter) return left.current.end;
    const { confirmed: tree, entries: open } = queue.snapshot();
    if (tree !== undefined && hasChapter(shownWith(tree, open), chapter.chapterId)) return "left";
    // The author deleted it, and the Server still takes its letters.
    if (hasChapter(tree, chapter.chapterId)) return "waits";
    return applied.current === chapter.chapterId || chapter.selected || createOf(open, chapter.chapterId) ? "deleted" : "refused";
  };
  useLayoutEffect(() => {
    if (shown === undefined) return undefined;
    const ends = shown.shows();
    return () => {
      const end = endOf(shown);
      // The end tells the views, and a view cannot draw in this step.
      queueMicrotask(() => { ends(end); });
    };
  }, [shown]);
  useLayoutEffect(() => { if (given !== undefined && hasChapter(confirmed, given.chapterId)) applied.current = given.chapterId; });
  useLayoutEffect(() => { if (confirmed !== undefined) texts?.treeHas((id) => hasChapter(confirmed, id)); }, [confirmed, texts]);
  return { shown, now: () => now.current,
    opens: wanted && hasChapter(confirmed, given.chapterId) && !createOf(entries, given.chapterId),
    show(next) {
      if (texts === undefined) return;
      now.current = createArrivingChapter(next, texts, histories, () => decisionsOn(queue, next.chapterId).length > 0,
        next.left !== undefined || openChapterId !== undefined && shownTitle(queue.snapshot(), openChapterId) === undefined);
      setPress({ chapter: now.current, part });
    },
    leave(end = "left") {
      const { current: chapter } = now;
      if (chapter === undefined) return;
      left.current = { chapter, end };
      if (chapter.composing()) return;
      now.current = undefined;
      setPress(undefined);
    } };
}

/** The state line while an Arriving Chapter shows. */
export const saveStateWith = <State extends string>(chapter: ArrivingChapter | undefined, state: State): State | "saving" | "needs_attention" =>
  chapter?.failure() !== undefined ? "needs_attention" : state === "saved" && chapter?.hasInput() === true ? "saving" : state;

/** The editor of an Arriving Chapter, or the text `earlier` while the page has no copy of it. */
export function arrivingView(chapter: ArrivingChapter, earlier: readonly ManuscriptParagraph[] = []): ArrivingView {
  const blocks = chapter.blocks();
  return blocks === undefined ? { key: "earlier", blocks: earlier }
    : { key: chapter.textKey(), blocks, left: chapter.left, editable: chapter.accepts(), input: chapter, initialSelection: chapter.start,
      keptCaret: chapter.keptCaret, controls: chapter.controls, history: chapter.history };
}
