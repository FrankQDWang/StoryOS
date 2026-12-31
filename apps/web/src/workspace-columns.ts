import { useState } from "react";

import type { Side } from "./column-widths.ts";

type Columns = Readonly<Record<Side, boolean>>;

/**
 * What shows beside the manuscript. A column that is not open is a rail with its button. In the focus mode it does not
 * show, and it has no rail.
 */
export type OpenColumns = Columns & { readonly focusMode?: boolean };

export interface WorkspaceColumns {
  open: OpenColumns;
  show: (side: Side) => void;
  toggle: (side: Side) => void;
  /** Goes into the focus mode, or out of it. */
  toggleFocusMode: () => void;
  /** The search of the tree closed. In the focus mode, the tree that opened for it goes away. */
  searchCloses: () => void;
}

/** The columns of the usual view, and the ones of the focus mode while it is on. */
type State = { project: string | undefined; usual: Columns; focus?: Columns };

const HIDDEN: Columns = { tree: false, assistant: false };
const start = (project: string | undefined): State => ({ project, usual: { tree: true, assistant: true } });

const withColumn = (state: State, side: Side, open: (now: boolean) => boolean): State => {
  const changed = (columns: Columns): Columns => ({ ...columns, [side]: open(columns[side]) });
  return state.focus === undefined ? { ...state, usual: changed(state.usual) } : { ...state, focus: changed(state.focus) };
};

/** The tree goes back to its usual state. The assistant is open when it was open before or is open now. */
const leaveFocusMode = ({ project, usual, focus }: State): State =>
  ({ project, usual: { ...usual, assistant: usual.assistant || focus?.assistant === true } });

/**
 * The one owner of what shows beside the manuscript. A page load, and the open of another Project, give the usual view
 * with the two columns open.
 */
export function useWorkspaceColumns(project?: string): WorkspaceColumns {
  const [state, setState] = useState(() => start(project));
  const now = state.project === project ? state : start(project);
  if (now !== state) setState(now);
  const [acts] = useState(() => ({
    show: (side: Side) => { setState((latest) => withColumn(latest, side, () => true)); },
    toggle: (side: Side) => { setState((latest) => withColumn(latest, side, (open) => !open)); },
    toggleFocusMode: () => {
      setState((latest) => latest.focus === undefined ? { ...latest, focus: HIDDEN } : leaveFocusMode(latest));
    },
    searchCloses: () => {
      setState((latest) => latest.focus === undefined ? latest : withColumn(latest, "tree", () => false));
    },
  }));
  return { open: { ...now.focus ?? now.usual, focusMode: now.focus !== undefined }, ...acts };
}
