import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { AppearanceSection } from "../../src/appearance-section.tsx";
import { LookSwitch } from "../../src/look-switch.tsx";
import { updateSystemColours } from "../support/browser-command-client.ts";

// The look, the font, and the text size of the page, and the ink drop (docs/design/ui-standards.md, "The looks"). A test
// reads the names of the choices that show, and no value of a style. first-frame.integration.test.ts of the exact dist tests the first frame.

const LOOKS = ["自动", "宣纸白", "旧书页", "雾苔", "瑞士刊物", "松烟夜", "月夜"];
const FONTS = ["宋体", "思源宋体", "仿宋", "楷体", "文楷", "悠哉", "黑体", "圆体"];

/** A document gets the values of the page. */
async function addBaseStyles(to: Document) {
  const styles = Object.assign(to.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  to.head.append(styles);
  await loaded;
}

/** Loads a page in another tab of this browser (an iframe), with its own appearance.ts. */
async function openTab({ refusesStorage = false } = {}) {
  const frame = document.createElement("iframe");
  onTestFinished(() => { frame.remove(); });
  document.documentElement.append(frame);
  const tab = frame.contentWindow! as Window & typeof globalThis;
  if (refusesStorage) {
    Object.defineProperty(tab, "localStorage", { get: () => { throw new DOMException("refused", "SecurityError"); } });
  }
  const script = Object.assign(tab.document.createElement("script"), { type: "module", src: "/src/appearance.ts" });
  const ran = new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
  tab.document.head.append(script);
  await ran;
  return tab;
}

const shown = (page: Document = document) => page.documentElement.dataset.look;
/** The font and the text size that show. */
const text = (page: Document = document) => [page.documentElement.dataset.font, page.documentElement.dataset.textSize];
const system = (colours: "light" | "dark") => updateSystemColours({ colours });
const drop = () => document.querySelector<HTMLButtonElement>("[data-look-switch]")!;
const card = () => document.querySelector<HTMLElement>(".look-switch > [role=group]");
const row = (label: string, of = card()) => of!.querySelector<HTMLElement>(`[role=group][aria-label="${label}"]`)!;
const rowOfSettings = (label = "颜色") => row(label, document.querySelector<HTMLElement>(".settings-section"));
const dot = (name: string, of: HTMLElement = card()!) => of.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const dots = (of = row("颜色")) => [...of.querySelectorAll("button")];
const chosen = (of = row("颜色")) => dots(of).filter((each) => each.ariaPressed === "true").map((each) => each.ariaLabel);
const slider = () => card()!.querySelector<HTMLInputElement>("input[type=range]")!;
/** The names at the left of the three rows. */
const names = () => [...card()!.querySelectorAll("[data-choice-name]")].map((each) => each.textContent);
const name = () => names()[0];
const open = async () => {
  await userEvent.click(drop());
  await expect.poll(card).not.toBeNull();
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
  // The card comes out at the left of the drop.
  host.style.cssText = "position: absolute; top: 40px; left: 400px; width: 600px";
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => { root.unmount(); host.remove(); });
  root.render(createElement(Fragment, null, createElement(LookSwitch), createElement(AppearanceSection)));
  await expect.poll(() => document.querySelector(".settings-section") && chosen(rowOfSettings())).toEqual(["自动"]);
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
    expect([dots().map((each) => each.ariaLabel), chosen(), halves()]).toEqual([LOOKS, ["自动"], ["paper", "ink"]]);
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
  await expect.poll(card).not.toBeNull();
  for (const label of LOOKS.slice(0, 3)) {
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(dot(label));
    await expect.poll(name).toBe(label);
  }
  await userEvent.keyboard(" ");
  expect(shown()).toBe("folio");
  await expect.poll(() => chosen()).toEqual(["旧书页"]);
  await userEvent.keyboard("{Escape}");
  await expect.poll(card).toBeNull();
  expect(document.activeElement).toBe(drop());
});

it("gives Esc to a modal card over the card of the drop, and then to that card", async () => {
  await open();
  const modal = document.createElement("dialog");
  onTestFinished(() => { modal.remove(); });
  document.body.append(modal);
  modal.showModal();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => modal.open).toBe(false);
  expect(card()).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(card).toBeNull();
});

it.each([
  { act: "a press on the drop", close: () => userEvent.click(drop()) },
  { act: "a click outside the card", close: () => userEvent.click(document.querySelector("#appearance-heading")!) },
])("closes the card at $act, and not at a choice", async ({ close }) => {
  await open();
  await userEvent.click(dot("楷体"));
  await userEvent.click(slider());
  await userEvent.click(dot("瑞士刊物"));
  await expect.poll(() => chosen()).toEqual(["瑞士刊物"]);
  await close();
  await expect.poll(card).toBeNull();
});

it.each([
  { kept: {}, shows: ["song", "standard"], names: ["雾苔", "宋体", "标准"] },
  { kept: { font: "yozai", "text-size": "largest" }, shows: ["yozai", "largest"], names: ["雾苔", "悠哉", "最大"] },
  { kept: { font: "Georgia", "text-size": "larger" }, shows: ["song", "larger"], names: ["雾苔", "宋体", "大一号"] },
  { kept: { font: "hei", "text-size": "17px" }, shows: ["hei", "standard"], names: ["雾苔", "黑体", "标准"] },
])("shows $names when the browser keeps the look and $kept", async ({ kept, shows, names: shownNames }) => {
  await keep("moss moss ink");
  const other = await openTab();
  for (const [key, value] of Object.entries(kept)) other.localStorage.setItem(key, value);
  await expect.poll(() => text()).toEqual(shows);
  const next = await openTab();
  expect([shown(), text(next.document), shown(next.document)]).toEqual(["moss", shows, "moss"]);
  await open();
  expect(names()).toEqual(shownNames);
});

it("replaces only its own damaged value at the next choice", async () => {
  const other = await openTab();
  other.localStorage.setItem("font", "Georgia");
  other.localStorage.setItem("text-size", "17px");
  await open();
  dot("仿宋").click();
  expect([localStorage.getItem("font"), localStorage.getItem("text-size"), text((await openTab()).document)])
    .toEqual(["fangsong", "17px", ["fangsong", "standard"]]);
});

it("shows a font at its press and in each other tab, and a look does not change it", async () => {
  const other = await openTab();
  await open();
  expect([dots(row("字体")).map((each) => each.ariaLabel), chosen(row("字体"))]).toEqual([FONTS, ["宋体"]]);
  dot("楷体").click();
  expect(text()).toEqual(["kai", "standard"]);
  await expect.poll(() => [text(other.document), chosen(row("字体")), chosen(rowOfSettings("字体"))])
    .toEqual([["kai", "standard"], ["楷体"], ["楷体"]]);
  const family = () => getComputedStyle(document.documentElement).getPropertyValue("--font-serif");
  const before = family();
  for (const look of LOOKS) {
    dot(look).click();
    expect([text(), family()]).toEqual([["kai", "standard"], before]);
  }
});

it("gives the name of the 永 under the pointer or with the focus, and else of the chosen one", async () => {
  await open();
  await userEvent.hover(dot("圆体"));
  await expect.poll(names).toEqual(["自动", "圆体", "标准"]);
  await userEvent.hover(drop());
  await expect.poll(names).toEqual(["自动", "宋体", "标准"]);
  dot("月夜").focus();
  await userEvent.keyboard("{Tab}{Tab}");
  expect(document.activeElement).toBe(dot("思源宋体"));
  await expect.poll(names).toEqual(["自动", "思源宋体", "标准"]);
});

it("shows a text size at an arrow key and at a click on the track, in each tab", async () => {
  const other = await openTab();
  await open();
  slider().focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(text()).toEqual(["song", "larger"]);
  await expect.poll(() => [names(), text(other.document)]).toEqual([["自动", "宋体", "大一号"], ["song", "larger"]]);
  await userEvent.click(slider(), { position: { x: 7, y: 9 } });
  expect(text()).toEqual(["song", "smallest"]);
  await expect.poll(names).toEqual(["自动", "宋体", "最小"]);
});

it("keeps a font and a text size until the reload when the browser refuses its storage", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("refused", "SecurityError"); });
  await open();
  dot("黑体").click();
  slider().focus();
  await userEvent.keyboard("{End}");
  expect(text()).toEqual(["hei", "largest"]);
  await expect.poll(names).toEqual(["自动", "黑体", "最大"]);
  expect(text((await openTab({ refusesStorage: true })).document)).toEqual(["song", "standard"]);
  vi.restoreAllMocks();
});

it("loads the style sheet of a font of the Server only when the author chose it", async () => {
  const sheets = () => [...document.querySelectorAll<HTMLLinkElement>("link")].map(({ href }) => /fonts\/(\w+)\.css/u.exec(href)?.[1])
    .filter((each) => each !== undefined);
  const loaded = () => performance.getEntriesByType("resource").filter((each) => /fonts\/\w+\.css$|\.woff2/u.test(each.name)).length;
  const before = loaded();
  await open();
  await expect.poll(() => dots(row("字体")).length).toBe(FONTS.length);
  expect([sheets(), loaded()]).toEqual([[], before]);
  const states = [];
  for (const font of ["文楷", "圆体", "仿宋"]) {
    dot(font).click();
    states.push(sheets());
  }
  expect(states).toEqual([["wenkai"], ["round"], []]);
});
