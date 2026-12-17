import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProjectSettingsReadyState } from "./editor-types.ts";
import { CharacterSection } from "./character-section.tsx";
import { useMemoryEntries, type MemoryEntries } from "./memory-entries.ts";
import { MemorySection } from "./memory-section.tsx";
import { ProjectInstructionSection } from "./project-instruction-section.tsx";
import { useHoverName } from "./symbol-button.tsx";
import { CharacterSymbol, InstructionSymbol, MemorySymbol, SettingsSymbol } from "./ui-symbols.tsx";
import { WorkspaceCard } from "./workspace-card.tsx";

export type SettingsSectionProps = {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The one read of the Memory Entries of the page. */
  memory: MemoryEntries;
  /** The section tells the page when its field has a text that is not saved. */
  onUnsavedChange: (unsaved: boolean) => void;
  /** The section tells the page when its command waits for its answer, and how it ended. */
  onCommand?: ((state: "waiting" | "applied" | "failed") => void) | undefined;
};

/** The sections of the settings in the order of the navigation (docs/design/ui-standards.md, "Settings card"). */
const SECTIONS: ReadonlyArray<{
  key: string;
  item: string;
  Symbol: () => ReactNode;
  Section: (props: SettingsSectionProps) => ReactNode;
}> = [
  { key: "instruction", item: "项目指令", Symbol: InstructionSymbol, Section: ProjectInstructionSection },
  { key: "memory", item: "记忆", Symbol: MemorySymbol, Section: MemorySection },
  { key: "characters", item: "人物", Symbol: CharacterSymbol, Section: CharacterSection },
];

const projectSettingsPath = (projectId: string) => `/projects/${projectId}/settings`;

/** The gear control of the writing workspace. It opens the settings page with an ordinary page load. */
export function ProjectSettingsLink({ projectId }: { projectId: string }) {
  const name = useHoverName("项目设置");
  return <>
    <a className="project-settings-link" href={projectSettingsPath(projectId)} aria-label="项目设置"
      data-project-settings-link="" onPointerEnter={name.enter} onPointerLeave={name.hide} onPointerDown={name.hide}>
      <SettingsSymbol />
    </a>
    {name.tip}
  </>;
}

/**
 * The settings page of a Project. With a text that is not saved, each navigation of the page shows one confirm step,
 * and a reload or a close of the tab shows the leave prompt of the browser. While a save of the instruction or a delete
 * of an entry waits, a link keeps its target and waits (ADR 0123): when each command is applied, the page goes there,
 * and when one fails, the page stays and shows its sentence.
 */
export function ProjectSettingsView({
  state, baseUrl, fetchImpl, cryptoImpl, navigate = (href) => globalThis.location.assign(href),
}: {
  state: ProjectSettingsReadyState;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  navigate?: (href: string) => void;
}) {
  const { project_scope: scope, project } = state.project;
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState<string>();
  // The link of the leave question. After 留下, the focus goes back to it.
  const leaveFrom = useRef<HTMLElement | null>(null);
  const navigation = useRef<HTMLElement>(null);
  const [saveWaits, setSaveWaits] = useState(false);
  const [saveFailures, setSaveFailures] = useState(0);
  // The link that waits for the commands, and the number of failures of each kind at its click.
  const [held, setHeld] = useState<{ href: string; saves: number; deletes: number }>();
  // The section of each delete, from its click. A held link that ends with a failure shows the section of the failure.
  const deleteSections = useRef(new Map<string, string>());
  const [shown, setShown] = useState(SECTIONS[0]!.key);
  const memory = useMemoryEntries({ scope, baseUrl, fetchImpl, cryptoImpl });
  const discarded = useRef(false);
  const changes = useMemo(() => new Map(SECTIONS.map(({ key }) => [key, (value: boolean) => {
    setUnsaved((current) => {
      if (current.has(key) === value) return current;
      const next = new Set(current);
      if (value) next.add(key); else next.delete(key);
      return next;
    });
  }])), []);
  const hasUnsaved = unsaved.size > 0;
  const commandWaits = saveWaits || memory.waiting;
  const onCommand = (state: "waiting" | "applied" | "failed") => {
    setSaveWaits(state === "waiting");
    if (state === "failed") setSaveFailures((count) => count + 1);
  };
  const sectionMemory = (key: string): MemoryEntries => ({ ...memory, confirmDelete: (entry) => {
    deleteSections.current.set(entry.memory_entry_id, key);
    return memory.confirmDelete(entry);
  } });
  useEffect(() => {
    if (held === undefined || commandWaits) return;
    setHeld(undefined);
    // At a failure, the page stays and shows the section of the failure: the instruction section when a save failed.
    const failedDelete = memory.failed.slice(held.deletes).at(-1);
    if (saveFailures > held.saves) setShown("instruction");
    else if (failedDelete !== undefined) setShown(deleteSections.current.get(failedDelete) ?? "memory");
    else if (hasUnsaved) setLeaving(held.href);
    else navigate(held.href);
  }, [held, commandWaits, saveFailures, memory.failed, hasUnsaved, navigate]);
  useEffect(() => {
    if (!hasUnsaved) return;
    const prompt = (event: BeforeUnloadEvent) => {
      if (discarded.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => globalThis.removeEventListener("beforeunload", prompt);
  }, [hasUnsaved]);
  // Each link of the page into the application goes through the confirm step: `返回写作` and each source link of a
  // Memory entry (#1692).
  const follow = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as Element).closest<HTMLElement>("a[href]");
    const href = link?.getAttribute("href");
    // A new tab or window does not leave this page.
    if (href?.startsWith("/") !== true || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey
      || event.altKey) return;
    event.preventDefault();
    leaveFrom.current = link;
    if (commandWaits) setHeld({ href, saves: saveFailures, deletes: memory.failed.length });
    else if (hasUnsaved) setLeaving(href); else navigate(href);
  };
  // After 留下, the focus goes back to the link. When the section of the link does not show now, it goes to the selected
  // item of the navigation.
  const stay = () => {
    if (leaveFrom.current?.checkVisibility() !== true) {
      leaveFrom.current = navigation.current?.querySelector<HTMLElement>('[aria-current="true"]') ?? null;
    }
    setLeaving(undefined);
  };
  const workspace = `/projects/${project.project_id}`;
  return (
    <section className="project-settings" data-project-settings="" onClick={follow}>
      <header>
        <a href={workspace} data-return-to-writing="">返回写作</a>
        <p>{project.title}</p>
      </header>
      <h1>项目设置</h1>
      <div className="settings-body">
        <nav className="settings-nav" ref={navigation}>
          <ul>
            {SECTIONS.map(({ key, item, Symbol }) => (
              <li key={key}>
                <button type="button" aria-current={key === shown ? "true" : undefined} data-settings-item={key}
                  onClick={() => setShown(key)}><Symbol />{item}</button>
              </li>
            ))}
          </ul>
        </nav>
        {/* Each section stays mounted, so that a text that is not saved stays when the author selects another item. */}
        <div className="settings-panels">
          {SECTIONS.map(({ key, Section }) => (
            <div key={key} hidden={key !== shown} data-settings-panel={key}>
              <Section scope={scope} baseUrl={baseUrl} fetchImpl={fetchImpl} cryptoImpl={cryptoImpl} memory={sectionMemory(key)}
                onUnsavedChange={changes.get(key)!} onCommand={key === "instruction" ? onCommand : undefined} />
            </div>
          ))}
        </div>
      </div>
      {leaving === undefined ? null : (
        <WorkspaceCard title="项目指令有未保存的修改" className="question-card" question mark="data-settings-leave-confirm"
          opener={leaveFrom} onClose={stay}
          foot={<>
            <button type="button" className="card-cancel" data-settings-leave="" onClick={() => {
              discarded.current = true;
              navigate(leaving);
            }}>离开</button>
            <button type="button" data-card-focus="" data-settings-stay="" onClick={stay}>留下</button>
          </>}>
          <p>确定离开吗？</p>
        </WorkspaceCard>
      )}
    </section>
  );
}
