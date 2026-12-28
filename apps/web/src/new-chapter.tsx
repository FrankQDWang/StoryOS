import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { ArrivalSink, EditorSelection } from "./arrival-input.ts";
import { type AuthorQueue, isDecision } from "./author-queue.ts";
import type { ArrivingView } from "./block-proposal-display.tsx";
import type { ChapterEditHistory, ChapterHistories } from "./chapter-edit-history.ts";
import { chooseJump } from "./chapter-open-focus.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";
import type { UnsavedTexts } from "./text-owner.ts";
import { type CreateAct, isCreate, type Tree } from "./tree-acts.ts";

export type CreateChapterAct = Extract<CreateAct, { kind: "create-chapter" }>;

/**
 * A Chapter that the author made, on the page from the press to the open of its Editor Session (#2676). Its letters go
 * into the owner of the unsaved text at once, so the open sends them as each other text.
 */
export interface NewChapter extends ArrivalSink {
  readonly chapterId: string;
  readonly title: string;
  readonly history: ChapterEditHistory;
  blocks(): readonly ManuscriptParagraph[];
  /** True when it has a letter, or an open composition. */
  hasInput(): boolean;
  composing(): boolean;
  /** True when it takes no more input: the page does not have the text of its editor. */
  stopped(): boolean;
  /** The caret when its editor has the focus. */
  caret(): EditorSelection | undefined;
  /** The caret that its editor starts with. An editor part that starts again keeps the caret. */
  startsAt(): EditorSelection | undefined;
  /** The page shows it. The returned function ends that, `refused` when the Server never had it. */
  shows(): (refused: boolean) => void;
  subscribe(listener: () => void): () => void;
  version(): number;
}

export function createNewChapter({ act, texts, histories, work }: {
  act: CreateChapterAct; texts: UnsavedTexts; histories: ChapterHistories; work?: Pick<ShownWork, "start"> | undefined }): NewChapter {
  const { target: chapterId, title } = act;
  const history = histories.of(chapterId);
  // The text that the Server gives a new Chapter.
  const blocks: readonly ManuscriptParagraph[] = [{ manuscript_block_id: act.firstBlockId, text: "" }];
  const start: EditorSelection = { anchor: 1, head: 1 };
  chooseJump(start);
  let composed: readonly ManuscriptParagraph[] | undefined;
  let [composing, stopped, focused] = [false, false, false];
  let selected: EditorSelection | undefined;
  let version = 0;
  let ends: ((end: WorkEnd) => void) | undefined;
  const listeners = new Set<() => void>();
  const letters = () => texts.snapshot().made;
  const changed = () => {
    if (letters().length === 0) {
      ends?.("gone");
      ends = undefined;
    } else ends ??= work?.start();
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  return {
    chapterId, title, history: history.edits,
    accepts: () => !stopped,
    canAcceptInput: () => false,
    abandonUndo: () => false,
    capture(edit, _origin, mark) {
      composed = undefined;
      if (texts.join(edit, { mark, into: chapterId }) === undefined) stopped = true;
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
    fail() {
      stopped = true;
      changed();
    },
    select(selection) { selected = selection; },
    focus(value) { focused = value; },
    blocks: () => composed ?? letters().at(-1)?.after as readonly ManuscriptParagraph[] | undefined ?? blocks,
    hasInput: () => composing || letters().length > 0,
    composing: () => composing,
    stopped: () => stopped,
    caret: () => focused ? selected : undefined,
    startsAt: () => focused || selected === undefined ? selected ?? start : undefined,
    shows() {
      const over = texts.makes({ chapterId, blocks, history });
      return (refused) => {
        const end = over(refused) ? "not_saved" : "saved";
        ends?.(end);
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
const hasChapter = (tree: Tree | undefined, id: string) =>
  tree?.volumes.some((volume) => volume.chapters.some((chapter) => chapter.chapter_id === id)) === true;

/**
 * The new Chapter that shows, and the function that shows one. It shows until the page opens it, or until `shown`, the tree
 * with the acts of the author, does not have it: the Server refused its create, or the author deleted it.
 */
export function useNewChapter(queue: AuthorQueue, shown: Tree | undefined, openChapterId?: string) {
  const [given, setGiven] = useState<NewChapter>();
  const now = given !== undefined && given.chapterId !== openChapterId && hasChapter(shown, given.chapterId) ? given : undefined;
  if (now !== given) setGiven(undefined);
  useSyncExternalStore(now?.subscribe ?? noChanges, () => now?.version());
  useLayoutEffect(() => {
    if (now === undefined) return undefined;
    const ends = now.shows();
    return () => {
      const { confirmed, entries } = queue.snapshot();
      const deleted = entries.some((entry) => !isDecision(entry) && entry.act.kind === "delete" && entry.act.target === now.chapterId);
      const refused = !deleted && !hasChapter(confirmed, now.chapterId);
      // The end tells the views, and a view cannot draw in this step.
      queueMicrotask(() => { ends(refused); });
    };
  }, [now, queue]);
  return [now, setGiven] as const;
}

/** The editor of a new Chapter. ⌘Z takes a letter back at once, but not while an act after the create waits. */
export const newChapterView = (chapter: NewChapter, queue: AuthorQueue, readOnly: boolean): ArrivingView => ({
  key: `new:${chapter.chapterId}`, blocks: chapter.blocks(), editable: !readOnly && !chapter.stopped(), input: chapter,
  initialSelection: chapter.startsAt(), history: chapter.history, commandRuns: () => {
    const last = queue.snapshot().entries.at(-1);
    return last !== undefined && (isDecision(last) || !isCreate(last.act) || last.act.target !== chapter.chapterId);
  } });
