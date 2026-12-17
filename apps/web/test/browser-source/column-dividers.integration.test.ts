import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { WritingWorkspace } from "../../src/writing-workspace.tsx";
import { withActEnvironment } from "./proposal-display-harness.ts";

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

async function showWorkspace() {
  host = Object.assign(document.createElement("div"), { id: "app" });
  document.body.append(host);
  const root = createRoot(host);
  mounted = root;
  await withActEnvironment(async () => {
    await act(async () => {
      root.render(createElement(WritingWorkspace, { tree: createElement("nav"), editor: createElement("p") }));
    });
  });
}

const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
const divider = (side: "tree" | "assistant") => document.querySelector<HTMLElement>(`[data-column-divider="${side}"]`);

const frame = () => new Promise(requestAnimationFrame);

/** The widths of the three columns, as the page draws them after the resize observer and React answered. */
async function columns() {
  await frame();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await frame();
  return { tree: Math.round(box(".tree-panel").width), manuscript: Math.round(box(".editor-panel").width),
    assistant: Math.round(box(".agent-panel").width) };
}

/** The attributes of a divider that a screen reader reads. */
function separator(side: "tree" | "assistant") {
  const element = divider(side)!;
  return { role: element.getAttribute("role"), label: element.getAttribute("aria-label"),
    orientation: element.getAttribute("aria-orientation"), now: element.getAttribute("aria-valuenow"),
    min: element.getAttribute("aria-valuemin"), max: element.getAttribute("aria-valuemax") };
}

async function drag(side: "tree" | "assistant", by: number) {
  const element = divider(side)!;
  const { left, top } = element.getBoundingClientRect();
  const at = (x: number) => ({ bubbles: true, pointerId: 1, button: 0, clientX: left + 5 + x, clientY: top + 300 });
  await withActEnvironment(async () => {
    await act(async () => {
      element.dispatchEvent(new PointerEvent("pointerdown", at(0)));
      element.dispatchEvent(new PointerEvent("pointermove", at(by / 2)));
      element.dispatchEvent(new PointerEvent("pointermove", at(by)));
      element.dispatchEvent(new PointerEvent("pointerup", at(by)));
    });
  });
}

it("keeps the limits at each window width from 1000 px, also when the window becomes smaller", async () => {
  localStorage.setItem(KEY, JSON.stringify({ tree: 360, assistant: 2000 }));
  const seen: Record<number, Awaited<ReturnType<typeof columns>>> = {};
  await page.viewport(1920, 860);
  await showWorkspace();
  for (const windowWidth of [1920, 1440, 1280, 1100, 1000]) {
    await page.viewport(windowWidth, 860);
    seen[windowWidth] = await columns();
  }
  // The assistant gives its width first, then the tree. Each column keeps its border of 1 px in its width.
  expect(seen).toEqual({
    1920: { tree: 360, manuscript: 600, assistant: 960 },
    1440: { tree: 360, manuscript: 480, assistant: 600 },
    1280: { tree: 360, manuscript: 480, assistant: 440 },
    1100: { tree: 300, manuscript: 480, assistant: 320 },
    1000: { tree: 200, manuscript: 480, assistant: 320 },
  });
  expect(getComputedStyle(document.body).minWidth).toBe("1000px");
});

it("changes a width with the pointer and the keys, and a double click gives the standard width", async () => {
  await page.viewport(1440, 860);
  await showWorkspace();
  const standard = await columns();
  expect({ standard, tree: separator("tree"), assistant: separator("assistant") }).toEqual({
    standard: { tree: 252, manuscript: 798, assistant: 390 },
    tree: { role: "separator", label: "调整目录宽度", orientation: "vertical", now: "252", min: "200", max: "360" },
    assistant: { role: "separator", label: "调整写作助手宽度", orientation: "vertical", now: "390", min: "320",
      max: "708" },
  });
  await drag("tree", 60);
  await drag("assistant", -100);
  const dragged = await columns();
  divider("tree")!.focus();
  await userEvent.keyboard("{ArrowRight}");
  divider("assistant")!.focus();
  await userEvent.keyboard("{ArrowRight}");
  const pressed = await columns();
  await drag("tree", 400);
  const limited = { columns: await columns(), now: separator("tree").now,
    cursor: getComputedStyle(divider("tree")!).cursor };
  await userEvent.dblClick(divider("tree")!);
  expect({ dragged, pressed, limited, reset: await columns() }).toEqual({
    dragged: { tree: 312, manuscript: 638, assistant: 490 },
    pressed: { tree: 328, manuscript: 638, assistant: 474 },
    limited: { columns: { tree: 360, manuscript: 606, assistant: 474 }, now: "360", cursor: "w-resize" },
    reset: { tree: 252, manuscript: 714, assistant: 474 },
  });
});

it("gives the Subrun drawer the width of the assistant, and keeps the rail of 44 px when the assistant collapses",
  async () => {
    await page.viewport(1440, 860);
    await showWorkspace();
    await drag("assistant", -150);
    const drawer = Object.assign(document.createElement("div"), { className: "subrun-drawer" });
    document.body.append(drawer);
    const covers = { drawer: Math.round(drawer.getBoundingClientRect().width), ...await columns() };
    drawer.remove();
    await userEvent.click(document.querySelector<HTMLElement>("[data-assistant-toggle]")!);
    expect({ covers, collapsed: await columns(), divider: divider("assistant") }).toEqual({
      covers: { drawer: 540, tree: 252, manuscript: 648, assistant: 540 },
      collapsed: { tree: 252, manuscript: 1144, assistant: 44 },
      divider: null,
    });
  });

it("keeps one pair of widths for the browser, and a damaged value gives the standard width", async () => {
  await page.viewport(1440, 860);
  await showWorkspace();
  await drag("tree", -40);
  await drag("assistant", -30);
  await unmount();
  await showWorkspace();
  const kept = await columns();
  const damaged = [];
  for (const stored of ["{", "[]", JSON.stringify({ tree: "300", assistant: 420 }),
    JSON.stringify({ tree: 9999, assistant: null }), JSON.stringify({ tree: 300, assistant: 100 })]) {
    await unmount();
    localStorage.setItem(KEY, stored);
    await showWorkspace();
    damaged.push(await columns());
  }
  expect({ kept, damaged }).toEqual({
    kept: { tree: 212, manuscript: 808, assistant: 420 },
    damaged: [
      { tree: 252, manuscript: 798, assistant: 390 },
      { tree: 252, manuscript: 798, assistant: 390 },
      { tree: 252, manuscript: 768, assistant: 420 },
      { tree: 252, manuscript: 798, assistant: 390 },
      { tree: 300, manuscript: 750, assistant: 390 },
    ],
  });
});
