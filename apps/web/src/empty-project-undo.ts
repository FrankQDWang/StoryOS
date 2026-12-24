import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ControlledProjectState } from "./editor-types.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { HistoryControls } from "./manuscript-more.tsx";
import { fieldsOf } from "./project-fields.ts";
import type { TreeChange, TreeChanges } from "./tree-change.ts";
import { pageUndoKey, workspaceCovered } from "./undo-key.ts";
import { AUTHOR_UNDO_UNAVAILABLE_MESSAGES, AUTHOR_UNDO_UNCHANGED_MESSAGE } from "./undo-sentences.ts";
import { undoOwnedTreeAction } from "./undo-tree-action.ts";

/** Reads the Project after an Undo, and shows what the read gave. */
export interface ProjectOpen {
  read: () => Promise<ControlledProjectState>;
  show: (state: ControlledProjectState) => void;
}

/**
 * The Author Undo of a Project with no Chapter: the key, the ⋯, and the sentence of an Undo that changed nothing. It
 * takes back only commands of the tree, and these have no redo. As in the editor, each press counts, so a press waits
 * for the command before it (ADR 0152). When a Chapter opens, this view ends with its waiting presses.
 */
export function useEmptyProjectUndo({ projectId, opened, changes, open, baseUrl, fetchImpl, cryptoImpl }: {
  projectId: string;
  /** The tree of the last open. It has the Author Undo Frontier. */
  opened: GetManuscriptTreeResponse;
  changes: TreeChanges<GetManuscriptTreeResponse>;
  open: ProjectOpen;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
}) {
  const [sentence, setSentence] = useState<string>();
  const [, setRuns] = useState(false);
  const runs = useRef(false);
  const presses = useRef(0);
  const live = useRef(false);
  const run = (now: boolean) => { runs.current = now; setRuns(now); };
  const undo = async (frontier: string) => {
    run(true);
    setSentence(undefined);
    let told: string | undefined;
    let answered = true;
    try {
      const { effect } = await undoOwnedTreeAction({ baseUrl, fetchImpl, cryptoImpl, projectId, frontier });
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
    if (!live.current) return;
    const next = await open.read();
    if (!live.current) return;
    // With no answer and no read, the network is away, and the page keeps its tree.
    const read = answered || fieldsOf(next) !== undefined;
    if (read) flushSync(() => { open.show(next); });
    if (!live.current) return;
    // A lost answer can be of an Undo that the Server did. The read then has another frontier.
    if (told !== undefined && (answered || !read || latestFrontier.current === frontier)) {
      presses.current = 0;
      setSentence(told);
    }
    run(false);
  };
  const latestFrontier = useRef<string | null | undefined>(undefined);
  const frontier = opened.author_undo_frontier_sequence;
  const waits = () => runs.current || changes.waits();
  // Each end of a command shows the view again, so a waiting press goes then.
  useLayoutEffect(() => {
    latestFrontier.current = frontier;
    if (presses.current === 0 || waits()) return;
    presses.current -= 1;
    if (frontier != null) void undo(frontier);
    else presses.current = 0;
  });
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const [, showPress] = useState(0);
  const press = (move: "undo" | "redo") => {
    if (move === "undo") presses.current += 1;
    else presses.current = Math.max(0, presses.current - 1);
    showPress((count) => count + 1);
  };
  const controls = useRef<HistoryControls>(null);
  useImperativeHandle(controls, () => ({
    can: (move) => move === "undo" && !waits() && presses.current === 0 && frontier != null,
    run: press,
  }));
  const pressed = useEffectEvent((event: KeyboardEvent) => {
    const key = pageUndoKey(event);
    if (key === undefined) return;
    event.preventDefault();
    // A held key does no Author Undo, as in the editor.
    if (!event.repeat && !workspaceCovered()) press(key);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { pressed(event); };
    document.addEventListener("keydown", listener);
    return () => { document.removeEventListener("keydown", listener); };
  }, []);
  return {
    sentence,
    controls,
    /** The changes of the tree. During an Undo they wait, as during another change of the tree (ADR 0123). */
    changes: { ...changes, waits,
      begin: (change: TreeChange) => {
        if (runs.current) return undefined;
        setSentence(undefined);
        return changes.begin(change);
      } },
  };
}
