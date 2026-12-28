import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import type { ControlledProjectState } from "./editor-types.ts";
import type { HeldPresses } from "./held-presses.ts";
import { editsProject, onProjectEdit, waitToEdit } from "./project-edit-lock.ts";
import { closeUnsavedTexts } from "./unsaved-texts.ts";

/** What the view of the open Project does when the lock changes. A view with no Chapter gives no `ends`. */
export interface ProjectEditView {
  /** Ends the work of the view. False when the page is the one place of an input of the author, so the view stays. */
  ends?: (() => Promise<boolean>) | undefined;
  /** Reads what a read-only view shows again, in the place of an open of the Project. */
  readAgain?: (() => void) | undefined;
}

/** Another tab of this browser edits the Project of a state. */
export const inOtherTab = (state: ControlledProjectState): boolean => state.kind === "project-ready"
  ? state.editor.kind === "editor-in-other-tab" : state.kind === "empty-project-ready" && state.readOnly === true;

/**
 * Lets the page follow the lock of its Project (ADR 0166), with a Chapter and with none. `edits` is false from the moment
 * of the loss, so each control of an act is disabled then. After the loss, and after this tab gets the lock, the view ends
 * its work and the Project opens again. While the author is at a read-only page, it waits for the lock, and it reads the
 * Project again at each return to the front. So no tab that the author does not see gets the edit.
 */
export function useProjectEdit({ current, presses, rests, open, show }: {
  current: ControlledProjectState;
  presses: HeldPresses;
  /** The end of a composition that the view does not know. */
  rests: () => Promise<void>;
  open: (projectId: string) => Promise<ControlledProjectState>;
  show: (state: ControlledProjectState) => void;
}): { edits: boolean; view: ProjectEditView } {
  const projectId = "project" in current ? current.project.project.project_id : undefined;
  const readOnly = inOtherTab(current);
  const edits = useSyncExternalStore(onProjectEdit, () => projectId === undefined || editsProject(projectId));
  const [view] = useState<ProjectEditView>(() => ({}));
  const opens = useRef(false);
  const follow = useEffectEvent(async (id: string) => {
    if (opens.current) return;
    opens.current = true;
    await rests();
    const ended = await (view.ends ?? closeUnsavedTexts)();
    // The Undo of a press that waited is an act of before the loss, and this tab sends it no more.
    presses.end("told");
    if (ended !== false) {
      let next = await open(id);
      // The lock can change again during the open.
      while ("project" in next && inOtherTab(next) === editsProject(id)) next = await open(id);
      show(next);
    }
    opens.current = false;
  });
  useEffect(() => { if (projectId !== undefined && edits === readOnly) void follow(projectId); }, [projectId, edits, readOnly]);
  const readAgain = useEffectEvent((id: string) => {
    if (opens.current) return;
    if (view.readAgain !== undefined) view.readAgain();
    else void open(id).then((next) => { if ("project" in next && !opens.current) show(next); });
  });
  useEffect(() => {
    if (projectId === undefined || edits) return undefined;
    let endWait = document.hasFocus() ? waitToEdit(projectId) : undefined;
    // The two events of one return to the front read one time.
    const front = () => {
      if (endWait !== undefined) return;
      endWait = waitToEdit(projectId);
      readAgain(projectId);
    };
    const leave = () => { endWait?.(); endWait = undefined; };
    const turn = () => { if (document.visibilityState === "visible") front(); else leave(); };
    document.addEventListener("visibilitychange", turn);
    window.addEventListener("focus", front);
    window.addEventListener("blur", leave);
    return () => {
      leave();
      document.removeEventListener("visibilitychange", turn);
      window.removeEventListener("focus", front);
      window.removeEventListener("blur", leave);
    };
  }, [projectId, edits]);
  return { edits, view };
}
