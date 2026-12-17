import { useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type ReactNode, type Ref,
  type RefObject } from "react";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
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
  /** The one read of the Memory Entries of the card. */
  memory: MemoryEntries;
  /** The section tells the card when its field has a text that is not saved. */
  onUnsavedChange: (unsaved: boolean) => void;
  /** The section tells the card when its command waits for its answer, and how it ended. */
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

export const projectSettingsPath = (projectId: string) => `/projects/${projectId}/settings`;

/** The gear control of the writing workspace. A click opens the settings card; a new tab opens its address. */
export function ProjectSettingsLink({ projectId, onOpen }: {
  projectId: string;
  onOpen: (link: HTMLElement) => void;
}) {
  const name = useHoverName("项目设置");
  return <>
    <a className="project-settings-link" href={projectSettingsPath(projectId)} aria-label="项目设置"
      data-project-settings-link="" onPointerEnter={name.enter} onPointerLeave={name.hide} onPointerDown={name.hide}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        name.hide();
        onOpen(event.currentTarget);
      }}>
      <SettingsSymbol />
    </a>
    {name.tip}
  </>;
}

/** The Chapter or the Conversation of a source link of a Memory entry. */
export type SettingsSource = { kind: "chapter"; chapterId: string } | { kind: "conversation"; conversationId: string };

/** The control of a close: the card (the cross, Esc, a click beside the card, or a source link), or Back. */
export type SettingsClose = "card" | "back";

export type SettingsCardHandle = { requestClose: (via: SettingsClose) => void };

// The panel refuses to open a Conversation while it sends, as 历史对话 does.
export const SOURCE_REFUSED_SENTENCE = "写作助手正在处理一条消息，现在不能打开这段对话。";

/** The source of a link of the card, from its workspace address. */
function sourceOf(href: string): SettingsSource | undefined {
  const { searchParams } = new URL(href, globalThis.location.origin);
  const conversationId = searchParams.get("conversation");
  if (conversationId !== null) return { kind: "conversation", conversationId };
  const chapterId = searchParams.get("chapter");
  return chapterId === null ? undefined : { kind: "chapter", chapterId };
}

type Leaving = { kind: "close"; via: SettingsClose } | { kind: "source"; source: SettingsSource };
type HeldTarget = { kind: "close" } | { kind: "source"; source: SettingsSource };

/**
 * The settings card of a Project over the workspace (docs/design/ui-standards.md, "Settings card"). With a text whose
 * save did not start, a close and a source link ask first, and a reload or a close of the tab shows the leave prompt
 * of the browser. While a save of the instruction or a delete of an entry waits, a source link keeps its target and
 * waits (ADR 0123): when each command is applied, the workspace opens the source, and when one fails, the card shows
 * the section of the failure with its sentence. A close in that time closes at the click: the owner keeps the card
 * mounted while `onWaits` says that a command waits, and a failure calls `onShowAgain`.
 */
export function ProjectSettingsCard({
  scope, baseUrl, fetchImpl, cryptoImpl, opener, shown, handle, onClose, onStay, onShowAgain, onWaits, onSource,
}: {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  opener: RefObject<HTMLElement | null>;
  shown: boolean;
  handle?: Ref<SettingsCardHandle>;
  /** The card closes now. */
  onClose: (via: SettingsClose) => void;
  /** The author answered 留下 after Back: the card stays. */
  onStay: (via: SettingsClose) => void;
  /** A command that waited after a close failed: the card shows again at its section. */
  onShowAgain: () => void;
  onWaits: (waits: boolean) => void;
  /** Opens the source in the workspace. False when the workspace refuses it now. */
  onSource: (source: SettingsSource) => boolean;
}) {
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState<Leaving>();
  // The control of the leave question. After 留下, the focus goes back to it.
  const leaveFrom = useRef<HTMLElement | null>(null);
  const navigation = useRef<HTMLElement>(null);
  const [saveWaits, setSaveWaits] = useState(false);
  const [saveFailures, setSaveFailures] = useState(0);
  // The target that waits for the commands, and the number of failures of each kind at its click.
  const [held, setHeld] = useState<{ target: HeldTarget; saves: number; deletes: number }>();
  // The section of each delete, from its click. A held target that ends with a failure shows the section of the failure.
  const deleteSections = useRef(new Map<string, string>());
  const [section, setSection] = useState(SECTIONS[0]!.key);
  // 离开 drops the text that is not saved: the instruction section starts again with the saved text.
  const [instructionStart, setInstructionStart] = useState(0);
  const [refused, setRefused] = useState(false);
  const memory = useMemoryEntries({ scope, baseUrl, fetchImpl, cryptoImpl });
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
  useEffect(() => { onWaits(commandWaits); }, [commandWaits, onWaits]);
  const onCommand = (state: "waiting" | "applied" | "failed") => {
    setSaveWaits(state === "waiting");
    if (state === "failed") setSaveFailures((count) => count + 1);
  };
  const sectionMemory = (key: string): MemoryEntries => ({ ...memory, confirmDelete: (entry) => {
    deleteSections.current.set(entry.memory_entry_id, key);
    return memory.confirmDelete(entry);
  } });
  const hold = (target: HeldTarget) => setHeld({ target, saves: saveFailures, deletes: memory.failed.length });
  const discard = () => setInstructionStart((count) => count + 1);
  const open = (source: SettingsSource) => {
    if (!onSource(source)) setRefused(true);
  };
  const close = (via: SettingsClose) => {
    if (commandWaits) hold({ kind: "close" });
    onClose(via);
  };
  useEffect(() => {
    if (held === undefined || commandWaits) return;
    setHeld(undefined);
    // At a failure, the card shows the section of the failure: the instruction section when a save failed.
    const failedDelete = memory.failed.slice(held.deletes).at(-1);
    const failedAt = saveFailures > held.saves ? "instruction"
      : failedDelete === undefined ? undefined : deleteSections.current.get(failedDelete) ?? "memory";
    if (failedAt !== undefined) {
      setSection(failedAt);
      if (held.target.kind === "close") onShowAgain();
    } else if (held.target.kind === "source") {
      if (hasUnsaved) setLeaving(held.target);
      else open(held.target.source);
    }
  }, [held, commandWaits, saveFailures, memory.failed, hasUnsaved]);
  useEffect(() => {
    if (!hasUnsaved) return;
    const prompt = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => globalThis.removeEventListener("beforeunload", prompt);
  }, [hasUnsaved]);
  // A text whose save started does not ask: the close is at the click, and a failure shows the card again.
  const requestClose = (via: SettingsClose) => {
    if (!hasUnsaved || saveWaits) {
      close(via);
      return;
    }
    leaveFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLeaving({ kind: "close", via });
  };
  useImperativeHandle(handle, () => ({ requestClose }));
  // Each source link of a Memory entry goes through the confirm step (#1692).
  const follow = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as Element).closest<HTMLElement>("a[href]");
    const href = link?.getAttribute("href");
    // A new tab or window does not leave the card.
    if (href?.startsWith("/") !== true || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey
      || event.altKey) return;
    const source = sourceOf(href);
    if (source === undefined) return;
    event.preventDefault();
    leaveFrom.current = link;
    setRefused(false);
    if (commandWaits) hold({ kind: "source", source });
    else if (hasUnsaved) setLeaving({ kind: "source", source }); else open(source);
  };
  // After 留下, the focus goes back to the control. When the section of the control does not show now, it goes to the
  // selected item of the navigation.
  const stay = () => {
    if (leaveFrom.current?.checkVisibility() !== true) {
      leaveFrom.current = navigation.current?.querySelector<HTMLElement>('[aria-current="true"]') ?? null;
    }
    setLeaving(undefined);
    if (leaving?.kind === "close") onStay(leaving.via);
  };
  const leave = () => {
    if (leaving === undefined) return;
    // The card or the workspace takes the focus, so the question gives it to no control.
    leaveFrom.current = null;
    setLeaving(undefined);
    discard();
    if (leaving.kind === "close") close(leaving.via); else open(leaving.source);
  };
  return <>
    <WorkspaceCard title="项目设置" className="settings-card" mark="data-project-settings" close="data-return-to-writing"
      opener={opener} shown={shown} onClose={() => requestClose("card")}>
      <div className="settings-body" onClick={follow}>
        <nav className="settings-nav" ref={navigation}>
          <ul>
            {SECTIONS.map(({ key, item, Symbol }) => (
              <li key={key}>
                {/* The card gives the first focus to the selected item, and not to the cross. */}
                <button type="button" aria-current={key === section ? "true" : undefined} data-settings-item={key}
                  {...(key === section ? { "data-card-focus": "" } : {})}
                  onClick={() => { setSection(key); setRefused(false); }}><Symbol />{item}</button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="settings-panels">
          {refused ? <p role="alert" className="settings-refused" data-settings-source-refused="">
            {SOURCE_REFUSED_SENTENCE}</p> : null}
          {/* Each section stays mounted, so that a text that is not saved stays when the author selects another item. */}
          {SECTIONS.map(({ key, Section }) => (
            <div key={key === "instruction" ? `${key}:${instructionStart}` : key} hidden={key !== section}
              data-settings-panel={key}>
              <Section scope={scope} baseUrl={baseUrl} fetchImpl={fetchImpl} cryptoImpl={cryptoImpl}
                memory={sectionMemory(key)} onUnsavedChange={changes.get(key)!}
                onCommand={key === "instruction" ? onCommand : undefined} />
            </div>
          ))}
        </div>
      </div>
    </WorkspaceCard>
    {leaving === undefined || !shown ? null : (
      <WorkspaceCard title="项目指令有未保存的修改" className="question-card" question mark="data-settings-leave-confirm"
        opener={leaveFrom} onClose={stay}
        foot={<>
          <button type="button" className="card-cancel" data-settings-leave="" onClick={leave}>离开</button>
          <button type="button" data-card-focus="" data-settings-stay="" onClick={stay}>留下</button>
        </>}>
        <p>确定离开吗？</p>
      </WorkspaceCard>
    )}
  </>;
}
