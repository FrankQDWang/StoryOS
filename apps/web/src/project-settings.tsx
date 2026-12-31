import { useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type ReactNode, type Ref,
  type RefObject } from "react";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { AppearanceSection } from "./appearance-section.tsx";
import { BodyTextSection } from "./body-text-section.tsx";
import { CharacterSection } from "./character-section.tsx";
import { useMemoryEntries, type MemoryEntries } from "./memory-entries.ts";
import { MemorySection } from "./memory-section.tsx";
import { ProjectInstructionSection } from "./project-instruction-section.tsx";
import { showLandingMarkOn } from "./landing-mark.ts";
import type { FirstLineSetting } from "./body-text-section.tsx";
import type { MemoryEntryTarget } from "./settings-card-host.tsx";
import { useHoverName } from "./symbol-button.tsx";
import { AppearanceSymbol, CharacterSymbol, InstructionSymbol, MemorySymbol, SettingsSymbol, TextLinesSymbol }
  from "./ui-symbols.tsx";
import { cardStart, WorkspaceCard } from "./workspace-card.tsx";
import type { OpenResult } from "./writing-assistant-panel.tsx";

export type SettingsSectionProps = {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The one read of the Memory Entries of the card. */
  memory: MemoryEntries;
  /**
   * The section tells the card when its field has a text that is not saved. 记忆 and 人物 also give the entry of open
   * fields, so that an open at another entry asks first.
   */
  onUnsavedChange: (unsaved: boolean, entry?: string) => void;
  /** The section tells the card when its command waits for its answer, and how it ended. */
  onCommand?: ((state: "waiting" | "applied" | "failed") => void) | undefined;
  /** The entry that the card opens at. The section shows it; the card then marks it. */
  landing?: Landing | undefined;
  /** The default first line of the paragraphs of the Project. */
  firstLine?: FirstLineSetting | undefined;
  /** Asks the question of the card before an action that drops the text that is not saved; 离开 runs `then`. */
  ask?: (then: () => void) => void;
  /** A new number drops the text that is not saved: 离开 of the question of the card. */
  discards?: number;
  /**
   * The section puts here the end of each draft whose save does not wait. The hide of the card calls it at once: a
   * hidden card can render its sections later, after a later change of the draft. A hide comes only after the question
   * of a change, and 离开 drops the change, so such a draft has nothing to keep.
   */
  endDraft?: { current: (() => void) | undefined };
  cardFocus?: boolean;
  /** The clock of the relative times of the card. */
  now: Date;
};

// The step of the clock of the relative times, as in the assistant panel.
const CLOCK_STEP = 60_000;

/** An open of the card at a Memory Entry. A new round marks the entry again. */
export type Landing = MemoryEntryTarget & { round: number };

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
  { key: "body", item: "正文", Symbol: TextLinesSymbol, Section: BodyTextSection },
  { key: "appearance", item: "外观", Symbol: AppearanceSymbol, Section: AppearanceSection },
];

/** The sections with the open fields of an entry (ADR 0132). */
const ENTRY_SECTIONS: readonly string[] = ["memory", "characters"];

export const projectSettingsPath = (projectId: string) => `/projects/${projectId}/settings`;

/** The gear control of the writing workspace. A click opens the settings card; a new tab opens its address. */
export function ProjectSettingsLink({ projectId, onOpen }: {
  projectId: string;
  onOpen: (link: HTMLElement) => void;
}) {
  const name = useHoverName("项目设置");
  return <>
    <a className="symbol-button" href={projectSettingsPath(projectId)} aria-label="项目设置"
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

export type SettingsCardHandle = {
  requestClose: (via: SettingsClose) => void;
  /**
   * The card leaves the screen now. Each hide calls it first: it sends the held deletes, and ends each draft of
   * an entry whose save does not wait.
   */
  hidden: () => void;
  /** The address shows the card again (Forward): a question of Back ends as 留下, with no move of the history. */
  returned: () => void;
  /** The card that is mounted opens at an entry of a memory line. A new card opens at its `target`. */
  openAt: (target: Landing) => void;
};

/**
 * The commands of the card: none waits, one waits, or the last one failed and the card shows its section. A failure
 * comes before the wait of the other commands.
 */
export type SettingsCommands = "idle" | "waiting" | "failed";

/** The source of a link of the card, from its workspace address. */
function sourceOf(href: string): SettingsSource | undefined {
  const { searchParams } = new URL(href, globalThis.location.origin);
  const conversationId = searchParams.get("conversation");
  if (conversationId !== null) return { kind: "conversation", conversationId };
  const chapterId = searchParams.get("chapter");
  return chapterId === null ? undefined : { kind: "chapter", chapterId };
}

type Leaving = { kind: "close"; via: SettingsClose } | { kind: "source"; source: SettingsSource }
  /** An action in the card that drops the change of the sections `keys`. 留下 at an open at another entry shows it. */
  | { kind: "action"; then: () => void; keys: readonly string[]; landing?: boolean };
type HeldTarget = { kind: "close" } | { kind: "source"; source: SettingsSource };

/**
 * The settings card of a Project over the workspace (docs/design/ui-standards.md, "Settings card"). With a text whose
 * save did not start, a close and a source link ask first, and a reload or a close of the tab shows the leave prompt
 * of the browser. While a save of the instruction or a delete of an entry waits, a source link keeps its target and
 * waits: when each command is applied, the workspace opens the source, and when one fails, the card shows
 * the section of the failure with its sentence. A close in that time closes at the click: the owner keeps the card
 * mounted while `onCommands` says that a command waits, and a failure calls `onShowAgain`. An open ends that close.
 * `onFailed` tells each failure of the instruction or of an entry at once, also while another command waits. A change
 * in 正文 holds the card, and no message: a Run does not read the first line.
 * A source link drops the text that is not saved, and closes the card, only when the workspace opened the source.
 * The deletes of 记忆 and 人物 are held until the card leaves the screen: the hide sends them. A reload or a
 * close of the tab before that deletes nothing.
 */
export function ProjectSettingsCard({
  scope, baseUrl, fetchImpl, cryptoImpl, opener, shown, handle, onClose, onStay, onShowAgain, onCommands, onFailed,
  onSource, target, firstLine,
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
  /** True while a command of the card waits, and true in `run` while a command that a Run reads waits. */
  onCommands: (waits: boolean, run: boolean) => void;
  onFailed: () => void;
  /** Opens the source in the workspace and closes the card, or gives the sentence of a refusal. */
  onSource: (source: SettingsSource) => OpenResult;
  /**
   * The Memory Entry that a new card opens at, from the memory line of an answer. A card that is mounted takes a later
   * open through `openAt` of its handle.
   */
  target?: Landing | undefined;
  /** The default first line of the paragraphs of the Project, for the section 正文. */
  firstLine?: FirstLineSetting | undefined;
}) {
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState<Leaving>();
  // The control of the leave question. After 留下, the focus goes back to it.
  const leaveFrom = useRef<HTMLElement | null>(null);
  const [saveWaits, setSaveWaits] = useState(false);
  // A change of the default first line in 正文 waits.
  const [bodyWaits, setBodyWaits] = useState(false);
  // The failures of a save of 项目指令 and of a change in 正文, and the section of the last one.
  const [saveFailures, setSaveFailures] = useState(0);
  const [bodyFailures, setBodyFailures] = useState(0);
  const failedSection = useRef("instruction");
  // The count of the failures of each section at the hold: the saves of the instruction, and the ends of the commands
  // of 记忆 with no effect.
  const [held, setHeld] = useState<{ target: HeldTarget; saves: number; memoryEnds: number }>();
  const [section, setSection] = useState(target === undefined ? SECTIONS[0]!.key
    : target.character ? "characters" : "memory");
  // 离开 drops the text that is not saved: 项目指令 starts again with the saved text, and 记忆 and 人物 drop the change of
  // an entry. The count of the drops of each section.
  const [discards, setDiscards] = useState<Readonly<Record<string, number>>>({});
  const [endDrafts] = useState(() => new Map(ENTRY_SECTIONS.map((key) =>
    [key, { current: undefined } as { current: (() => void) | undefined }])));
  // The entry of the open fields of each section.
  const [fieldsEntries, setFieldsEntries] = useState<Readonly<Record<string, string | undefined>>>({});
  // A new number at each failure of a command whose source link waited in the shown card.
  const [sectionFocusRequest, setSectionFocusRequest] = useState(0);
  // The sentence of a source that the workspace refused. A choice in the card or a close removes it.
  const [refused, setRefused] = useState<string>();
  // True from 离开 before a source with a page load: the browser does not ask a second time.
  const dropped = useRef(false);
  const memory = useMemoryEntries({ scope, baseUrl, fetchImpl, cryptoImpl });
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), CLOCK_STEP);
    return () => clearInterval(clock);
  }, []);
  const body = useRef<HTMLDivElement>(null);
  // The open at an entry: the card shows the section of the type in the result at once. The read of the settings
  // gives the type of the entry now, which can be another, and the card marks the entry after that read. An open at
  // another entry than the one whose change is not saved asks first, as the choice of another entry does (ADR 0132):
  // 留下 keeps the change, drops the open, and shows the fields.
  const [landing, setLanding] = useState<Landing & { done: boolean } | undefined>(
    target === undefined ? undefined : { ...target, done: false });
  const openAt = (at: Landing) => {
    const land = () => {
      setLanding({ ...at, done: false });
      setSection(at.character ? "characters" : "memory");
      setRefused(undefined);
    };
    const keys = ENTRY_SECTIONS.filter((key) => unsaved.has(key) && fieldsEntries[key] !== at.memoryEntryId);
    if (keys.length > 0) {
      setLeaving({ kind: "action", then: land, keys, landing: true });
    } else {
      land();
    }
  };
  // The choice of a section by the author and a close end the open at an entry: a later read moves and marks nothing.
  // The card stays mounted after a close while a command waits.
  const endLanding = () => setLanding((open) => open === undefined || open.done ? open : { ...open, done: true });
  if (!shown && landing !== undefined && !landing.done) setLanding({ ...landing, done: true });
  const read = landing === undefined || landing.done || typeof memory.entries !== "object" ? undefined
    : memory.entries.find((entry) => entry.memory_entry_id === landing.memoryEntryId);
  if (landing !== undefined && read !== undefined && (read.entry_type === "character") !== landing.character) {
    setLanding({ ...landing, character: !landing.character });
    setSection(landing.character ? "memory" : "characters");
  }
  // This effect runs after the effect of the card that gives the first focus, so the entry keeps the focus. A failed
  // read keeps the landing until 重新读取 gives the entries.
  useEffect(() => {
    if (landing === undefined || landing.done || !shown || typeof memory.entries !== "object") return;
    setLanding({ ...landing, done: true });
    const key = landing.character ? "characters" : "memory";
    const entry = body.current?.querySelector<HTMLElement>(
      `[data-settings-panel="${key}"] [data-memory-entry-id="${landing.memoryEntryId}"]`);
    if (entry === null || entry === undefined) return;
    body.current?.querySelector(`[data-settings-panel="${key}"] [aria-current="true"]:is([data-character-name],
      [data-memory-item])`)?.scrollIntoView({ block: "nearest" });
    // The marked sentence comes into view near the middle of the visible part, and the focus stays on its entry.
    const mark = entry.querySelector<HTMLElement>("[data-landing-sentence]") ?? entry;
    const view = mark.closest(".character-file")?.getBoundingClientRect();
    const place = mark.getBoundingClientRect();
    if (view === undefined || place.top < view.top || place.bottom > view.bottom) mark.scrollIntoView({ block: "center" });
    entry.focus({ preventScroll: true });
    showLandingMarkOn(mark);
  }, [landing, shown, memory.entries]);
  const changes = useMemo(() => new Map(SECTIONS.map(({ key }) => [key, (value: boolean, entry?: string) => {
    if (ENTRY_SECTIONS.includes(key)) setFieldsEntries((now) => ({ ...now, [key]: entry }));
    setUnsaved((current) => {
      if (current.has(key) === value) return current;
      const next = new Set(current);
      if (value) next.add(key); else next.delete(key);
      return next;
    });
  }])), []);
  const hasUnsaved = unsaved.size > 0;
  // The sections whose text that is not saved asks before a close: a text whose save started does not ask, and the
  // wait of one section does not skip the question of another.
  const asking = [...unsaved].filter((key) => key !== "instruction" || !saveWaits);
  const commandWaits = saveWaits || bodyWaits || memory.waiting;
  // A show of the card at a section with open fields gives the first focus to their text, else to the selected item.
  const fieldsFocus = fieldsEntries[section] !== undefined;
  const runWaits = saveWaits || memory.waiting;
  useEffect(() => { onCommands(commandWaits, runWaits); }, [commandWaits, runWaits]);
  const failures = saveFailures + memory.failed.length;
  const toldFailures = useRef(failures);
  useEffect(() => {
    if (failures > toldFailures.current) onFailed();
    toldFailures.current = failures;
  }, [failures]);
  const onCommand = (key: string) => (state: "waiting" | "applied" | "failed") => {
    (key === "body" ? setBodyWaits : setSaveWaits)(state === "waiting");
    if (state !== "failed") return;
    failedSection.current = key;
    (key === "body" ? setBodyFailures : setSaveFailures)((count) => count + 1);
  };
  const hold = (target: HeldTarget) => setHeld({ target, saves: saveFailures + bodyFailures,
    memoryEnds: memory.failed.length });
  const discard = (keys: readonly string[] = [...unsaved]) => setDiscards((now) =>
    ({ ...now, ...Object.fromEntries(keys.map((key) => [key, (now[key] ?? 0) + 1])) }));
  const ask = (key: string, then: () => void) => {
    leaveFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLeaving({ kind: "action", then, keys: [key] });
  };
  const open = (source: SettingsSource) => {
    const result = onSource(source);
    if (!result.opened) setRefused(result.sentence);
    return result.opened;
  };
  // The hide of the card sends the held deletes. The owner of the card knows at once that they wait, so that
  // the card stays mounted, and a failure shows it again.
  const hidden = () => {
    const sent = memory.flush() > 0;
    if (sent) onCommands(true, true);
    if (sent || commandWaits) hold({ kind: "close" });
    for (const end of endDrafts.values()) end.current?.();
    setRefused(undefined);
  };
  const close = (via: SettingsClose) => {
    setRefused(undefined);
    onClose(via);
  };
  useEffect(() => {
    if (held === undefined || commandWaits) return;
    setHeld(undefined);
    // At a failure, the card shows the section of the failure: 项目指令 or 正文 when a command of it failed.
    const failedDelete = memory.failed.slice(held.memoryEnds).at(-1);
    const failedAt = saveFailures + bodyFailures > held.saves ? failedSection.current
      : failedDelete === undefined ? undefined : memory.sectionOf(failedDelete) ?? "memory";
    if (failedAt !== undefined) {
      // An open after the close ended the close: the author reads the section of their choice.
      if (held.target.kind === "source" || !shown) setSection(failedAt);
      if (held.target.kind === "source" && shown) setSectionFocusRequest((count) => count + 1);
      if (held.target.kind === "close" && !shown) onShowAgain();
    } else if (held.target.kind === "source") {
      if (hasUnsaved) setLeaving(held.target);
      else open(held.target.source);
    }
  }, [held, commandWaits, saveFailures, bodyFailures, memory.failed, hasUnsaved]);
  // A focus that the failure hid goes where an open of the card puts it; a focus that stays shown stays.
  useEffect(() => {
    const focus = document.activeElement;
    if (sectionFocusRequest === 0
      || (focus instanceof HTMLElement && focus !== document.body && focus.checkVisibility())) return;
    cardStart(body.current?.closest("dialog"))?.focus();
  }, [sectionFocusRequest]);
  useEffect(() => {
    if (!hasUnsaved) return;
    dropped.current = false;
    const prompt = (event: BeforeUnloadEvent) => {
      if (dropped.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => globalThis.removeEventListener("beforeunload", prompt);
  }, [hasUnsaved]);
  // A text whose save started does not ask: the close is at the click, and a failure shows the card again.
  const requestClose = (via: SettingsClose) => {
    if (asking.length === 0) {
      close(via);
      return;
    }
    leaveFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLeaving({ kind: "close", via });
  };
  useImperativeHandle(handle, () => ({ requestClose, hidden, openAt, returned: () => {
    if (leaving?.kind === "close" && leaving.via === "back") stay(false);
  } }));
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
    setRefused(undefined);
    if (commandWaits) hold({ kind: "source", source });
    else if (hasUnsaved) setLeaving({ kind: "source", source }); else open(source);
  };
  // After 留下, the focus goes back to the control. When the control does not show now, it goes where an open of the
  // card puts it.
  const stay = (move = true) => {
    if (leaving?.kind === "action" && leaving.landing === true) {
      // 留下 at an open at another entry shows the fields of the change, with the focus in their text.
      const key = leaving.keys.includes(section) ? section : leaving.keys[0]!;
      if (section !== key) memory.endRestored();
      setSection(key);
      leaveFrom.current = body.current?.querySelector<HTMLElement>(
        `[data-settings-panel="${key}"] [data-memory-edit-text]`) ?? null;
    } else if (leaveFrom.current?.checkVisibility() !== true) {
      leaveFrom.current = cardStart(body.current?.closest("dialog"));
    }
    setLeaving(undefined);
    if (move && leaving?.kind === "close") onStay(leaving.via);
  };
  // The card or the workspace takes the focus, so the question gives it to no control. After a refusal of the source,
  // the text stays and the focus goes back to the link.
  const leave = () => {
    if (leaving === undefined) return;
    setLeaving(undefined);
    if (leaving.kind === "close") {
      leaveFrom.current = null;
      discard(asking);
      close(leaving.via);
      return;
    }
    if (leaving.kind === "action") {
      leaveFrom.current = null;
      discard(leaving.keys);
      leaving.then();
      return;
    }
    dropped.current = true;
    if (open(leaving.source)) {
      leaveFrom.current = null;
      discard();
    } else {
      dropped.current = false;
    }
  };
  return <>
    <WorkspaceCard title="项目设置" className="settings-card" mark="data-project-settings" close="data-return-to-writing"
      opener={opener} shown={shown} onClose={() => requestClose("card")}>
      <div className="settings-body" ref={body} onClick={follow}>
        <nav className="settings-nav">
          <ul>
            {SECTIONS.map(({ key, item, Symbol }) => (
              <li key={key}>
                {/* The card gives the first focus to the selected item, and not to the cross, or to the text of open fields. */}
                <button type="button" aria-current={key === section ? "true" : undefined} data-settings-item={key}
                  {...(key === section && !fieldsFocus ? { "data-card-focus": "" } : {})}
                  onClick={() => {
                    const go = () => {
                      if (key !== section) memory.endRestored();
                      setSection(key);
                      setRefused(undefined);
                      endLanding();
                    };
                    // The change of an entry asks before another section shows (ADR 0132).
                    if (key !== section && ENTRY_SECTIONS.includes(section) && unsaved.has(section)) ask(section, go);
                    else go();
                  }}><Symbol />{item}</button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="settings-panels">
          {refused === undefined ? null : (
            <p role="alert" className="settings-refused" data-settings-source-refused="">{refused}</p>
          )}
          {/* Each section stays mounted, so that a text that is not saved stays when the author selects another item. */}
          {SECTIONS.map(({ key, Section }) => (
            <div key={key === "instruction" ? `${key}:${discards[key] ?? 0}` : key} hidden={key !== section}
              className="soft-edge" data-settings-panel={key}>
              <Section scope={scope} baseUrl={baseUrl} fetchImpl={fetchImpl} cryptoImpl={cryptoImpl}
                memory={memory} onUnsavedChange={changes.get(key)!}
                onCommand={key === "instruction" || key === "body" ? onCommand(key) : undefined} firstLine={firstLine}
                landing={key !== "instruction" && landing?.character === (key === "characters") ? landing : undefined}
                now={now}
                {...(ENTRY_SECTIONS.includes(key) ? { ask: (then: () => void) => ask(key, then),
                  discards: discards[key] ?? 0, endDraft: endDrafts.get(key)!, cardFocus: key === section && fieldsFocus } : {})} />
            </div>
          ))}
        </div>
      </div>
    </WorkspaceCard>
    {leaving === undefined || !shown ? null : (
      <WorkspaceCard title={questionTitle(leaving.kind === "action" ? leaving.keys
        : leaving.kind === "close" ? asking : [...unsaved])}
        className="question-card" question mark="data-settings-leave-confirm"
        opener={leaveFrom} onClose={() => stay()}
        foot={<>
          <button type="button" className="card-cancel" data-settings-leave="" onClick={leave}>离开</button>
          <button type="button" data-card-focus="" data-settings-stay="" onClick={() => stay()}>留下</button>
        </>}>
        <p>确定离开吗？</p>
      </WorkspaceCard>
    )}
  </>;
}

/** The title of the question of the card for the sections `keys` with a text that is not saved. */
function questionTitle(keys: readonly string[]): string {
  const names = [["instruction", "项目指令"], ["memory", "这条记忆"], ["characters", "这个人物"]]
    .flatMap(([key, name]) => keys.includes(key!) ? [name!] : []);
  const last = names.pop() ?? "项目指令";
  return `${names.length === 0 ? "" : `${names.join("、")}和`}${last}有未保存的修改`;
}
