import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  ProjectSettingsCard, projectSettingsPath, type SettingsCardHandle, type SettingsCommands, type SettingsSource,
} from "./project-settings.tsx";
import type { FirstLineSetting } from "./body-text-section.tsx";
import type { ConversationOpener, OpenResult } from "./writing-assistant-panel.tsx";

/** The functions of the workspace that open a source of the settings card with no page load. */
export type SettingsSources = {
  /** Opens a Chapter in the editor, as a click in the contents does. */
  chapter?: ((chapterId: string) => OpenResult) | undefined;
  conversation?: ConversationOpener | undefined;
};

/**
 * A Memory Entry that the settings card opens: in 人物 when it is a character entry, else in 记忆. The landing mark is
 * on `sentence` when the text of the entry has it, else on the entry.
 */
export type MemoryEntryTarget = { memoryEntryId: string; character: boolean; sentence?: string };

/** What a workspace view gives to the settings card: the open from the gear control, and its sources. */
export type SettingsControl = {
  open: (link: HTMLElement) => void;
  /** Opens the card at a Memory Entry, with the entry in view, the focus, and the landing mark. */
  openEntry: (link: HTMLElement, target: MemoryEntryTarget) => void;
  sources: RefObject<SettingsSources>;
  takeConversationOpener: (open: ConversationOpener | undefined) => void;
  /** The commands of the card. A message that starts a Run waits while one waits, and goes back after a failure. */
  commands: SettingsCommands;
  /**
   * A page load to another Project at `href` waits while a command of the card waits: it goes when no command waits. A
   * failure drops it, and each show of the card drops it. After a failure, until the card shows again, a click is taken
   * and dropped. The result is true when the browser must not load `href` now. A second click takes the place of the
   * first.
   */
  leave: (href: string) => boolean;
};

const trimmed = (path: string) => path.replace(/\/$/, "");

// The mark of a settings entry that the gear control added over the workspace. The entry keeps it after a reload.
const MARK = "storyosSettingsCard";
const marked = () => (globalThis.history.state as Record<string, unknown> | null)?.[MARK] === true;

/**
 * The settings card of the open Project (docs/design/ui-standards.md, "Settings card"). The address
 * `/projects/{id}/settings` is the workspace with the card open. `settle` is the one place that makes the address agree
 * with the card after each open, close, and move of the history. An open adds a marked settings entry over the
 * workspace, and a close goes back over a marked entry or replaces an entry with no mark (a load of the address). So
 * Back closes an open card, and Back after a close does not open it again. While a move of the card waits for its
 * `popstate`, its `popstate` settles. The card stays mounted after a close only while a command of it waits.
 */
export function useSettingsCard({ scope, baseUrl, fetchImpl, cryptoImpl, initiallyShown, shownPath, firstLine }: {
  /** The open Project, or `undefined` when the view shows no Project. */
  scope: ProjectScope | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** True when the page loaded the settings address. */
  initiallyShown: boolean;
  /** The path of the address that the view shows. */
  shownPath: RefObject<string>;
  /** The default first line of the paragraphs of the open Project, for the section 正文. */
  firstLine: FirstLineSetting;
}): { card: ReactNode; control: SettingsControl; moved: () => boolean } {
  const [shown, setShown] = useState(initiallyShown);
  // A command of the card waits, and a command that a Run reads waits.
  const [commandsWait, setCommandsWait] = useState(false);
  const [runWaits, setRunWaits] = useState(false);
  // From a failure of a command to the next close of the card or the next start of a command.
  const [failed, setFailed] = useState(false);
  const commands: SettingsCommands = failed ? "failed" : runWaits ? "waiting" : "idle";
  // The address of the page load that waits for the commands of the card: each kind of command, not only one that a
  // Run reads.
  const [leaving, setLeaving] = useState<string>();
  useEffect(() => {
    if (leaving === undefined || (commandsWait && !failed)) return;
    setLeaving(undefined);
    // At a failure, the card shows again in place of the other page.
    if (!failed) globalThis.location.assign(leaving);
  }, [leaving, commandsWait, failed]);
  // The card that the address agrees with, at once. `shown` follows it at the next render.
  const wanted = useRef(initiallyShown);
  // True from a move of the history that the card started (`back()` or `go(1)`) until its `popstate`.
  const moving = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const handle = useRef<SettingsCardHandle>(null);
  const sources = useRef<SettingsSources>({});
  // The control that gets the focus after a close by a source link.
  const focusAfter = useRef<string>(undefined);
  // The entry of the last open at an entry, until the next close. Each open has a new round, so that the card marks
  // the entry again.
  const [target, setTarget] = useState<MemoryEntryTarget & { round: number }>();
  const rounds = useRef(0);
  const projectId = scope?.project_id;
  const workspacePath = `/projects/${projectId}`;
  const settingsPath = projectSettingsPath(projectId ?? "");

  const settle = () => {
    if (moving.current) return;
    const at = trimmed(globalThis.location.pathname);
    if (wanted.current && at === workspacePath) {
      globalThis.history.pushState({ [MARK]: true }, "", settingsPath);
    } else if (!wanted.current && at === settingsPath) {
      if (marked()) {
        moving.current = true;
        globalThis.history.back();
      } else {
        globalThis.history.replaceState(null, "", workspacePath);
      }
    }
    shownPath.current = wanted.current ? settingsPath : workspacePath;
  };
  const show = (value: boolean) => {
    wanted.current = value;
    setShown(value);
    // Each show of the card drops a held page load (a gear, an entry link, Forward, a failure): the author holds
    // deletes in the card again, and a page load would lose them.
    if (value) setLeaving(undefined);
    // A failure that showed the card ends when the card closes: a message can start a Run again.
    if (!value) {
      setFailed(false);
      setTarget(undefined);
    }
    settle();
  };
  // The one hide of the card: the card sends its held deletes first.
  const hide = () => {
    handle.current?.hidden();
    show(false);
  };
  const close = () => {
    // A card that the address opened has no control that opened it: the focus goes to the gear control. In a folded tree
    // it goes to the button of the tree.
    const gear = document.querySelector<HTMLElement>("[data-project-settings-link]");
    opener.current ??= gear;
    if (opener.current === gear && gear?.checkVisibility() === false) opener.current = document.querySelector("[data-tree-toggle]");
    hide();
  };
  const openSource = (source: SettingsSource): OpenResult => {
    const id = source.kind === "chapter" ? source.chapterId : source.conversationId;
    const open = source.kind === "chapter" ? sources.current.chapter : sources.current.conversation;
    if (open === undefined) {
      // A Project with no Chapter has no editor, so the page of the address opens the Chapter. The page load waits for
      // the commands of the card, as a page load to another Project does.
      hide();
      setLeaving(`${workspacePath}?${source.kind}=${id}`);
      return { opened: true };
    }
    const result = open(id);
    if (!result.opened) return result;
    focusAfter.current = source.kind === "chapter" ? ".editor-panel .ProseMirror" : 'textarea[name="assistant-message"]';
    opener.current = null;
    hide();
    return result;
  };
  useEffect(() => {
    const target = focusAfter.current;
    if (shown || target === undefined) return;
    focusAfter.current = undefined;
    document.querySelector<HTMLElement>(target)?.focus();
  }, [shown]);

  const takeConversationOpener = useCallback((open: ConversationOpener | undefined) => {
    sources.current.conversation = open;
  }, []);
  const control: SettingsControl = {
    open: (link) => {
      opener.current = link;
      if (!wanted.current) show(true);
    },
    openEntry: (link, entry) => {
      opener.current = link;
      rounds.current += 1;
      setTarget({ ...entry, round: rounds.current });
      // A card that is mounted takes the open now; a new card takes its target at the mount.
      handle.current?.openAt({ ...entry, round: rounds.current });
      if (!wanted.current) show(true);
    },
    sources,
    takeConversationOpener,
    commands,
    leave: (href) => {
      if (failed) return true;
      if (!commandsWait) return false;
      setLeaving(href);
      return true;
    },
  };
  // A move in the history between the workspace and the settings address of the Project opens or closes the card with
  // no page load. The result is false for each other move.
  const moved = () => {
    if (projectId === undefined) return false;
    const to = trimmed(globalThis.location.pathname);
    const ours = [workspacePath, settingsPath];
    if (!ours.includes(to) || !ours.includes(trimmed(shownPath.current))) return false;
    shownPath.current = globalThis.location.pathname;
    if (moving.current) {
      moving.current = false;
      settle();
    } else if (to === settingsPath) {
      // Forward during the question of Back is 留下.
      handle.current?.returned();
      if (!wanted.current) show(true);
    } else if (wanted.current) {
      handle.current?.requestClose("back");
    }
    return true;
  };
  const card = scope === undefined || !(shown || commandsWait) ? null : (
    <ProjectSettingsCard key={`${scope.owner_user_id}:${scope.project_id}`} scope={scope} baseUrl={baseUrl}
      fetchImpl={fetchImpl} cryptoImpl={cryptoImpl} opener={opener} shown={shown} handle={handle} target={target}
      firstLine={firstLine} onClose={close}
      onStay={(via) => {
        if (via !== "back") return;
        moving.current = true;
        globalThis.history.go(1);
      }}
      onShowAgain={() => show(true)}
      onCommands={(waits, run) => {
        setCommandsWait(waits);
        setRunWaits(run);
        if (run) setFailed(false);
      }}
      onFailed={() => setFailed(true)}
      onSource={openSource} />
  );
  return { card, control, moved };
}
