import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ArrivalSink, EditorSelection } from "./arrival-input.ts";
import { type AuthorQueue, isDecision, shownWith } from "./author-queue.ts";
import type { ArrivingView } from "./block-proposal-display.tsx";
import type { ChapterEditHistory, ChapterHistories } from "./chapter-edit-history.ts";
import { chooseJump } from "./chapter-open-focus.ts";
import type { KeptCaret } from "./kept-caret.ts";
import { type ManuscriptParagraph, paragraphsEqual } from "./manuscript-doc.ts";
import type { HistoryControls } from "./manuscript-more.tsx";
import type { WorkEnd } from "./shown-work.ts";
import type { MadeEnd, UnsavedTexts } from "./text-owner.ts";
import { type CreateAct, isCreate, type Tree } from "./tree-acts.ts";

export type CreateChapterAct = Extract<CreateAct, { kind: "create-chapter" }>;

/** The press that shows a new Chapter. `start` is its caret with the focus of that time, or none when the author went to a field. */
export interface NewChapterPress { readonly act: CreateChapterAct; readonly start: EditorSelection | undefined }
export function pressNewChapter(act: CreateChapterAct, toField: boolean): NewChapterPress {
  if (toField) return { act, start: undefined };
  const start: EditorSelection = { anchor: 1, head: 1 };
  chooseJump(start);
  return { act, start };
}

/**
 * A Chapter that the author made, on the page from the press to the open of its Editor Session (#2676). Its letters go
 * into the owner of the unsaved text at once, so the open sends them as each other text.
 */
export interface NewChapter extends ArrivalSink {
  readonly chapterId: string;
  readonly title: string;
  readonly history: ChapterEditHistory;
  readonly start: EditorSelection | undefined;
  /** What its editor gives, and the caret for its next editor. */
  readonly controls: { current: HistoryControls | null };
  readonly keptCaret: { current: KeptCaret | undefined };
  blocks(): readonly ManuscriptParagraph[];
  /** True when its text is not the empty one of the Server, or during a composition. */
  hasInput(): boolean;
  composing(): boolean;
  /** Why it takes no more input: the page does not have the text of its editor. */
  failure(): string | undefined;
  /** The page shows it. The returned function ends that. */
  shows(): (end: MadeEnd) => void;
  subscribe(listener: () => void): () => void;
  version(): number;
}

function createNewChapter({ act, start }: NewChapterPress, texts: UnsavedTexts, histories: ChapterHistories): NewChapter {
  const { target: chapterId, title } = act;
  const history = histories.of(chapterId);
  // The text that the Server gives a new Chapter.
  const blocks: readonly ManuscriptParagraph[] = [{ manuscript_block_id: act.firstBlockId, text: "" }];
  let composed: readonly ManuscriptParagraph[] | undefined;
  let composing = false;
  let failure: string | undefined;
  let version = 0;
  let work: ((end: WorkEnd) => void) | undefined;
  const listeners = new Set<() => void>();
  const text = () => texts.snapshot().made.at(-1)?.after as readonly ManuscriptParagraph[] | undefined ?? blocks;
  const hasLetters = () => !paragraphsEqual(text(), blocks);
  const changed = () => {
    if (hasLetters()) work ??= histories.waiting.shownWork?.start();
    else {
      work?.("gone");
      work = undefined;
    }
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  return {
    chapterId, title, history: history.edits, start, controls: { current: null }, keptCaret: { current: undefined },
    accepts: () => failure === undefined,
    canAcceptInput: () => false,
    abandonUndo: () => false,
    select() {},
    focus() {},
    capture(edit, _origin, mark) {
      composed = undefined;
      if (texts.join(edit, { mark, into: chapterId }) === undefined) failure = "The page does not have the text of the new Chapter";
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
    blocks: () => composed ?? text(),
    hasInput: () => composing || hasLetters(),
    composing: () => composing,
    failure: () => failure,
    shows() {
      const over = texts.makes({ chapterId, blocks, history });
      return (end) => {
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
const createOf = (entries: ReturnType<AuthorQueue["snapshot"]>["entries"], id: string) =>
  entries.some((entry) => !isDecision(entry) && isCreate(entry.act) && entry.act.target === id);
const hasChapter = (tree: Tree | undefined, id: string) =>
  tree?.volumes.some((volume) => volume.chapters.some((chapter) => chapter.chapter_id === id)) === true;

/** The new Chapter of the page. One for the two views of a Project, because a command can change the view during the wait. */
export interface NewChapters {
  readonly shown: NewChapter | undefined;
  /** True when the Server has it and the page still wants it, so its Editor Session can open. */
  readonly opens: boolean;
  /** The same for a step that runs between two draws. */
  now(): NewChapter | undefined;
  show(press: NewChapterPress): void;
  /** `deleted`: the Server does not have the Chapter now. */
  leave(end?: "left" | "deleted"): void;
}

/**
 * The new Chapter shows until the page opens it or leaves it, until another tab edits the Project, or until the tree with the
 * acts of the author does not have it: the Server refused its create, or the author deleted it. Nothing ends it during a
 * composition, because the browser would drop that text.
 */
export function useNewChapters({ queue, texts, histories, openChapterId, edits }: { queue: AuthorQueue; texts: UnsavedTexts | undefined;
  histories: ChapterHistories; openChapterId: string | undefined; edits: boolean }): NewChapters {
  const { confirmed, entries } = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const [given, setGiven] = useState<NewChapter>();
  const left = useRef<{ chapter: NewChapter; end: MadeEnd }>(undefined);
  /** The new Chapter that the Server had. */
  const applied = useRef<string>(undefined);
  useSyncExternalStore(given?.subscribe ?? noChanges, () => given?.version());
  const wanted = given !== undefined && edits && left.current?.chapter !== given
    && confirmed !== undefined && hasChapter(shownWith(confirmed, entries), given.chapterId);
  const shown = given?.chapterId !== openChapterId && (wanted || given?.composing() === true) ? given : undefined;
  if (shown !== given) setGiven(undefined);
  const now = useRef(shown);
  now.current = shown;
  const endOf = (chapter: NewChapter): MadeEnd => {
    if (left.current?.chapter === chapter) return left.current.end;
    const { confirmed: tree, entries: open } = queue.snapshot();
    const wasThere = applied.current === chapter.chapterId || hasChapter(tree, chapter.chapterId);
    if (tree !== undefined && hasChapter(shownWith(tree, open), chapter.chapterId)) return "left";
    return wasThere || createOf(open, chapter.chapterId) ? "deleted" : "refused";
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
  return { shown, now: () => now.current,
    opens: wanted && hasChapter(confirmed, given.chapterId) && !createOf(entries, given.chapterId),
    show(press) {
      if (texts === undefined) return;
      now.current = createNewChapter(press, texts, histories);
      setGiven(now.current);
    },
    leave(end = "left") {
      const { current: chapter } = now;
      if (chapter === undefined) return;
      histories.waiting.goTo(chapter.chapterId, openChapterId);
      left.current = { chapter, end };
      if (chapter.composing()) return;
      now.current = undefined;
      setGiven(undefined);
    } };
}

/** The state line while a new Chapter shows. */
export const saveStateWith = <State extends string>(chapter: NewChapter | undefined, state: State): State | "needs_attention" =>
  chapter?.failure() === undefined ? state : "needs_attention";

/** The editor of a new Chapter. ⌘Z takes a letter back at once, but not while an act after the create waits. */
export const newChapterView = (chapter: NewChapter, queue: AuthorQueue): ArrivingView => ({
  key: `new:${chapter.chapterId}`, blocks: chapter.blocks(), editable: chapter.failure() === undefined, input: chapter,
  initialSelection: chapter.start, keptCaret: chapter.keptCaret, controls: chapter.controls, history: chapter.history, commandRuns: () => {
    const last = queue.snapshot().entries.at(-1);
    return last !== undefined && (isDecision(last) || !isCreate(last.act) || last.act.target !== chapter.chapterId);
  } });
