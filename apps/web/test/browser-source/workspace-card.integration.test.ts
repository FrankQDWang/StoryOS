import { createElement, createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { WorkspaceCard } from "../../src/workspace-card.tsx";

// The browser closes a dialog itself at a second Esc with no other input between. The owner keeps this card open, so
// the card stays open and each Esc reaches the owner (docs/design/ui-standards.md, "Card over the workspace").
it("stays open while its owner keeps it, and gives each Esc to the owner", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const opener = createRef<HTMLButtonElement>();
  let closes = 0;
  try {
    flushSync(() => root.render(createElement("div", null,
      createElement("button", { ref: opener, type: "button" }, "open"),
      createElement(WorkspaceCard, { title: "Card", className: "", opener, onClose: () => { closes += 1; },
        children: "content", foot: createElement("button", { type: "button", "data-card-focus": "" }, "foot") }))));
    const shown = () => document.querySelector("dialog[open]") !== null;
    await expect.poll(shown).toBe(true);
    // The card listens first, so at each close of the browser the record has the state after the card listened.
    const browserCloses: boolean[] = [];
    document.querySelector("dialog")!.addEventListener("close", () => { browserCloses.push(shown()); });
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => closes).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => closes).toBe(2);
    // The close event of the browser comes in a later task.
    await expect.poll(() => browserCloses.length).toBe(1);
    expect({ closes, browserCloses, open: shown(), focusInCard: document.activeElement?.closest("dialog") !== null })
      .toEqual({ closes: 2, browserCloses: [true], open: true, focusInCard: true });
    flushSync(() => root.render(createElement("div", null, createElement("button", { ref: opener, type: "button" },
      "open"))));
    expect({ open: shown(), focusOnOpener: document.activeElement === opener.current })
      .toEqual({ open: false, focusOnOpener: true });
  } finally {
    root.unmount();
    host.remove();
  }
});
