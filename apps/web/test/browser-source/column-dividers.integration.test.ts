import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { useWorkspaceColumns } from "../../src/workspace-columns.ts";
import { WritingWorkspace } from "../../src/writing-workspace.tsx";
import { withActEnvironment } from "./proposal-display-harness.ts";

type Side = "tree" | "assistant";
type Widths = { tree: number; manuscript: number; assistant: number };

const KEY = "column_widths";
let mounted: Root | undefined;
let host: HTMLElement | undefined;
const [width, height] = [innerWidth, innerHeight];

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

afterEach(async () => {
  await unmount();
  localStorage.removeItem(KEY);
  await page.viewport(width, height);
});

afterAll(async () => { await page.viewport(width, height); });

async function unmount() {
  if (mounted === undefined) return;
  const root = mounted;
  await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
  host?.remove();
  [mounted, host] = [undefined, undefined];
}

const Workspace = () => createElement(WritingWorkspace, { columns: useWorkspaceColumns(), tree: createElement("nav"), more: null,
  editor: createElement("p") });

async function showWorkspace(windowWidth: number) {
  await page.viewport(windowWidth, 860);
  await expect.poll(() => innerWidth).toBe(windowWidth);
  host = Object.assign(document.createElement("div"), { id: "app" });
  document.body.append(host);
  const root = createRoot(host);
  mounted = root;
  await withActEnvironment(async () => {
    await act(async () => {
      root.render(createElement(Workspace));
    });
  });
}

const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
const divider = (side: Side) => document.querySelector<HTMLElement>(`[data-column-divider="${side}"]`);

/** The widths of the three columns, as the page draws them. */
const columns = (): Widths => ({ tree: Math.round(box(".tree-panel").width),
  manuscript: Math.round(box(".editor-panel").width), assistant: Math.round(box(".agent-panel").width) });

const showsWidths = (expected: Widths) => expect.poll(columns).toEqual(expected);

/** The attributes of a divider that a screen reader reads. */
function separator(side: Side) {
  const element = divider(side)!;
  return { role: element.getAttribute("role"), label: element.getAttribute("aria-label"),
    orientation: element.getAttribute("aria-orientation"), now: element.getAttribute("aria-valuenow"),
    min: element.getAttribute("aria-valuemin"), max: element.getAttribute("aria-valuemax") };
}

/** Sends pointer events to a divider: `[type, pointer id, distance from the start]`. */
async function pointer(side: Side, events: [string, number, number][]) {
  const element = divider(side)!;
  const { left, top } = element.getBoundingClientRect();
  await withActEnvironment(async () => {
    await act(async () => {
      for (const [type, pointerId, by] of events) {
        element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, button: 0, clientX: left + 5 + by,
          clientY: top + 300 }));
      }
    });
  });
}

const drag = (side: Side, by: number) => pointer(side,
  [["pointerdown", 1, 0], ["pointermove", 1, by / 2], ["pointermove", 1, by], ["pointerup", 1, by]]);

async function press(side: Side, key: "ArrowLeft" | "ArrowRight") {
  divider(side)!.focus();
  await userEvent.keyboard(`{${key}}`);
}

it("keeps the limits at each window width from 1000 px, also when the window becomes smaller", async () => {
  localStorage.setItem(KEY, JSON.stringify({ tree: 360, assistant: 2000 }));
  await showWorkspace(1921);
  // The assistant has at most half of the window, rounded down.
  await showsWidths({ tree: 360, manuscript: 601, assistant: 960 });
  for (const [windowWidth, widths] of [
    [1440, { tree: 360, manuscript: 480, assistant: 600 }],
    [1280, { tree: 360, manuscript: 480, assistant: 440 }],
    // The assistant gives its width first, then the tree.
    [1100, { tree: 300, manuscript: 480, assistant: 320 }],
    [1000, { tree: 200, manuscript: 480, assistant: 320 }],
  ] as const) {
    await page.viewport(windowWidth, 860);
    await showsWidths(widths);
  }
  expect({ minWidth: getComputedStyle(document.body).minWidth, cursors: [divider("tree"), divider("assistant")]
    .map((element) => getComputedStyle(element!).cursor) }).toEqual({ minWidth: "1000px",
    cursors: ["default", "default"] });
});

// A divider changes only its column and the manuscript. A change starts from the shown width, so the other column
// keeps its shown width, also when the window made it narrower than its kept width. A change that moves nothing writes
// nothing. Each row: the moved column, the state of the two columns, the window, the stored widths, the action, the
// shown widths after it, and the stored widths after it (the same text when nothing was written).
it.each([
  ["tree free, assistant free", 1440, {}, "tree", "ArrowRight",
    { tree: 268, manuscript: 782, assistant: 390 }, { tree: 268 }],
  ["assistant free, tree free", 1440, {}, "assistant", "ArrowLeft",
    { tree: 252, manuscript: 782, assistant: 406 }, { assistant: 406 }],
  ["tree free, assistant at its limit", 1440, { assistant: 320 }, "tree", "ArrowRight",
    { tree: 268, manuscript: 852, assistant: 320 }, { assistant: 320, tree: 268 }],
  ["tree free, assistant narrower than its kept width", 1100, { tree: 300, assistant: 500 }, "tree", "ArrowLeft",
    { tree: 284, manuscript: 496, assistant: 320 }, { tree: 284, assistant: 320 }],
  ["tree to the standard width, assistant narrower than its kept width", 1100, { tree: 250, assistant: 500 }, "tree",
    "double click", { tree: 220, manuscript: 510, assistant: 370 }, { assistant: 370 }],
  ["tree at its limit, toward the limit", 1100, { tree: 300, assistant: 500 }, "tree", "ArrowRight",
    { tree: 300, manuscript: 480, assistant: 320 }, '{"tree":300,"assistant":500}'],
  ["tree narrower than its kept width", 1100, { tree: 360, assistant: 320 }, "tree", "ArrowLeft",
    { tree: 284, manuscript: 496, assistant: 320 }, { tree: 284, assistant: 320 }],
  ["assistant at its limit, toward the limit", 1440, { assistant: 320 }, "assistant", "ArrowRight",
    { tree: 252, manuscript: 868, assistant: 320 }, '{"assistant":320}'],
  ["assistant narrower than its kept width, at its limits", 1100, { tree: 300, assistant: 500 }, "assistant",
    "ArrowLeft", { tree: 300, manuscript: 480, assistant: 320 }, '{"tree":300,"assistant":500}'],
] as const)("changes the widths for the case: %s", async (_name, windowWidth, stored, side, action, widths, after) => {
  localStorage.setItem(KEY, JSON.stringify(stored));
  await showWorkspace(windowWidth);
  await expect.poll(() => divider("tree")).not.toBeNull();
  if (action === "double click") await userEvent.dblClick(divider(side)!);
  else await press(side, action);
  await showsWidths(widths);
  if (typeof after === "string") expect(localStorage.getItem(KEY)).toBe(after);
  else expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(after);
});

it("keeps the choice of a larger window after a change that moved nothing", async () => {
  localStorage.setItem(KEY, JSON.stringify({ tree: 300, assistant: 500 }));
  await showWorkspace(1100);
  await expect.poll(() => divider("tree")).not.toBeNull();
  await press("tree", "ArrowRight");
  await drag("assistant", -100);
  await page.viewport(1440, 860);
  await showsWidths({ tree: 300, manuscript: 640, assistant: 500 });
});

it("changes a width with the pointer and the keys, and a double click gives the standard width", async () => {
  await showWorkspace(1440);
  await showsWidths({ tree: 252, manuscript: 798, assistant: 390 });
  expect({ tree: separator("tree"), assistant: separator("assistant") }).toEqual({
    tree: { role: "separator", label: "调整目录宽度", orientation: "vertical", now: "252", min: "200", max: "360" },
    assistant: { role: "separator", label: "调整写作助手宽度", orientation: "vertical", now: "390", min: "320",
      max: "708" },
  });
  await drag("tree", 60);
  await drag("assistant", -100);
  await showsWidths({ tree: 312, manuscript: 638, assistant: 490 });
  await press("tree", "ArrowRight");
  await press("assistant", "ArrowRight");
  await showsWidths({ tree: 328, manuscript: 638, assistant: 474 });
  await drag("tree", 400);
  await showsWidths({ tree: 360, manuscript: 606, assistant: 474 });
  expect({ now: separator("tree").now, cursor: getComputedStyle(divider("tree")!).cursor })
    .toEqual({ now: "360", cursor: "w-resize" });
  await userEvent.dblClick(divider("tree")!);
  await showsWidths({ tree: 252, manuscript: 714, assistant: 474 });
});

it("follows only the pointer that started the drag, and ends the drag at a lost capture and at the unmount",
  async () => {
    await showWorkspace(1440);
    await expect.poll(() => divider("tree")).not.toBeNull();
    await pointer("tree", [["pointerdown", 1, 0], ["pointermove", 2, 80], ["pointermove", 1, 20]]);
    await showsWidths({ tree: 272, manuscript: 778, assistant: 390 });
    await pointer("tree", [["lostpointercapture", 1, 20], ["pointermove", 1, 60]]);
    await showsWidths({ tree: 272, manuscript: 778, assistant: 390 });
    const afterLoss = { dragging: document.body.classList.contains("column-dragging"),
      stored: JSON.parse(localStorage.getItem(KEY)!) };
    await pointer("tree", [["pointerdown", 1, 0], ["pointermove", 1, 10]]);
    const during = document.body.classList.contains("column-dragging");
    await unmount();
    expect({ afterLoss, during, afterUnmount: document.body.classList.contains("column-dragging") }).toEqual({
      afterLoss: { dragging: false, stored: { tree: 272 } }, during: true, afterUnmount: false,
    });
  });

it("gives the Subrun drawer the width of the assistant, and keeps the rail of 44 px when the assistant collapses",
  async () => {
    await showWorkspace(1440);
    await expect.poll(() => divider("assistant")).not.toBeNull();
    await drag("assistant", -150);
    await showsWidths({ tree: 252, manuscript: 648, assistant: 540 });
    const drawer = Object.assign(document.createElement("div"), { className: "subrun-drawer" });
    document.body.append(drawer);
    const covers = Math.round(drawer.getBoundingClientRect().width);
    drawer.remove();
    await userEvent.click(document.querySelector<HTMLElement>("[data-assistant-toggle]")!);
    await showsWidths({ tree: 252, manuscript: 1144, assistant: 44 });
    expect({ covers, divider: divider("assistant") }).toEqual({ covers: 540, divider: null });
  });

it("keeps one pair of widths for the browser, and a damaged value gives the standard width", async () => {
  await showWorkspace(1440);
  await expect.poll(() => divider("tree")).not.toBeNull();
  await drag("tree", -40);
  await drag("assistant", -30);
  await unmount();
  await showWorkspace(1440);
  await showsWidths({ tree: 212, manuscript: 808, assistant: 420 });
  for (const [stored, widths] of [
    ["{", { tree: 252, manuscript: 798, assistant: 390 }],
    ["[]", { tree: 252, manuscript: 798, assistant: 390 }],
    [JSON.stringify({ tree: "300", assistant: 420 }), { tree: 252, manuscript: 768, assistant: 420 }],
    [JSON.stringify({ tree: 9999, assistant: null }), { tree: 252, manuscript: 798, assistant: 390 }],
    [JSON.stringify({ tree: 300, assistant: 100 }), { tree: 300, manuscript: 750, assistant: 390 }],
  ] as const) {
    await unmount();
    localStorage.setItem(KEY, stored);
    await showWorkspace(1440);
    await showsWidths(widths);
  }
});
