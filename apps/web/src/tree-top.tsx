import { useRef, useState, type ReactNode } from "react";

import { listProjects, type ProjectListItem } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu, type MenuRow } from "./menu.tsx";
import { projectPath } from "./project-address.tsx";
import type { ProjectChange } from "./project-change.ts";
import type { ManuscriptSearch } from "./manuscript-search.tsx";
import { useProjectRename } from "./project-rename.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { DownSymbol, ProjectsSymbol, RenameSymbol, SearchSymbol } from "./ui-symbols.tsx";

const PROJECT_MENU_WIDTH = 232;

/**
 * The top row of the manuscript tree (docs/design/ui-standards.md, "Manuscript tree"): the Project title with its
 * menu, the search symbol, and the place of the plus symbol, which the tree puts there. While the search is open, its
 * field takes the row. The other parts stay mounted and hidden, so that they keep their state.
 */
export function TreeTop({ title, search, plusSlot }: {
  title: ReactNode;
  search: ManuscriptSearch;
  plusSlot: (slot: HTMLElement | null) => void;
}) {
  return <div className="tree-top" data-searching={search.open ? "" : undefined}>
    {search.field}
    <div className="tree-top-parts" hidden={search.open}>
      {title}
      <SymbolButton ref={search.toggle} name="搜索稿件" data-search-toggle=""
        aria-keyshortcuts="Meta+Shift+F Control+Shift+F" onClick={search.start}><SearchSymbol /></SymbolButton>
      <span className="tree-top-plus" ref={plusSlot} />
    </div>
  </div>;
}

/**
 * The title of the open Project and its menu: the Projects that are not archived, 全部项目, and 重命名, which edits
 * the title in its place. The menu shows the open Project and the last list at the click, and a new list read replaces
 * the list when it answers. Another Project and 全部项目 open with a page load, as the address of the Project does.
 */
export function ProjectTitle({ change, projectId, baseUrl, fetchImpl, leave, leaving }: {
  change: ProjectChange;
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  /**
   * Holds the page load of a link of the menu while a command of the settings card waits, and gives true when it holds
   * it (ADR 0133).
   */
  leave: (href: string) => boolean;
  /** The address of the held page load. Its row keeps the look of the active row, and the menu stays open. */
  leaving: string | undefined;
}) {
  const rename = useProjectRename(change, projectId);
  const [open, setOpen] = useState(false);
  // The form takes the place of the title, and so closes the menu.
  if (open && rename.open) setOpen(false);
  const [others, setOthers] = useState<readonly ProjectListItem[]>([]);
  const control = useRef<HTMLButtonElement>(null);
  const read = useRef(0);
  const busy = change.revision === undefined || change.waits;
  const openMenu = () => {
    if (open) { setOpen(false); return; }
    setOpen(true);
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
      data: { "data-project-choice": item.project_scope.project_id,
        ...leaving === projectPath(item.project_scope.project_id) ? { "data-leave-waits": "" } : {} },
      onChoose: () => undefined })),
  ];
  return <>
    <div className="project-heading" data-project-id={projectId} aria-busy={change.waits || undefined}
      onClickCapture={(event) => {
        // A link to another Project or to 全部项目 waits for the commands of the settings card.
        const link = (event.target as Element).closest<HTMLAnchorElement>("[data-project-choices] a[href]");
        const href = link?.getAttribute("href");
        if (href === null || href === undefined || event.button !== 0 || event.metaKey || event.ctrlKey
          || event.shiftKey || event.altKey) return;
        if (leave(href)) event.preventDefault();
      }}>
      {rename.form ?? <h1><button ref={control} type="button" data-project-menu="" aria-haspopup="menu"
        aria-expanded={open} title={change.title} onClick={openMenu}>
        <span>{change.title}</span><DownSymbol /></button></h1>}
      {open ? <Menu label="项目" marker="data-project-choices" control={control}
        onClose={() => setOpen(false)}
        place={() => {
          const box = control.current?.getBoundingClientRect();
          return { x: box?.left ?? 0, y: (box?.bottom ?? 0) + 4, flip: (box?.top ?? 0) - 4,
            width: PROJECT_MENU_WIDTH, edge: "left", side: "below" };
        }}
        groups={[{ rows: projects }, { rows: [
          { key: "all", label: "全部项目", symbol: <ProjectsSymbol />, href: "/",
            data: { "data-all-projects": "", ...leaving === "/" ? { "data-leave-waits": "" } : {} },
            onChoose: () => undefined },
          { key: "rename", label: "重命名", symbol: <RenameSymbol />, disabled: busy, opensField: true,
            data: { "data-begin-rename-project": "" },
            onChoose: rename.begin },
        ] }]} /> : null}
    </div>
    {change.failure === undefined ? null : <p data-rename-error="">{change.failure.sentence}</p>}
  </>;
}
