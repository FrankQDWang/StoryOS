import { createContext, useContext, useState } from "react";

import { editHere } from "./project-edit-lock.ts";

/** True in a tab that shows a Project while another tab edits it (ADR 0166): each control of an act is disabled. */
export const ReadOnlyTab = createContext(false);

export const useReadOnlyTab = (): boolean => useContext(ReadOnlyTab);

/** The line above the title of a read-only tab, with the button that takes the edit. */
export function ReadOnlyLine({ projectId }: { projectId: string }) {
  const [asks, setAsks] = useState(false);
  return <p className="read-only-line" data-read-only-line="">这个项目正在另一个标签页中编辑。
    <button type="button" data-edit-here="" disabled={asks} onClick={() => {
      setAsks(true);
      void editHere(projectId).then((edits) => { if (!edits) setAsks(false); });
    }}>在这里编辑</button></p>;
}
