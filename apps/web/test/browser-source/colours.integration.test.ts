import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { AppearanceSection } from "../../src/appearance-section.tsx";
import { LookSwitch } from "../../src/look-switch.tsx";
import { updateSystemColours } from "../support/browser-command-client.ts";

// The looks of the page and the ink drop (docs/design/ui-standards.md, "The looks"). A test reads the name of the look
// that shows, and no colour value. first-frame.integration.test.ts of the exact dist tests the first frame.

const NAMES = ["自动", "宣纸白", "旧书页", "雾苔", "瑞士刊物", "松烟夜", "月夜"];

/** A document gets the values of the page. */
async function addBaseStyles(to: Document) {
  const styles = Object.assign(to.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  to.head.append(styles);
  await loaded;
}

/** Loads a page in another tab of this browser (an iframe), with its own colours.ts. */
async function openTab({ refusesStorage = false } = {}) {
  const frame = document.createElement("iframe");
  onTestFinished(() => { frame.remove(); });
  document.documentElement.append(frame);
  const tab = frame.contentWindow! as Window & typeof globalThis;
  if (refusesStorage) {
    Object.defineProperty(tab, "localStorage", { get: () => { throw new DOMException("refused", "SecurityError"); } });
  }
  const script = Object.assign(tab.document.createElement("script"), { type: "module", src: "/src/colours.ts" });
  const ran = new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
  tab.document.head.append(script);
  await ran;
  return tab;
}

const shown = (page: Document = document) => page.documentElement.dataset.look;
const system = (colours: "light" | "dark") => updateSystemColours({ colours });
const drop = () => document.querySelector<HTMLButtonElement>("[data-look-switch]")!;
const rowOfDrop = () => document.querySelector<HTMLElement>(".look-switch [role=group]");
const rowOfSettings = () => document.querySelector<HTMLElement>(".settings-row [role=group]")!;
const dot = (name: string, row = rowOfDrop()!) => row.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
const dots = (row = rowOfDrop()!) => [...row.querySelectorAll("button")];
const chosen = (row = rowOfDrop()!) => dots(row).filter((each) => each.ariaPressed === "true").map((each) => each.ariaLabel);
const name = () => rowOfDrop()!.querySelector("[data-look-name]")!.textContent;
const open = async () => {
  await userEvent.click(drop());
  await expect.poll(rowOfDrop).not.toBeNull();
};
/** Another tab writes the storage, so this page reads it as after its load. */
const keep = async (value: string | undefined) => {
  const other = await openTab();
  // A clear with nothing kept sends no event.
  other.localStorage.setItem("colours", "moss moss moon");
  await expect.poll(shown).toBe("moss");
  if (value === undefined) other.localStorage.clear();
  else other.localStorage.setItem("colours", value);
};

beforeAll(() => addBaseStyles(document));

beforeEach(async () => {
  const host = document.createElement("div");
  // The row comes out at the left of the drop.
  host.style.cssText = "position: absolute; top: 40px; left: 400px; width: 600px";
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => { root.unmount(); host.remove(); });
  root.render(createElement(Fragment, null, createElement(LookSwitch), createElement(AppearanceSection)));
  await expect.poll(() => rowOfSettings() && chosen(rowOfSettings())).toEqual(["自动"]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await keep(undefined);
  await expect.poll(() => shown()).not.toBe("moss");
  await system("light");
});

it.each([
  { kept: undefined, day: "paper", night: "ink", choice: "自动" },
  { kept: "light", day: "paper", night: "paper", choice: "宣纸白" },
  { kept: "dark", day: "ink", night: "ink", choice: "松烟夜" },
  { kept: "auto folio moon", day: "folio", night: "moon", choice: "自动" },
  { kept: "swiss swiss moon", day: "swiss", night: "swiss", choice: "瑞士刊物" },
  { kept: "sepia", day: "paper", night: "ink", choice: "自动" },
  { kept: "moss folio ink", day: "paper", night: "ink", choice: "自动" },
  { kept: "auto folio", day: "paper", night: "ink", choice: "自动" },
])("shows $day by day and $night at night when the browser keeps $kept", async ({ kept, day, night, choice }) => {
  await keep(kept);
  await expect.poll(() => [shown(), chosen(rowOfSettings())]).toEqual([day, [choice]]);
  expect(shown((await openTab()).document)).toBe(day);
  await system("dark");
  await expect.poll(() => shown()).toBe(night);
  expect(shown((await openTab()).document)).toBe(night);
});

it("replaces a damaged value at the next choice", async () => {
  await keep("sepia");
  await expect.poll(() => shown()).toBe("paper");
  await open();
  dot("雾苔").click();
  expect(shown((await openTab()).document)).toBe("moss");
});

it("keeps a choice until the reload when the browser refuses its storage", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("refused", "SecurityError"); });
  await open();
  dot("月夜").click();
  expect(shown()).toBe("moon");
  await expect.poll(() => chosen()).toEqual(["月夜"]);
  expect(shown((await openTab({ refusesStorage: true })).document)).toBe("paper");
  vi.restoreAllMocks();
});

it("shows a look at its press and in each other tab, and 自动 follows the system with the last look of the day and of the night",
  async () => {
    const other = await openTab();
    const halves = () => [...dot("自动").querySelectorAll<SVGElement>("[data-look]")].map((half) => half.dataset.look);
    await open();
    expect([dots().map((each) => each.ariaLabel), chosen(), halves()]).toEqual([NAMES, ["自动"], ["paper", "ink"]]);
    for (const [label, look] of [["月夜", "moon"], ["旧书页", "folio"]] as const) {
      dot(label).click();
      expect(shown()).toBe(look);
      await expect.poll(() => [shown(other.document), chosen(), chosen(rowOfSettings())]).toEqual([look, [label], [label]]);
    }
    await system("dark");
    expect([shown(), halves()]).toEqual(["folio", ["folio", "moon"]]);

    dot("自动", rowOfSettings()).click();
    expect(shown()).toBe("moon");
    await expect.poll(() => [shown(other.document), chosen()]).toEqual(["moon", ["自动"]]);
    await system("light");
    await expect.poll(() => [shown(), shown(other.document)]).toEqual(["folio", "folio"]);
  });

it("gives the name of the dot under the pointer, and the name of the chosen dot with no pointer on one", async () => {
  await open();
  const names = [name()];
  for (const label of ["旧书页", "月夜"]) {
    await userEvent.hover(dot(label));
    await expect.poll(name).toBe(label);
  }
  await userEvent.click(dot("雾苔"));
  await userEvent.hover(drop());
  await expect.poll(name).toBe("雾苔");
  expect(names).toEqual(["自动"]);
});

it("opens, chooses, and closes with the keyboard", async () => {
  drop().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(rowOfDrop).not.toBeNull();
  for (const label of NAMES.slice(0, 3)) {
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(dot(label));
    await expect.poll(name).toBe(label);
  }
  await userEvent.keyboard(" ");
  expect(shown()).toBe("folio");
  await expect.poll(() => chosen()).toEqual(["旧书页"]);
  await userEvent.keyboard("{Escape}");
  await expect.poll(rowOfDrop).toBeNull();
  expect(document.activeElement).toBe(drop());
});

it("gives Esc to a modal card over the row, and then to the row", async () => {
  await open();
  const card = document.createElement("dialog");
  onTestFinished(() => { card.remove(); });
  document.body.append(card);
  card.showModal();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => card.open).toBe(false);
  expect(rowOfDrop()).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(rowOfDrop).toBeNull();
});

it.each([
  { act: "a press on the drop", close: () => userEvent.click(drop()) },
  { act: "a click outside the row", close: () => userEvent.click(document.querySelector("#appearance-heading")!) },
])("closes the row at $act, and not at a press on a dot", async ({ close }) => {
  await open();
  await userEvent.click(dot("瑞士刊物"));
  await expect.poll(() => chosen()).toEqual(["瑞士刊物"]);
  await close();
  await expect.poll(rowOfDrop).toBeNull();
});
