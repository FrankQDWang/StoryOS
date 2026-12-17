import { createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { ProjectScope } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { ProjectSettingsCard, type SettingsSource } from "../../src/project-settings.tsx";

/**
 * Renders the settings card as its owner in the workspace does: a close hides it, the card stays mounted while a
 * command waits, and a failure after a close shows it again. `events` gets each close, 留下 after Back, show again, and
 * source that the card gave. `refuse` makes the workspace refuse each source. `close` is a close request of the owner,
 * as at Back, and `open` shows the card again, as the gear control does.
 */
export function renderSettingsCard({ scope, fetchImpl, refuse = () => false }: {
  scope: ProjectScope;
  fetchImpl: typeof fetch;
  refuse?: (() => boolean) | undefined;
}): { root: Root; events: string[]; close: (via: "card" | "back") => void; open: () => void } {
  document.body.innerHTML = '<main id="app"></main>';
  const events: string[] = [];
  const request: { close?: (via: "card" | "back") => void; open?: () => void } = {};
  function Host() {
    const [shown, setShown] = useState(true);
    const [waits, setWaits] = useState(false);
    const opener = useRef<HTMLElement | null>(null);
    const handle = useRef<{ requestClose: (via: "card" | "back") => void }>(null);
    request.close = (via) => handle.current?.requestClose(via);
    request.open = () => setShown(true);
    return shown || waits ? createElement(ProjectSettingsCard, {
      scope, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, opener, shown, handle,
      onClose: (via) => { events.push(`close ${via}`); setShown(false); },
      onStay: (via) => { events.push(`stay ${via}`); },
      onShowAgain: () => { events.push("show again"); setShown(true); },
      onWaits: setWaits,
      onSource: (source: SettingsSource) => {
        if (refuse()) return false;
        events.push(source.kind === "chapter" ? `chapter ${source.chapterId}` : `conversation ${source.conversationId}`);
        setShown(false);
        return true;
      },
    }) : null;
  }
  const root = createRoot(document.querySelector("#app")!);
  root.render(createElement(Host));
  return { root, events, close: (via) => request.close?.(via), open: () => request.open?.() };
}

/** True while the settings card shows: its dialog is open. */
export const cardShown = () => document.querySelector("[data-project-settings]")?.closest("dialog")?.open === true;
