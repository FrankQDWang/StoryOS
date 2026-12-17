import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SaveStateText, SLOW_SAVE_MS } from "../../src/save-state-line.tsx";

// The status line of docs/design/ui-standards.md ("Manuscript"): no 已保存, and 保存中 only after 5 s.

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
});

function line() {
  const host = document.body.appendChild(document.createElement("small"));
  root = createRoot(host);
  return {
    show: (state: string, flags: { opening?: boolean; undoing?: boolean } = {}) => act(() => root!.render(
      createElement(SaveStateText, { state, opening: flags.opening ?? false, undoing: flags.undoing ?? false }))),
    text: () => host.textContent,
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
