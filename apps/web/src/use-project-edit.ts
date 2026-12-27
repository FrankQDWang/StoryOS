import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import type { ControlledProjectState } from "./editor-types.ts";
import type { HeldPresses } from "./held-presses.ts";
import { editsProject, leaveEdit, onProjectEdit } from "./project-edit-lock.ts";

/** What the view of the open Project does when the lock changes. A view with no Chapter gives nothing. */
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
 * its work and the Project opens again. A read-only page reads the Project again at each return to the front.
 */
export function useProjectEdit({ current, presses, open, show }: {
  current: ControlledProjectState;
  presses: HeldPresses;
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
    const ended = await view.ends?.();
    // The Undo of a press that waited is an act of before the loss, and this tab sends it no more.
    presses.end("told");
    if (ended !== false) {
      let next = await open(id);
      // The lock can change again during the open.
      while ("project" in next && inOtherTab(next) === editsProject(id)) next = await open(id);
      if (!("project" in next)) leaveEdit(id);
      show(next);
    }
    opens.current = false;
  });
  useEffect(() => { if (projectId !== undefined && edits === readOnly) void follow(projectId); }, [projectId, edits, readOnly]);
  const readAgain = useEffectEvent((id: string) => {
    if (view.readAgain !== undefined) view.readAgain();
    else void open(id).then((next) => { if ("project" in next && !opens.current) show(next); });
  });
  useEffect(() => {
    if (projectId === undefined || !readOnly) return undefined;
    const front = () => { if (document.visibilityState === "visible") readAgain(projectId); };
    document.addEventListener("visibilitychange", front);
    return () => { document.removeEventListener("visibilitychange", front); };
  }, [projectId, readOnly]);
  return { edits, view };
}
