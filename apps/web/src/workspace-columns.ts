import { useState } from "react";

import type { Side } from "./column-widths.ts";

/** What shows beside the manuscript. A column that is not open is a rail with its button. */
export type OpenColumns = Readonly<Record<Side, boolean>>;

export interface WorkspaceColumns {
  open: OpenColumns;
  show: (side: Side) => void;
  toggle: (side: Side) => void;
}

/** The one owner of what shows beside the manuscript. A page load opens the two columns. */
export function useWorkspaceColumns(): WorkspaceColumns {
  const [open, setOpen] = useState<OpenColumns>({ tree: true, assistant: true });
  const [acts] = useState(() => ({
    show: (side: Side) => { setOpen((now) => now[side] ? now : { ...now, [side]: true }); },
    toggle: (side: Side) => { setOpen((now) => ({ ...now, [side]: !now[side] })); },
  }));
  return { open, ...acts };
}
