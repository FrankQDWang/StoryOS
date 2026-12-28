import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { getManuscriptTree, type GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type AuthorQueue, isCommand, type UndoEntry, undosOf } from "./author-queue.ts";
import { sendAuthorUndo } from "./author-undo.ts";
import type { ControlledProjectState } from "./editor-types.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { HistoryControls } from "./manuscript-more.tsx";
import { fieldsOf } from "./project-fields.ts";
import { editsProject } from "./project-edit-lock.ts";
import type { TreeChanges } from "./tree-change.ts";
import { pageUndoKey, workspaceCovered } from "./undo-key.ts";
import type { UndoPresses } from "./undo-presses.ts";
import { AUTHOR_UNDO_UNAVAILABLE_MESSAGES, AUTHOR_UNDO_UNCHANGED_MESSAGE } from "./undo-sentences.ts";
import { useUndoing } from "./use-author-undo.ts";

/** Reads the Project after an Undo, and shows what the read gave. */
export interface ProjectOpen {
  read: () => Promise<ControlledProjectState>;
  /** `pressed` had the focus at the press. */
  show: (state: ControlledProjectState, pressed: Element | null) => Promise<unknown>;
}

/**
 * The Author Undo of a Project with no Chapter: the key, the ⋯, and the sentence of the view. It takes back only
 * commands of the tree, and these have no redo. Each press is an entry of the queue, as in the editor. During an Undo the
 * view takes no command of the tree. When a Chapter opens, its editor goes on with the entries that wait.
 */
export function useEmptyProjectUndo({ projectId, opened, changes, open, presses, covered, authorQueue, baseUrl, fetchImpl, cryptoImpl }: {
  projectId: string;
  /** The tree of the last open. It has the Author Undo Frontier. */
  opened: GetManuscriptTreeResponse;
  changes: TreeChanges<GetManuscriptTreeResponse>;
  open: ProjectOpen;
  presses: UndoPresses;
  /** A new Chapter shows, and its editor takes the key. */
  covered: boolean;
  authorQueue: AuthorQueue;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
}) {
  const [sentence, setSentence] = useState<string>();
  const undos = undosOf(useSyncExternalStore(authorQueue.subscribe, authorQueue.snapshot).entries);
  const live = useRef(false);
  const frontier = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => { frontier.current = opened.author_undo_frontier_sequence; });
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  /** One Undo and the read after it. Gives the sentence of an Undo that changed nothing. */
  const undoOne = async (source: string, pressed: Element | null): Promise<string | undefined> => {
    let told: string | undefined;
    let answered = true;
    try {
      const end = await sendAuthorUndo({ baseUrl, fetchImpl, cryptoImpl, projectId, frontier: source,
        isGone: () => !live.current, finish: async ({ effect }) => effect,
        readFrontier: async (limited) => (await getManuscriptTree({ baseUrl, projectId, fetchImpl: limited })).author_undo_frontier_sequence });
      const effect = "failure" in end ? undefined : end.result;
      answered = effect !== undefined;
      // The latest action can be no command of the tree, for example a late save of another tab (#2606). Each later
      // press has the same answer, so the sentence is the one of an action with no way back.
      if (effect?.kind === "conflicted" && effect.reason === "wrong_target_head") {
        told = AUTHOR_UNDO_UNAVAILABLE_MESSAGES.barrier;
      } else if (effect?.kind !== "compensated") {
        told = effect?.kind === "unavailable" ? AUTHOR_UNDO_UNAVAILABLE_MESSAGES[effect.reason]
          : AUTHOR_UNDO_UNCHANGED_MESSAGE;
      }
    } catch (error) {
      answered = false;
      told = historicalAcknowledgementUnavailable(error) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : AUTHOR_UNDO_UNCHANGED_MESSAGE;
    }
    if (!live.current) return undefined;
    const next = await open.read();
    if (!live.current) return undefined;
    // With no answer and no read, the network is away, and the page keeps its tree.
    const read = answered || fieldsOf(next) !== undefined;
    // Another frontier after a lost answer can be this Undo or a command of another tab, so no later press goes on.
    const ends = !answered && undosOf(authorQueue.snapshot().entries).length > 1;
    if (ends) authorQueue.dropUndos();
    if (read) await open.show(next, pressed);
    return answered || !read || ends || frontier.current === source ? told : undefined;
  };
  const run = async ({ key, pressed }: UndoEntry) => {
    const { current: source } = frontier;
    if (source == null) {
      authorQueue.dropUndo(key, "gone");
      return;
    }
    authorQueue.changeUndo(key, { out: true, closes: false });
    const told = await undoOne(source, pressed);
    if (told !== undefined) {
      setSentence(told);
      authorQueue.dropUndos();
    }
    authorQueue.dropUndo(key, told === undefined && live.current ? "saved" : "not_saved", true);
  };
  useLayoutEffect(() => authorQueue.undoing(run));
  const waits = () => undosOf(authorQueue.snapshot().entries).length > 0;
  const press = (move: "undo" | "redo", pressed: Element | null) => {
    if (!editsProject(projectId)) return;
    const { entries } = authorQueue.snapshot();
    const last = undosOf(entries).at(-1);
    if (move === "redo") {
      if (last !== undefined && last === entries.at(-1) && last.out !== true) authorQueue.dropUndo(last.key, "gone");
      return;
    }
    if (entries.length === 0 && frontier.current == null) return;
    setSentence(undefined);
    // The entry of a command that waits, so the press ends when that one fails.
    const of = entries.filter(isCommand).filter(({ key }) => !undosOf(entries).some((undo) => undo.of === key)).at(-1);
    authorQueue.undo({ of: of?.key, chapterId: undefined, closes: false, pressed, ended: presses.shownWork?.start() ?? (() => {}) });
  };
  useEffect(() => {
    if (covered) return;
    for (let move = presses.take(); move !== undefined; move = presses.take()) press(move, null);
  });
  const controls = useRef<HistoryControls>(null);
  useImperativeHandle(controls, () => ({ run: press, can: (move) => move === "redo" ? waits()
    : authorQueue.snapshot().entries.length > 0 || opened.author_undo_frontier_sequence != null }));
  const pressed = useEffectEvent((event: KeyboardEvent) => {
    const key = pageUndoKey(event);
    if (key === undefined || covered) return;
    event.preventDefault();
    // A held key does no Author Undo, as in the editor.
    if (!event.repeat && !workspaceCovered()) press(key, document.activeElement);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { pressed(event); };
    document.addEventListener("keydown", listener);
    return () => { document.removeEventListener("keydown", listener); };
  }, []);
  const refuses = () => waits() || changes.refuses();
  return {
    /** The sentence of the last Undo or of the last command of the tree. The next one of the two ends it. */
    sentence,
    tell: setSentence,
    controls,
    undoing: useUndoing(presses, undos),
    /** The changes of the tree. During an Undo the view takes none, held or sent. */
    changes: { ...changes, refuses, waits: () => waits() || changes.waits(),
      add: (...press: Parameters<TreeChanges["add"]>) => {
        if (refuses() || !changes.add(...press)) return false;
        setSentence(undefined);
        return true;
      } },
  };
}
