import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { SaveStateText, SLOW_SAVE_MS } from "../../src/save-state-line.tsx";

// The status line of docs/design/ui-standards.md ("Manuscript"): no 已保存, and 保存中 only when the state stays
// `saving` for 5 s with no applied save.

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** The element of the save state in the status line, as the workspace has it. */
function line() {
  const status = document.body.appendChild(Object.assign(document.createElement("div"), { className: "editor-status" }));
  const host = status.appendChild(document.createElement("small"));
  root = createRoot(host);
  return {
    show: (state: string, flags: { base?: string; settlements?: number; opening?: boolean; undoing?: boolean } = {}) => {
      host.dataset.saveState = state;
      return act(() => root!.render(createElement(SaveStateText, { state, revision: flags.base ?? "revision-1",
        settlements: flags.settlements ?? 0,
        opening: flags.opening ?? false, undoing: flags.undoing ?? false })));
    },
    text: () => host.textContent,
    host,
  };
}

it.each([
  ["saved", {}, ""],
  ["needs_attention", {}, "需要处理"],
  ["unsaved", {}, "未保存"],
  ["saved", { opening: true }, "正在打开本章…"],
  ["saving", { undoing: true }, "正在撤销…"],
] as const)("shows the text of the state %s %o at once", async (state, flags, text) => {
  const shown = line();
  await shown.show(state, flags);

  expect(shown.text()).toBe(text);
});

it("keeps a size for the element of the save state with no text, so that a wait for the state sees it", async () => {
  const shown = line();
  await shown.show("saved");
  const size = shown.host.getBoundingClientRect();

  expect({ text: shown.text(), width: size.width > 0, height: size.height > 0 })
    .toEqual({ text: "", width: true, height: true });
});

it("shows 保存中 only when a save takes longer than 5 s, and starts the wait again at each save", async () => {
  vi.useFakeTimers();
  const shown = line();
  await shown.show("saving");
  const steps = [shown.text()];
  await act(() => vi.advanceTimersByTime(SLOW_SAVE_MS - 1));
  steps.push(shown.text());
  await act(() => vi.advanceTimersByTime(1));
  steps.push(shown.text());
  await shown.show("saved");
  steps.push(shown.text());
  await shown.show("saving");
  steps.push(shown.text());
  await act(() => vi.advanceTimersByTime(SLOW_SAVE_MS - 1));
  steps.push(shown.text());

  expect({ wait: SLOW_SAVE_MS, steps }).toEqual({ wait: 5_000, steps: ["", "", "保存中", "", "", ""] });
});

it("shows nothing while saves apply one after another for more than 5 s with no saved state between them, also in a"
  + " candidate",
  async () => {
    vi.useFakeTimers();
    const shown = line();
    const steps: string[] = [];
    for (const base of ["revision-1", "revision-2", "revision-3", "revision-4"]) {
      await shown.show("saving", { base });
      await act(() => vi.advanceTimersByTime(SLOW_SAVE_MS - 1_000));
      steps.push(shown.text() ?? "");
    }
    await act(() => vi.advanceTimersByTime(1_000));
    steps.push(shown.text() ?? "");
    // Saves in a candidate move only their Proposal Revision: the count of settled saves starts the time again.
    for (const settlements of [1, 2, 3, 4]) {
      await shown.show("saving", { base: "revision-4", settlements });
      await act(() => vi.advanceTimersByTime(SLOW_SAVE_MS - 1_000));
      steps.push(shown.text() ?? "");
    }

    expect(steps).toEqual(["", "", "", "", "保存中", "", "", "", ""]);
  });
