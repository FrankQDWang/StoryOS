import { useRef, useState, type ReactNode } from "react";

import { listProjects, type ProjectListItem } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu, type MenuRow } from "./menu.tsx";
import { projectPath } from "./project-address.tsx";
import type { ProjectChange } from "./project-change.ts";
import { DownSymbol, SearchSymbol } from "./ui-symbols.tsx";

const PROJECT_MENU_WIDTH = 232;

/**
 * The top row of the manuscript tree (docs/design/ui-standards.md, "Manuscript tree"): the Project title with its
 * menu, the search symbol, and the place of the plus symbol, which the tree puts there. The search symbol shows the
 * search below the row.
 */
export function TreeTop({ title, search, plusSlot }: {
  title: ReactNode;
  search: ReactNode;
  plusSlot: (slot: HTMLElement | null) => void;
}) {
  const [searching, setSearching] = useState(false);
  return <>
    <div className="tree-top">
      {title}
      <button type="button" className="symbol-button" data-search-toggle="" aria-label="搜索稿件" title="搜索稿件"
        aria-expanded={searching} onClick={() => setSearching(!searching)}><SearchSymbol /></button>
      <span className="tree-top-plus" ref={plusSlot} />
    </div>
    {searching ? search : null}
  </>;
}

/**
 * The title of the open Project and its menu: the Projects that are not archived, 全部项目, and 重命名, which edits
 * the title in its place. The menu shows the open Project at the click, and the other Projects when the list read
 * answers. Another Project and 全部项目 open with a page load, as the address of the Project does.
 */
export function ProjectTitle({ change, projectId, baseUrl, fetchImpl }: {
  change: ProjectChange;
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
}) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [others, setOthers] = useState<readonly ProjectListItem[]>([]);
  const control = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  const read = useRef(0);
  const { failure } = change;
  const busy = change.revision === undefined || change.waits;
  const submit = (typed: string) => {
    // A blank title keeps the form open and sends nothing.
    if (cancelled.current || change.waits || !typed.trim()) return;
    // The form closes at the click, so its blur sends nothing.
    setEditing(false);
    change.rename(typed);
  };
  const openMenu = () => {
    if (open) { setOpen(false); return; }
    setOpen(true);
    setOthers([]);
    const current = ++read.current;
    // A failed read gives a menu with no other Project.
    void listProjects({ baseUrl, fetchImpl }).then((response) => {
      if (current !== read.current) return;
      setOthers(response.projects.filter((item) => item.archived !== true
        && item.project_scope.project_id !== projectId));
    }).catch(() => undefined);
  };
  const projects: MenuRow[] = [
    { key: projectId, label: change.title, checked: true, data: { "data-project-choice": projectId },
      onChoose: () => undefined },
    ...others.map((item) => ({ key: item.project_scope.project_id, label: item.title, checked: false,
      href: projectPath(item.project_scope.project_id),
      data: { "data-project-choice": item.project_scope.project_id }, onChoose: () => undefined })),
  ];
  // A failed rename opens the form again with the typed title.
  const editingOpen = editing || failure?.typed !== undefined;
  return <>
    <div className="project-heading" data-project-id={projectId} aria-busy={change.waits || undefined}>
      {editingOpen ? <form
        data-rename={projectId}
        onSubmit={(event) => {
          event.preventDefault();
          submit(String(new FormData(event.currentTarget).get("rename-title") ?? ""));
        }}
      >
        <input autoFocus={failure?.focus ?? true} name="rename-title" aria-label="项目标题" required
          maxLength={1024} defaultValue={failure?.typed ?? change.title}
          onBlur={(event) => submit(event.currentTarget.value)} onKeyDown={(event) => {
            if (event.key === "Escape" && !change.waits) { cancelled.current = true; setEditing(false); change.dismiss(); }
          }} />
      </form> : <h1><button ref={control} type="button" data-project-menu="" aria-haspopup="menu"
        aria-expanded={open} title={change.title} onClick={openMenu}>
        <span>{change.title}</span><DownSymbol /></button></h1>}
      {open && !editingOpen ? <Menu label="项目" marker="data-project-choices" control={control}
        onClose={() => setOpen(false)}
        place={() => {
          const box = control.current?.getBoundingClientRect();
          return { x: box?.left ?? 0, y: (box?.bottom ?? 0) + 4, width: PROJECT_MENU_WIDTH, edge: "left",
            side: "below" };
        }}
        groups={[{ rows: projects }, { rows: [
          { key: "all", label: "全部项目", href: "/", data: { "data-all-projects": "" }, onChoose: () => undefined },
          { key: "rename", label: "重命名", disabled: busy, opensField: true,
            data: { "data-begin-rename-project": "" },
            onChoose: () => { cancelled.current = false; change.dismiss(); setEditing(true); } },
        ] }]} /> : null}
    </div>
    {failure === undefined ? null : <p data-rename-error="">{failure.sentence}</p>}
  </>;
}
