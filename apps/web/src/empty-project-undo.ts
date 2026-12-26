import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ActEnd } from "./author-queue.ts";
import type { ControlledProjectState } from "./editor-types.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { HeldPresses } from "./held-presses.ts";
import type { HistoryControls } from "./manuscript-more.tsx";
import { fieldsOf } from "./project-fields.ts";
import type { NewTreeItem, TreeChange, TreeChangeEnd, TreeChanges } from "./tree-change.ts";
import { pageUndoKey, workspaceCovered } from "./undo-key.ts";
import { AUTHOR_UNDO_UNAVAILABLE_MESSAGES, AUTHOR_UNDO_UNCHANGED_MESSAGE } from "./undo-sentences.ts";
import { undoOwnedTreeAction } from "./undo-tree-action.ts";

/** Reads the Project after an Undo, and shows what the read gave. */
export interface ProjectOpen {
  read: () => Promise<ControlledProjectState>;
  /** `pressed` had the focus at the press. */
  show: (state: ControlledProjectState, pressed: Element | null) => void;
}

/**
 * The Author Undo of a Project with no Chapter: the key, the ⋯, and the sentence of the view. It takes back only
 * commands of the tree, and these have no redo. Each press counts, as in the editor (ADR 0152): it waits for an Undo or
 * a command of the tree that runs. During an Undo the view takes no command of the tree. When a Chapter opens, its editor
 * goes on with the presses that wait.
 */
export function useEmptyProjectUndo({ projectId, opened, changes, open, waiting, baseUrl, fetchImpl, cryptoImpl }: {
  projectId: string;
  /** The tree of the last open. It has the Author Undo Frontier. */
  opened: GetManuscriptTreeResponse;
  changes: TreeChanges<GetManuscriptTreeResponse>;
  open: ProjectOpen;
  waiting: HeldPresses;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
}) {
  const [sentence, setSentence] = useState<string>();
  // The tree reads the ref at each render, and the state gives it that render.
  const [, setRuns] = useState(false);
  const runs = useRef(false);
  const live = useRef(false);
  const frontier = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => { frontier.current = opened.author_undo_frontier_sequence; });
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useLayoutEffect(() => {
    const tell = () => { setSentence(AUTHOR_UNDO_UNCHANGED_MESSAGE); };
    waiting.tell = tell;
    return () => { if (waiting.tell === tell) waiting.tell = undefined; };
  }, [waiting]);
  /** One Undo and the read after it. Gives the sentence of an Undo that changed nothing. */
  const undoOne = async (source: string, pressed: Element | null): Promise<string | undefined> => {
    let told: string | undefined;
    let answered = true;
    try {
      const { effect } = await undoOwnedTreeAction({ baseUrl, fetchImpl, cryptoImpl, projectId, frontier: source,
        isLive: () => live.current });
      // The latest action can be no command of the tree, for example a late save of another tab (#2606). Each later
      // press has the same answer, so the sentence is the one of an action with no way back.
      if (effect.kind === "conflicted" && effect.reason === "wrong_target_head") {
        told = AUTHOR_UNDO_UNAVAILABLE_MESSAGES.barrier;
      } else if (effect.kind !== "compensated") {
        told = effect.kind === "unavailable" ? AUTHOR_UNDO_UNAVAILABLE_MESSAGES[effect.reason]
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
    // Another frontier after a lost answer can be this Undo or a command of another tab, so no waiting press goes on,
    // also not in the view that shows now.
    if (!answered) waiting.end();
    if (read) flushSync(() => { open.show(next, pressed); });
    return answered || !read || frontier.current === source ? told : undefined;
  };
  const undo = async () => {
    runs.current = true;
    setRuns(true);
    setSentence(undefined);
    for (let press = waiting.next; press !== undefined && frontier.current != null; press = waiting.next) {
      waiting.take();
      if (press.move === "redo") continue;
      const told = await undoOne(frontier.current, press.pressed);
      press.work?.(told === undefined && live.current ? "saved" : "not_saved");
      if (!live.current) return;
      if (told !== undefined) {
        setSentence(told);
        waiting.end("told");
      }
    }
    waiting.end("told");
    runs.current = false;
    setRuns(false);
  };
  // A new row that waits for its command goes before a press, also when that command ended and the row is not sent yet.
  const rests = () => !runs.current && !changes.waits() && changes.newRows.length === 0;
  const ready = () => rests() && opened.author_undo_frontier_sequence != null;
  const press = (move: "undo" | "redo", pressed: Element | null) => {
    if (move === "redo" && !waiting.undoWaits) return;
    waiting.hold({ move, pressed });
    doWaiting();
  };
  const doWaiting = () => {
    if (waiting.next === undefined || !rests()) return;
    if (ready()) void undo();
    else waiting.end("told");
  };
  useEffect(doWaiting);
  const controls = useRef<HistoryControls>(null);
  useImperativeHandle(controls, () => ({ can: (move) => move === "redo" ? waiting.undoWaits : !rests() || ready(), run: press }));
  const pressed = useEffectEvent((event: KeyboardEvent) => {
    const key = pageUndoKey(event);
    if (key === undefined) return;
    event.preventDefault();
    // A held key does no Author Undo, as in the editor.
    if (!event.repeat && !workspaceCovered()) press(key, document.activeElement);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { pressed(event); };
    document.addEventListener("keydown", listener);
    return () => { document.removeEventListener("keydown", listener); };
  }, []);
  const refuses = () => runs.current;
  return {
    /** The sentence of the last Undo or of the last command of the tree. The next one of the two ends it. */
    sentence,
    tell: setSentence,
    controls,
    /** The changes of the tree. During an Undo the view takes none, held or sent. */
    changes: { ...changes, refuses, waits: () => refuses() || changes.waits(),
      begin: (change: TreeChange) => {
        if (refuses()) return undefined;
        // The start of a row that waited is no new act of the author.
        if (!("key" in change) || !changes.newRows.some((row) => row.key === change.key)) setSentence(undefined);
        const begun = changes.begin(change);
        let applied = false;
        return begun === undefined ? undefined : { ...begun,
          applied: (...options: Parameters<TreeChangeEnd["applied"]>) => {
            applied = true;
            begun.applied(...options);
          },
          // The Server refused the command, so a press that waited for it has nothing to take back.
          end: (told?: "told") => {
            if (!applied) waiting.end(told);
            begun.end(told);
          } };
      },
      renameChapter: (rename: Parameters<TreeChanges["renameChapter"]>[0], ended: (end: ActEnd) => void) => {
        setSentence(undefined);
        return changes.renameChapter(rename, (end) => {
          if (end.kind !== "applied") waiting.end();
          ended(end);
        });
      },
      // A press that waits goes before a later command, and the page has no tree for that command.
      shows: (item: NewTreeItem) => {
        waiting.end();
        return changes.shows(item);
      } },
  };
}
