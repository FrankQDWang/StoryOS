import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { MAC } from "../../src/manuscript-tiptap-adapter.ts";
import { LONG_SAVE_MS, SAVED_MS, SaveStateText, SLOW_SAVE_MS, useSaveWait } from "../../src/save-state-line.tsx";

// The status line of docs/design/ui-standards.md ("Manuscript"): with no ⌘S, no 已保存, and 保存中 only when the state stays
// `saving` for 5 s with no applied save. After 30 s it tells where the text is (#2634). ⌘S shows 保存中 at once, and 已保存 for 2 s when all text is saved (#2637).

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

type Flags = { base?: string; settlements?: number; textWaits?: boolean; onlyOnPage?: boolean; opening?: boolean; undoing?: boolean;
  allSaved?: boolean; listWrites?: number };
/** The line with the time of its wait, as the views have it. A state has a text that waits, unless a test tells another thing. */
function Line({ state, sendNow, base = "revision-1", settlements = 0, textWaits = true, onlyOnPage = false, allSaved = true,
  listWrites = 0, opening = false, undoing = false }: Flags & { state: string; sendNow: () => void }) {
  const wait = useSaveWait({ saving: state === "saving", textWaits, onlyOnPage, revision: base, settlements });
  return createElement(SaveStateText, { state, wait, sendNow, allSaved, listWrites, opening, undoing });
}

/** The element of the save state in the status line, as the workspace has it. */
function line() {
  const status = document.body.appendChild(Object.assign(document.createElement("div"), { className: "editor-status" }));
  const host = status.appendChild(document.createElement("small"));
  root = createRoot(host);
  const sendNow = vi.fn();
  return {
    show: (state: string, flags: Flags = {}) => {
      host.dataset.saveState = state;
      return act(() => root!.render(createElement(Line, { state, sendNow, ...flags })));
    },
    text: () => host.textContent,
    /** ⌘S, or Ctrl+S on a system that is not from Apple. */
    press: (init: KeyboardEventInit = {}) => act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s",
      code: "KeyS", bubbles: true, cancelable: true, [MAC ? "metaKey" : "ctrlKey"]: true, ...init })); }),
    passes: (time: number) => act(() => vi.advanceTimersByTime(time)),
    sends: () => sendNow.mock.calls.length,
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

const KEPT = "暂时保存不了，新写的内容留在这个浏览器里，恢复后会自动保存。";
type Step = readonly [time: number, state: string, flags?: Flags] | "⌘S";
// Each step shows its state, and then its time goes. `texts` has the text of the line at the end of each step.
it.each<readonly [name: string, steps: readonly Step[], texts: readonly string[]]>([
  ["after 30 s with a text that waits, until a save", [[29_999, "saving"], [1, "saving"], [90_000, "saving"], [0, "saved"]],
    ["保存中", KEPT, KEPT, ""]],
  ["30 s after the last applied save of the manuscript", [[30_000, "saving"], [0, "saving", { base: "revision-2" }],
    [29_999, "saving", { base: "revision-2" }], [1, "saving", { base: "revision-2" }]], [KEPT, "", "保存中", KEPT]],
  ["30 s after the last settled save of a candidate", [[30_000, "saving"], [29_999, "saving", { settlements: 1 }],
    [1, "saving", { settlements: 1 }]], [KEPT, "保存中", KEPT]],
  ["never for a wait with no text", [[60_000, "saving", { textWaits: false }]], ["保存中"]],
  ["30 s after the text of a wait that started with no text", [[20_000, "saving", { textWaits: false }], [29_999, "saving"],
    [1, "saving"]], ["保存中", "保存中", KEPT]],
  ["never while the store of the browser does not have the text", [[30_000, "saving", { onlyOnPage: true }]], ["保存中"]],
  ["also during the short write of each letter, and not during a write that does not end", [[30_000, "saving"],
    [4_999, "saving", { onlyOnPage: true }], [1, "saving", { onlyOnPage: true }], [0, "saving"]], [KEPT, KEPT, "保存中", KEPT]],
  ["also at ⌘S, whose 已保存 comes after the save", ["⌘S", [30_000, "saving"], "⌘S", [0, "saving"], [0, "saved"]],
    ["已保存", KEPT, KEPT, KEPT, "已保存"]],
  ["not in the place of another text of the line", [[30_000, "saving"], [0, "saving", { undoing: true }],
    [0, "saving", { opening: true }], [0, "needs_attention"]], [KEPT, "正在撤销…", "正在打开本章…", "需要处理"]],
])("tells where the text is %s", async (_name, steps, texts) => {
  vi.useFakeTimers();
  const shown = line();
  await shown.show("saved");
  const seen: (string | null)[] = [];
  for (const step of steps) {
    if (step === "⌘S") await shown.press();
    else {
      await shown.show(step[1], step[2]);
      await shown.passes(step[0]);
    }
    seen.push(shown.text());
  }

  expect({ wait: LONG_SAVE_MS, seen }).toEqual({ wait: 30_000, seen: texts });
});

it("shows 已保存 for 2 s after ⌘S, and starts the time again at a second press", async () => {
  vi.useFakeTimers();
  const shown = line();
  await shown.show("saved");
  await shown.press();
  const steps = [shown.text()];
  await shown.passes(SAVED_MS - 1);
  await shown.press();
  await shown.passes(SAVED_MS - 1);
  steps.push(shown.text());
  await shown.passes(1);
  steps.push(shown.text());

  expect({ time: SAVED_MS, steps, sends: shown.sends() }).toEqual({ time: 2_000, steps: ["已保存", "已保存", ""], sends: 2 });
});

it("shows 保存中 at once after ⌘S while text waits, also for a later letter, and then 已保存", async () => {
  vi.useFakeTimers();
  const shown = line();
  await shown.show("saving");
  await shown.press();
  const steps = [shown.text()];
  // The save of the press is applied, and a letter from after it waits.
  await shown.show("saving", { base: "revision-2" });
  steps.push(shown.text());
  await shown.show("saved", { base: "revision-3" });
  steps.push(shown.text());
  await shown.passes(SAVED_MS);
  steps.push(shown.text());

  expect(steps).toEqual(["保存中", "保存中", "已保存", ""]);
});

it("ends 已保存 at the next letter, and does not show it again after the automatic save", async () => {
  vi.useFakeTimers();
  const shown = line();
  await shown.show("saved");
  await shown.press();
  await shown.show("saving");
  const steps = [shown.text()];
  await shown.show("saved", { base: "revision-2" });
  steps.push(shown.text());

  expect(steps).toEqual(["", ""]);
});

it("ends ⌘S when a text goes into 本地恢复内容, and a later press shows 已保存", async () => {
  const shown = line();
  await shown.show("saving");
  await shown.press();
  await shown.show("saving", { listWrites: 1 });
  const steps = [shown.text()];
  await shown.show("saved", { listWrites: 1 });
  steps.push(shown.text());
  await shown.press();
  steps.push(shown.text());

  expect(steps).toEqual(["", "", "已保存"]);
});

it.each([
  ["needs_attention", {}, "需要处理"],
  ["unsaved", {}, "未保存"],
  ["saved", { opening: true }, "正在打开本章…"],
  ["saving", { undoing: true }, "正在撤销…"],
  ["saved", { allSaved: false }, ""],
] as const)("keeps the text of the state %s %o at ⌘S, and shows no 已保存 after it", async (state, flags, text) => {
  const shown = line();
  await shown.show(state, flags);
  await shown.press();
  const during = shown.text();
  await shown.show("saved");

  expect([during, shown.text()]).toEqual([text, ""]);
});

it("ends ⌘S when the save fails", async () => {
  const shown = line();
  await shown.show("saving");
  await shown.press();
  await shown.show("needs_attention");
  const during = shown.text();
  await shown.show("saved");

  expect([during, shown.text()]).toEqual(["需要处理", ""]);
});

// A held key is one press. During a composition, the key can have the name `Process`.
it.each([
  ["with Caps Lock", { key: "S" }, 1],
  ["during a composition", { key: "Process", keyCode: 229, isComposing: true }, 1],
  ["that the author holds", { repeat: true }, 0],
  ["with Shift", { shiftKey: true }, 0],
  ["with Alt", { altKey: true }, 0],
  ["with the two keys", { metaKey: true, ctrlKey: true }, 0],
  ["of another letter at that place of the keyboard", { key: "o" }, 0],
] as const)("counts a press of the key %s", async (_, init, sends) => {
  const shown = line();
  await shown.show("saved");
  await shown.press(init);

  expect(shown.sends()).toBe(sends);
});
