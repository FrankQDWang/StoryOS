import { useState } from "react";

import { useReadOnlyTab } from "./read-only-line.tsx";
import { relativeTime } from "./relative-time.ts";
import { deletedTitle, type Tree } from "./tree-acts.ts";
import type { TreeChanges } from "./tree-change.ts";
import { FoldSymbol } from "./ui-symbols.tsx";
import { FootStatus, UndoFoot } from "./undo-foot.tsx";

type Chapters = NonNullable<Tree["deleted"]>["chapters"];

/** 最近删除 at the end of the tree: each deleted Chapter of the Project, the latest delete first. */
export function RecentlyDeleted({ chapters, changes }: { chapters: Chapters; changes: Pick<TreeChanges, "add"> }) {
  const readOnly = useReadOnlyTab();
  const [open, setOpen] = useState(false);
  const now = new Date();
  if (chapters.length === 0) return null;
  return (
    <li className="recently-deleted" data-recently-deleted="">
      <button type="button" data-recently-deleted-expand="" aria-expanded={open} onClick={() => { setOpen(!open); }}>
        <FoldSymbol />最近删除 · {chapters.length}
      </button>
      {!open ? null : <ul>
        {chapters.map(({ chapter_id: id, title, character_count: count, deleted_at: time }) => (
          <li key={id} data-deleted-chapter={id}>
            <span title={title}>{title}</span>
            {/* The next row comes under the pointer, so the second click of a double click restores nothing. */}
            {readOnly ? null : <button type="button" className="undo-button" data-restore-chapter={id}
              onClick={(event) => { if (event.detail < 2) changes.add({ kind: "restore", item: "chapter", target: id }, () => {}); }}>恢复</button>}
            {/* The Server gives the count and the time with the tree read after the delete. */}
            <small>{count === "" ? null : `${count} 字 · `}{time === "" ? relativeTime(now, now)
              : <time dateTime={time}>{relativeTime(new Date(time), now)}</time>}</small>
          </li>
        ))}
      </ul>}
    </li>
  );
}

/** The row below the tree directly after a delete of the author, with 撤销. */
export function LastDelete({ tree, changes, hidden }: { tree: Tree; changes: Pick<TreeChanges, "add" | "lastDelete">; hidden: boolean }) {
  const readOnly = useReadOnlyTab();
  const { lastDelete } = changes;
  const title = readOnly || hidden || lastDelete === undefined ? undefined : deletedTitle(tree, lastDelete);
  return <>
    <FootStatus marks={{ "data-last-delete-status": "" }}>{title === undefined ? null : `已删除“${title}”。`}</FootStatus>
    {title === undefined ? null : <UndoFoot marks={{ "data-last-delete": lastDelete!.target }} undoMark="data-undo-delete"
      onUndo={() => { changes.add({ kind: "restore", ...lastDelete! }, () => {}); }}>
      已删除“<span title={title}>{title}</span>”。
    </UndoFoot>}
  </>;
}
