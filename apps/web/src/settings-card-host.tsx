import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  ProjectSettingsCard, projectSettingsPath, type SettingsCardHandle, type SettingsClose, type SettingsSource,
} from "./project-settings.tsx";
import type { ConversationOpener } from "./writing-assistant-panel.tsx";

/** The functions of the workspace that open a source of the settings card with no page load. */
export type SettingsSources = {
  /** Opens a Chapter in the editor, as a click in the contents does. */
  chapter?: ((chapterId: string) => void) | undefined;
  conversation?: ConversationOpener | undefined;
};

/** What a workspace view gives to the settings card: the open from the gear control, and its sources. */
export type SettingsControl = {
  open: (link: HTMLElement) => void;
  sources: RefObject<SettingsSources>;
  takeConversationOpener: (open: ConversationOpener | undefined) => void;
};

const trimmed = (path: string) => path.replace(/\/$/, "");

/**
 * The settings card of the open Project (docs/design/ui-standards.md, "Settings card"). The address
 * `/projects/{id}/settings` is the workspace with the card open. An open from the gear control adds one history entry,
 * and a close from the card goes back over it. After a load of the settings address no such entry exists, and the
 * close replaces the address. So Back closes an open card, and Back after a close does not open it again. The card
 * stays mounted after a close only while a command of it waits.
 */
export function useSettingsCard({ scope, baseUrl, fetchImpl, cryptoImpl, initiallyShown, shownPath }: {
  /** The open Project, or `undefined` when the view shows no Project. */
  scope: ProjectScope | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** True when the page loaded the settings address. */
  initiallyShown: boolean;
  /** The path of the address that the view shows. */
  shownPath: RefObject<string>;
}): { card: ReactNode; control: SettingsControl; moved: () => boolean } {
  const [shown, setShown] = useState(initiallyShown);
  const [waits, setWaits] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  // True while the history entry before the settings address is the workspace of the card.
  const pushed = useRef(false);
  const handle = useRef<SettingsCardHandle>(null);
  const sources = useRef<SettingsSources>({});
  // The control that gets the focus after a close by a source link.
  const focusAfter = useRef<string>(undefined);
  const projectId = scope?.project_id;
  const workspacePath = `/projects/${projectId}`;
  const settingsPath = projectSettingsPath(projectId ?? "");

  const show = () => {
    if (shown) return;
    globalThis.history.pushState(null, "", settingsPath);
    shownPath.current = settingsPath;
    pushed.current = true;
    setShown(true);
  };
  const hide = (via: SettingsClose) => {
    setShown(false);
    if (via === "back") {
      pushed.current = false;
      return;
    }
    shownPath.current = workspacePath;
    if (pushed.current) {
      pushed.current = false;
      globalThis.history.back();
    } else {
      globalThis.history.replaceState(null, "", workspacePath);
    }
  };
  const close = (via: SettingsClose) => {
    // A card that the address opened has no control that opened it: the focus goes to the gear control.
    opener.current ??= document.querySelector<HTMLElement>("[data-project-settings-link]");
    hide(via);
  };
  const openSource = (source: SettingsSource): boolean => {
    const { chapter, conversation } = sources.current;
    if (source.kind === "conversation") {
      if (conversation === undefined) {
        globalThis.location.assign(`${workspacePath}?conversation=${source.conversationId}`);
        return true;
      }
      if (!conversation(source.conversationId)) return false;
      focusAfter.current = 'textarea[name="assistant-message"]';
    } else {
      if (chapter === undefined) {
        globalThis.location.assign(`${workspacePath}?chapter=${source.chapterId}`);
        return true;
      }
      chapter(source.chapterId);
      focusAfter.current = ".editor-panel .ProseMirror";
    }
    opener.current = null;
    hide("card");
    return true;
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
      show();
    },
    sources,
    takeConversationOpener,
  };
  // A move in the history between the workspace and the settings address of the Project opens or closes the card with
  // no page load. The result is false for each other move.
  const moved = () => {
    if (projectId === undefined) return false;
    const to = trimmed(globalThis.location.pathname);
    const ours = [workspacePath, settingsPath];
    if (!ours.includes(to) || !ours.includes(trimmed(shownPath.current))) return false;
    shownPath.current = globalThis.location.pathname;
    if (to === settingsPath) {
      pushed.current = true;
      setShown(true);
    } else if (shown) {
      handle.current?.requestClose("back");
    }
    return true;
  };
  const card = scope === undefined || !(shown || waits) ? null : (
    <ProjectSettingsCard key={`${scope.owner_user_id}:${scope.project_id}`} scope={scope} baseUrl={baseUrl}
      fetchImpl={fetchImpl} cryptoImpl={cryptoImpl} opener={opener} shown={shown} handle={handle}
      onClose={close}
      onStay={(via) => { if (via === "back") globalThis.history.go(1); }}
      onShowAgain={show}
      onWaits={setWaits}
      onSource={openSource} />
  );
  return { card, control, moved };
}
